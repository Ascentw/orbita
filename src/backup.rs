//! Backup das conversas: cópia local, cifrada, conferida, e restauração em outra pasta.
//!
//! A pasta do cofre tem:
//! - `cofre.json` e `cofre-copia.json`: a chave embrulhada (veja `vault.rs`);
//! - `objetos\ab\ab…`: um conteúdo por arquivo, com nome tirado do conteúdo. O que não mudou não
//!   é gravado de novo, e serve a vários pontos;
//! - `pontos\<hora>-<sorteio>.ponto`: um por backup, com a lista cifrada em JSON (`Point`).
//!
//! Tudo é gravado como `.parcial`, reaberto, decifrado e comparado. Só então ganha o nome final.
//! O ponto é o último: se algo parar antes, sobram objetos sem dono e o ponto anterior continua
//! bom. Nada é apagado sozinho. As pastas das CLIs são abertas só para leitura.
pub mod desk;
mod find;
mod restore;
mod scope;
use crate::{
    claude::local,
    runs, store,
    vault::{self, explain, hex, Digest, Vault, CANCELLED, OBJECT, POINT},
    wide,
};
use find::{find, Found, Item};
pub use restore::{check, restore};
pub use scope::{covered, destination, same_disk};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Read, Seek, SeekFrom, Write},
    os::windows::fs::{FileTimesExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::Storage::FileSystem::{
    MoveFileExW, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
    FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_DELETE_ON_CLOSE,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_SEQUENTIAL_SCAN, MOVEFILE_REPLACE_EXISTING,
    MOVEFILE_WRITE_THROUGH,
};

const PART: &str = ".parcial";
const LOCK: &str = "em-uso";
/// Folga para a lista, os blocos e o que outros programas gravarem enquanto isso.
const SPARE: u64 = 64 << 20;
/// Os arquivos do Órbita são pequenos. Acima disso algo está errado.
const OWN_LIMIT: u64 = 64 << 20;
const LINKED: u32 = FILE_ATTRIBUTE_REPARSE_POINT
    | FILE_ATTRIBUTE_OFFLINE
    | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
    | FILE_ATTRIBUTE_RECALL_ON_OPEN;

/// De onde copiar. Vem de fora para nenhum teste cair no perfil real.
#[derive(Clone)]
pub struct Places {
    pub profile: PathBuf,
    /// Pasta de dados do Órbita, dentro do perfil.
    pub own: PathBuf,
    /// CLIs com pasta personalizada, que este backup não alcança.
    pub skip: Vec<&'static str>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Piece {
    size: u64,
    sum: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    /// Relativo ao perfil.
    pub path: String,
    #[serde(flatten)]
    piece: Piece,
    /// Datas do Windows, em passos de 100 ns.
    modified: u64,
    created: u64,
    /// A CLI estava gravando. Vale até a última linha inteira.
    busy: bool,
    /// Arquivo do Órbita já sem a proteção do Windows, para abrir também em outro PC.
    open: Option<Piece>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Failed {
    pub path: String,
    pub why: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Point {
    format: u32,
    pub made: u64,
    pub entries: Vec<Entry>,
    failed: Vec<Failed>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Listed {
    pub id: String,
    pub made: u64,
}
/// Um passo do trabalho. Quem recebe devolve `false` para cancelar.
#[derive(Debug)]
pub struct Step {
    pub stage: &'static str,
    pub done: u64,
    pub total: u64,
}
type Tell<'a> = &'a mut dyn FnMut(Step) -> bool;
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Report {
    pub made: u64,
    pub claude: usize,
    pub codex: usize,
    pub agy: usize,
    pub own: usize,
    pub bytes: u64,
    /// Itens não reconhecidos, dentro das pastas copiadas. Uma pasta conta uma vez.
    pub outside: usize,
    pub links: usize,
    pub busy: usize,
    /// Objetos novos ou consertados.
    pub written: usize,
    pub failed: Vec<Failed>,
    pub absent: Vec<String>,
}
#[derive(Debug, Serialize)]
pub struct Checked {
    pub made: u64,
    pub files: usize,
    pub failed: Vec<Failed>,
}
#[derive(Debug, Serialize)]
pub struct Restored {
    pub files: usize,
    /// Arquivos do Órbita protegidos de novo, com a conta deste Windows.
    pub rebuilt: usize,
    pub failed: Vec<Failed>,
}
fn say(tell: Tell, stage: &'static str, done: u64, total: u64) -> Result<(), String> {
    let done = done.min(total);
    if tell(Step { stage, done, total }) {
        return Ok(());
    }
    Err(CANCELLED.into())
}

/// Abre para leitura sem atrapalhar quem estiver usando, e sem seguir atalho.
fn open_read(path: &Path) -> Result<fs::File, String> {
    let file = store::patient(|| {
        fs::File::options()
            .read(true)
            .share_mode(7)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN)
            .open(path)
    })
    .map_err(|e| explain(&e))?;
    let meta = file.metadata().map_err(|e| explain(&e))?;
    if !meta.is_file() || meta.file_attributes() & LINKED != 0 {
        return Err("Virou um atalho durante a cópia.".into());
    }
    Ok(file)
}
/// Saída que lembra se o problema foi gravar. Isso para tudo; dado ruim só reprova o arquivo.
struct Out {
    file: fs::File,
    broken: Option<String>,
}
impl Out {
    fn new(path: &Path) -> Result<Self, String> {
        // Resto de uma tentativa interrompida, com o mesmo nome.
        if path.extension().is_some_and(|e| e == &PART[1..]) && local(path, false) {
            fs::remove_file(path).map_err(|e| explain(&e))?;
        }
        let file = fs::File::create_new(path).or_else(|e| match fs::symlink_metadata(path) {
            Ok(m) if m.is_file() && m.len() == 0 && m.file_attributes() & LINKED == 0 => {
                fs::File::create(path)
            }
            _ => Err(e),
        });
        let file = file.map_err(|e| explain(&e))?;
        Ok(Self { file, broken: None })
    }
    fn finish(&mut self) -> Result<(), String> {
        self.file.sync_all().map_err(|e| explain(&e))
    }
}
impl Write for Out {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        #[cfg(test)]
        if let Some(room) = vault::fault::ROOM.get() {
            let Some(left) = room.checked_sub(data.len() as u64) else {
                let e = io::Error::from_raw_os_error(112);
                self.broken = Some(explain(&e));
                return Err(e);
            };
            vault::fault::ROOM.set(Some(left));
        }
        self.file
            .write(data)
            .inspect_err(|e| self.broken = Some(explain(e)))
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}
fn rename(from: &Path, to: &Path) -> Result<(), String> {
    // O prefixo aceita caminho comprido. Quem chama já conferiu que ele é direto e completo.
    let long = |p: &Path| wide(format!(r"\\?\{}", p.display()));
    store::patient(|| {
        let flags = MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH;
        if unsafe { MoveFileExW(long(from).as_ptr(), long(to).as_ptr(), flags) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    })
    .map_err(|e| explain(&e))
}

fn object(root: &Path, name: &str) -> PathBuf {
    root.join("objetos").join(&name[..2]).join(name)
}
fn point_file(root: &Path, id: &str) -> PathBuf {
    root.join("pontos").join(format!("{id}.ponto"))
}
fn made(id: &str) -> Option<u64> {
    let (stamp, rest) = id.split_once('-')?;
    let plain = |s: &str, n| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
    (plain(stamp, 13) && plain(rest, 8)).then(|| stamp.parse().ok())?
}
/// Pontos prontos, do mais novo ao mais antigo. Só lê os nomes.
pub fn points(root: &Path) -> Vec<Listed> {
    let mut out: Vec<_> = fs::read_dir(root.join("pontos"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let id = name.strip_suffix(".ponto")?.to_owned();
            Some(Listed {
                made: made(&id)?,
                id,
            })
        })
        .collect();
    out.sort_by(|a, b| (b.made, &b.id).cmp(&(a.made, &a.id)));
    out
}
fn load(root: &Path, vault: &Vault, id: &str) -> Result<Point, String> {
    let made = made(id).ok_or("Escolha um ponto de restauração da lista.")?;
    let bad = |_| "Este ponto de restauração está danificado. Tente um anterior.".to_owned();
    let mut raw = vec![];
    read_sealed(vault, POINT, &point_file(root, id), &mut raw, &mut |_| {
        Ok(())
    })
    .map_err(bad)?;
    let point: Point = serde_json::from_slice(&raw).map_err(|e| bad(e.to_string()))?;
    if point.format != 1 {
        return Err("Este ponto foi feito por uma versão mais nova do Órbita.".into());
    }
    if point.made != made {
        return Err(bad(String::new()));
    }
    Ok(point)
}
fn read_sealed(
    vault: &Vault,
    kind: u8,
    path: &Path,
    out: &mut dyn Write,
    tick: vault::Tick,
) -> Result<(Digest, u64), String> {
    let mut file = open_read(path)?;
    let len = file.metadata().map_err(|e| explain(&e))?.len();
    vault.unseal(kind, &mut file, len, out, tick)
}
/// Decifra um objeto e confere com o que a lista diz.
fn read_piece(
    root: &Path,
    vault: &Vault,
    piece: &Piece,
    out: &mut dyn Write,
    tick: vault::Tick,
) -> Result<(), String> {
    let sum = vault::unhex(&piece.sum)
        .and_then(|s| Digest::try_from(s).ok())
        .ok_or("Resumo inválido na lista.")?;
    let path = object(root, &vault.name(&sum)?);
    if !path.is_file() {
        return Err("Falta o arquivo cifrado no backup.".into());
    }
    if read_sealed(vault, OBJECT, &path, out, tick)? != (sum, piece.size) {
        return Err("O conteúdo não é o que foi copiado.".into());
    }
    Ok(())
}
/// Falha de um arquivo só reprova aquele arquivo. Cancelar ou não conseguir gravar para tudo.
struct Stop {
    why: String,
    all: bool,
}
impl From<String> for Stop {
    fn from(why: String) -> Self {
        Self { why, all: true }
    }
}
fn only(why: String) -> Stop {
    Stop {
        all: why == CANCELLED,
        why,
    }
}
/// Cifra em `.parcial`, reabre, compara e só então dá o nome final.
/// `false`: a origem já não tem o conteúdo esperado, e nada ficou gravado.
fn write_sealed(
    vault: &Vault,
    kind: u8,
    file: &Path,
    input: &mut dyn Read,
    expected: (Digest, u64),
    tick: vault::Tick,
) -> Result<bool, Stop> {
    let dir = file
        .parent()
        .ok_or_else(|| "Pasta de backup inválida.".to_owned())?;
    fs::create_dir_all(dir).map_err(|e| explain(&e))?;
    let part = file.with_added_extension(&PART[1..]);
    let mut out = Out::new(&part)?;
    let done = (|| {
        let seen = vault
            .seal(kind, input, &mut out, tick)
            .map_err(|why| Stop {
                all: out.broken.is_some() || why == CANCELLED,
                why,
            })?;
        if seen != expected {
            return Ok(false);
        }
        out.finish()?;
        if read_sealed(vault, kind, &part, &mut io::sink(), &mut |_| Ok(()))? != expected {
            return Err(
                "O disco não devolveu o que foi gravado. Confira o disco do backup.".to_owned(),
            )?;
        }
        Ok(true)
    })();
    drop(out);
    if !matches!(done, Ok(true)) {
        let _ = fs::remove_file(&part);
        return done;
    }
    rename(&part, file)?;
    Ok(true)
}
fn publish(root: &Path, vault: &Vault, point: &Point) -> Result<(), String> {
    let raw = serde_json::to_vec(point).map_err(|e| e.to_string())?;
    let file = point_file(
        root,
        &format!("{:013}-{}", point.made, hex(&vault::random::<4>()?)),
    );
    let expected = (vault::sum(&raw)?, raw.len() as u64);
    write_sealed(
        vault,
        POINT,
        &file,
        &mut &raw[..],
        expected,
        &mut |_| Ok(()),
    )
    .map_err(|e| e.why)?;
    Ok(())
}
/// Uma gravação por vez em cada cofre, mesmo com a Beta e a diária abertas.
fn lock(root: &Path) -> Result<fs::File, String> {
    fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        // Escrita e exclusão: o Windows apaga a marca quando o app sai, até numa queda.
        .access_mode(0x4001_0000)
        .share_mode(0)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
        .open(root.join(LOCK))
        .map_err(|e| match e.raw_os_error() {
            Some(5 | 32) => "Já há um backup em andamento nesta pasta, em outra janela.".into(),
            _ => explain(&e),
        })
}

struct Job<'a> {
    root: &'a Path,
    vault: &'a Vault,
    tell: Tell<'a>,
    /// Bytes dos arquivos já terminados.
    base: u64,
    total: u64,
    /// Objetos conferidos nesta rodada.
    ready: HashSet<Digest>,
    written: usize,
}
impl Job<'_> {
    fn step(&mut self, done: u64) -> Result<(), String> {
        say(self.tell, "copy", self.base + done, self.total)
    }
    /// Resumo dos primeiros `limit` bytes.
    fn hash(&mut self, file: &mut fs::File, limit: u64) -> Result<(Digest, u64), Stop> {
        file.seek(SeekFrom::Start(0))
            .map_err(|e| only(explain(&e)))?;
        let mut sum = vault::Sum::new()?;
        let mut block = vec![0; vault::BLOCK];
        let mut done = 0;
        while done < limit {
            let want = (limit - done).min(vault::BLOCK as u64) as usize;
            let got = file
                .read(&mut block[..want])
                .map_err(|e| only(explain(&e)))?;
            if got == 0 {
                break;
            }
            sum.add(&block[..got])?;
            done += got as u64;
            self.step(done)?;
        }
        Ok((sum.done()?, done))
    }
    /// Garante o objeto no cofre. O que já existe é decifrado e comparado; se estiver ruim, é
    /// gravado de novo. `false`: a origem mudou no meio.
    fn put(
        &mut self,
        seen: (Digest, u64),
        open: impl FnOnce() -> Result<Box<dyn Read>, String>,
    ) -> Result<bool, Stop> {
        if self.ready.contains(&seen.0) {
            return Ok(true);
        }
        let file = object(self.root, &self.vault.name(&seen.0)?);
        let (tell, base, total) = (&mut *self.tell, self.base, self.total);
        let mut tick = |done| say(tell, "copy", base + done, total);
        if file.is_file() {
            match read_sealed(self.vault, OBJECT, &file, &mut io::sink(), &mut tick) {
                Ok(v) if v == seen => {
                    self.ready.insert(seen.0);
                    return Ok(true);
                }
                Err(e) if e == CANCELLED => return Err(e.into()),
                _ => {}
            }
        }
        let mut input = open().map_err(only)?;
        if !write_sealed(self.vault, OBJECT, &file, &mut input, seen, &mut tick)? {
            return Ok(false);
        }
        self.ready.insert(seen.0);
        self.written += 1;
        Ok(true)
    }
    fn copy(&mut self, item: &Item) -> Result<Entry, Stop> {
        let lines = item.rel.ends_with(".jsonl");
        for attempt in 0..5 {
            std::thread::sleep(Duration::from_millis(60 * attempt));
            let mut file = open_read(&item.path).map_err(only)?;
            let look = |file: &fs::File| file.metadata().map_err(|e| only(explain(&e)));
            let before = look(&file)?;
            let mut seen = self.hash(&mut file, before.len())?;
            let after = look(&file)?;
            let busy = (seen.1, after.last_write_time()) != (after.len(), before.last_write_time());
            if busy {
                // Registro de conversa só cresce no fim: até a última linha inteira ele está bom.
                let cut = whole_lines(&mut file, seen.1).map_err(|e| only(explain(&e)))?;
                if !lines || cut == 0 {
                    continue;
                }
                seen = self.hash(&mut file, cut)?;
            }
            let path = &item.path;
            if self.put(seen, || Ok(Box::new(open_read(path)?.take(seen.1))))? {
                return Ok(Entry {
                    path: item.rel.clone(),
                    piece: Piece {
                        size: seen.1,
                        sum: hex(&seen.0),
                    },
                    modified: after.last_write_time(),
                    created: after.creation_time(),
                    busy,
                    open: None,
                });
            }
        }
        Err(only(
            "Mudou sem parar durante a cópia. Feche a CLI e faça outro backup.".into(),
        ))
    }
    /// Arquivo do Órbita. Só este Windows abre o original, então o conteúdo entra também sem
    /// essa proteção, cifrado pela chave do cofre.
    fn copy_own(&mut self, item: &Item) -> Result<Entry, Stop> {
        let file = open_read(&item.path).map_err(only)?;
        let meta = file.metadata().map_err(|e| only(explain(&e)))?;
        let mut raw = vec![];
        file.take(OWN_LIMIT + 1)
            .read_to_end(&mut raw)
            .map_err(|e| only(explain(&e)))?;
        if raw.len() as u64 > OWN_LIMIT {
            return Err(only("Grande demais para um arquivo do Órbita.".into()));
        }
        let piece = self.put_bytes(&raw)?;
        let open = match vault::windows(&mut raw, false) {
            Ok(mut plain) => {
                let piece = self.put_bytes(&plain);
                vault::wipe(&mut plain);
                Some(piece?)
            }
            Err(_) => None,
        };
        Ok(Entry {
            path: item.rel.clone(),
            piece,
            modified: meta.last_write_time(),
            created: meta.creation_time(),
            busy: false,
            open,
        })
    }
    fn put_bytes(&mut self, data: &[u8]) -> Result<Piece, Stop> {
        let sum = vault::sum(data)?;
        let copy = data.to_vec();
        self.put((sum, data.len() as u64), || {
            Ok(Box::new(io::Cursor::new(copy)))
        })?;
        Ok(Piece {
            size: data.len() as u64,
            sum: hex(&sum),
        })
    }
}
/// Tamanho até a última quebra de linha, dentro dos primeiros `limit` bytes.
fn whole_lines(file: &mut fs::File, limit: u64) -> io::Result<u64> {
    let mut end = limit;
    let mut block = vec![];
    while end > 0 {
        let start = end.saturating_sub(1 << 16);
        file.seek(SeekFrom::Start(start))?;
        block.clear();
        Read::by_ref(file)
            .take(end - start)
            .read_to_end(&mut block)?;
        if let Some(at) = block.iter().rposition(|b| *b == b'\n') {
            return Ok(start + at as u64 + 1);
        }
        end = start;
    }
    Ok(0)
}

/// Faz um backup inteiro no cofre `root`, já criado.
pub fn run(places: &Places, root: &Path, vault: &Vault, tell: Tell) -> Result<Report, String> {
    let _lock = lock(root)?;
    let Found { items, mut report } = find(places, tell)?;
    let last = points(root).into_iter().next();
    let known: HashMap<_, _> = last
        .as_ref()
        .and_then(|p| load(root, vault, &p.id).ok())
        .into_iter()
        .flat_map(|p| p.entries)
        .map(|e| (e.path, (e.piece.size, e.modified)))
        .collect();
    // Só estima o espaço. Para copiar, todo arquivo é lido de novo, sem confiar na data.
    let fresh = |i: &&Item| known.get(&i.rel) != Some(&(i.size, i.modified));
    let need = items.iter().filter(fresh).map(|i| i.size).sum::<u64>() + SPARE;
    room(root, need)?;
    let mut job = Job {
        root,
        vault,
        tell,
        base: 0,
        total: items.iter().map(|i| i.size).sum(),
        ready: HashSet::new(),
        written: 0,
    };
    let mut entries = vec![];
    for item in &items {
        job.step(0)?;
        let done = match item.source {
            "orbita" => job.copy_own(item),
            _ => job.copy(item),
        };
        match done {
            Ok(entry) => {
                *match item.source {
                    "claude" => &mut report.claude,
                    "codex" => &mut report.codex,
                    "agy" => &mut report.agy,
                    _ => &mut report.own,
                } += 1;
                report.bytes += entry.piece.size;
                report.busy += usize::from(entry.busy);
                entries.push(entry);
            }
            Err(e) if e.all => return Err(e.why),
            Err(e) => report.failed.push(Failed {
                path: item.rel.clone(),
                why: e.why,
            }),
        }
        job.base += item.size;
    }
    if entries.is_empty() {
        return Err("Não encontrei nenhuma conversa para copiar. Nenhum ponto foi criado.".into());
    }
    say(job.tell, "point", 0, 1)?;
    report.written = job.written;
    report.made = runs::now().max(last.map_or(0, |p| p.made + 1));
    let failed = report.failed.clone();
    publish(
        root,
        vault,
        &Point {
            format: 1,
            made: report.made,
            entries,
            failed,
        },
    )?;
    Ok(report)
}
fn room(dir: &Path, need: u64) -> Result<(), String> {
    let free = scope::free(dir)?;
    if free >= need {
        return Ok(());
    }
    let gb = |n: u64| format!("{:.1} GB", n as f64 / 1e9).replace('.', ",");
    Err(format!(
        "Falta espaço no disco escolhido: precisa de {} e há {}. Nada foi gravado.",
        gb(need),
        gb(free)
    ))
}

#[cfg(test)]
mod tests;
