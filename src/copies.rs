//! Cópias separadas do projeto, para duas IAs editarem ao mesmo tempo sem uma ver a outra.
//!
//! Cada cópia é um `git worktree` com ramo próprio, numa pasta que só o app administra. Aqui
//! ficam a lista, a prévia e a criação. Trazer e retirar estão em `copies_bring.rs` e
//! `copies_leave.rs`; a ligação com a janela, em `copies_app.rs`.
//! Nada do repositório é executado: ganchos, filtros, monitor e comparadores ficam desligados.
use crate::{
    changes, edition, err, memory,
    store::{crypt, key, patient, publish, validate},
    wide,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{ErrorKind, Read, Write},
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, FILE_ATTRIBUTE_REPARSE_POINT};

/// Cópias por projeto.
pub const LIMIT: usize = 3;
/// O Windows e muitas ferramentas param em 260 caracteres.
const PATH_LIMIT: usize = 259;
/// Folga em disco além do tamanho da cópia.
const SPARE: u64 = 500_000_000;
const OUTPUT: u64 = 64_000_000;
const QUICK: Duration = Duration::from_secs(120);
const SLOW: Duration = Duration::from_secs(900);
const MARKER: &str = ".ai-memory.toml";
const NO_GIT: &str = "Este projeto não usa Git, e a cópia separada depende dele.";
pub const FAILED: &str = "O Git não conseguiu ler este projeto. Nada foi alterado.";

/// Impressão SHA-256 de um arquivo. `None` quer dizer que ele não existe.
pub type Print = Option<String>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Copy {
    /// Nunca é reaproveitado: as CLIs guardam as conversas pela pasta.
    pub id: u64,
    /// Pasta do projeto. O número dele pode ser reaproveitado.
    pub project: PathBuf,
    pub folder: PathBuf,
    pub branch: String,
    /// Versão de que a cópia partiu.
    pub base: String,
    pub at: u64,
    /// Falso enquanto a criação não terminou.
    #[serde(default)]
    pub ready: bool,
    /// O que já foi levado ao projeto, com a impressão do que foi levado.
    #[serde(default)]
    pub brought: BTreeMap<String, Print>,
}
impl Copy {
    /// Pasta só desta cópia, com o marcador de memória e os arquivos de trabalho do app.
    pub fn holder(&self) -> &Path {
        self.folder.parent().unwrap_or(&self.folder)
    }
    /// Nome que a pasta recebe enquanto é apagada.
    pub fn leaving(&self) -> PathBuf {
        self.holder().join("saindo")
    }
    /// Olha só o disco, sem chamar o Git.
    pub fn state(&self) -> &'static str {
        if self.leaving().exists() {
            "leaving"
        } else if !self.folder.exists() {
            "missing"
        } else if !self.ready {
            "unfinished"
        } else if self.check().is_err() {
            "moved"
        } else {
            "ok"
        }
    }
    /// A pasta é mesmo a que o app criou, e o Git concorda dos dois lados?
    pub fn check(&self) -> Result<(), String> {
        let odd = || "A pasta da cópia não é mais a que o Órbita criou. Confira no Explorador.".to_string();
        let real = |p: &Path| fs::canonicalize(p).map(|p| key(&p)).map_err(|_| odd());
        validate(&self.folder)?;
        let inside = self.holder().file_name().is_some_and(|n| n.to_string_lossy() == self.id.to_string());
        let link = self.folder.join(".git");
        if !inside || real(&self.folder)?.parent() != Some(&real(self.holder())?) || !plain_file(&link) {
            return Err(odd());
        }
        let text = fs::read_to_string(&link).map_err(|_| odd())?;
        let admin = PathBuf::from(text.trim().strip_prefix("gitdir: ").ok_or_else(odd)?);
        let back = fs::read_to_string(admin.join("gitdir")).map_err(|_| odd())?;
        let home = real(&self.project.join(".git").join("worktrees"))?;
        if real(&admin)?.parent() != Some(&home) || real(Path::new(back.trim()))? != real(&link)? {
            return Err(odd());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Registry {
    next: u64,
    pub items: Vec<Copy>,
    /// O arquivo existe e não abriu. Nada é gravado por cima, criado nem retirado.
    #[serde(skip)]
    pub broken: bool,
}
impl Registry {
    pub fn open(file: &Path) -> Self {
        let mut bytes = match patient(|| fs::read(file)) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Self::default(),
            other => other.unwrap_or_default(),
        };
        crypt(&mut bytes, false)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or(Self { broken: true, ..Self::default() })
    }
    pub fn save(&self, file: &Path) -> Result<(), String> {
        self.readable()?;
        let bytes = crypt(&mut serde_json::to_vec(self).map_err(err)?, true)?;
        publish(file, &bytes)
    }
    pub fn readable(&self) -> Result<(), String> {
        if self.broken {
            return Err("Não deu para ler a lista de cópias separadas. O arquivo e as pastas ficaram como estão.".into());
        }
        Ok(())
    }
    pub fn of<'a>(&'a self, project: &Path) -> impl Iterator<Item = &'a Copy> {
        let project = key(project);
        self.items.iter().filter(move |c| key(&c.project) == project)
    }
    pub fn get(&self, id: u64) -> Result<&Copy, String> {
        self.items.iter().find(|c| c.id == id).ok_or("Essa cópia separada não existe mais.".into())
    }
    /// Anota a cópia antes de criar. Se o app cair no meio, ela reaparece como inacabada.
    pub fn plan(&self, project: &Path, preview: &Preview, at: u64) -> Result<(Self, Copy), String> {
        self.room(project)?;
        let copy = Copy {
            id: preview.id,
            project: project.to_owned(),
            folder: preview.folder.clone(),
            branch: preview.branch.clone(),
            base: preview.base.clone(),
            at,
            ready: false,
            brought: BTreeMap::new(),
        };
        let mut next = self.clone();
        next.next = next.next.max(copy.id);
        next.items.push(copy.clone());
        Ok((next, copy))
    }
    pub fn with(&self, id: u64, change: impl FnOnce(&mut Copy)) -> Self {
        let mut next = self.clone();
        if let Some(copy) = next.items.iter_mut().find(|c| c.id == id) {
            change(copy);
        }
        next
    }
    pub fn without(&self, id: u64) -> Self {
        let mut next = self.clone();
        next.items.retain(|c| c.id != id);
        next
    }
    fn room(&self, project: &Path) -> Result<(), String> {
        self.readable()?;
        if self.of(project).count() >= LIMIT {
            return Err(format!("Este projeto já tem {LIMIT} cópias separadas. Retire uma para criar outra."));
        }
        Ok(())
    }
}

/// Onde as cópias desta edição do app ficam. Dentro do perfil, para o ai-memory achar o marcador.
pub fn base() -> PathBuf {
    crate::home().join(if edition::BETA { "OrbitaBetaCopias" } else { "OrbitaCopias" })
}

/// O que a pessoa vê antes de confirmar. Só leitura.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Preview {
    pub token: String,
    pub id: u64,
    pub folder: PathBuf,
    pub branch: String,
    #[serde(skip)]
    pub base: String,
    /// Ramo atual do projeto. Vazio quando não há um.
    pub from: String,
    pub short: String,
    pub subject: String,
    pub unsaved: Vec<String>,
    pub ignored: Vec<String>,
    pub submodules: Vec<String>,
    /// Instruções para IAs em pastas acima do projeto, que a cópia não enxerga.
    pub above: Vec<String>,
}

/// Esta pasta pode ganhar uma cópia? Não escreve nada no projeto nem fora dele.
/// `registry` vem por valor lido: a resposta vale para o momento, e `make` confere tudo de novo.
pub fn look(registry: &Registry, root: &Path, base_dir: &Path) -> Result<Preview, String> {
    registry.room(root)?;
    let git = Git::open(root)?;
    calm(&git)?;
    let head = git.text(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], None)
        .map_err(|_| "Este projeto ainda não tem uma versão salva no Git. Salve a primeira para poder criar uma cópia.")?;
    let base = head.trim().to_owned();
    let commit = String::from_utf8_lossy(&git.run(&["cat-file", "commit", &base], None, QUICK)?).into_owned();
    let subject = commit.split_once("\n\n").map_or("", |c| c.1).lines().next().unwrap_or("");
    let subject: String = subject.chars().filter(|c| !c.is_control()).take(90).collect();
    let from = git.text(&["symbolic-ref", "--quiet", "--short", "HEAD"], None).unwrap_or_default();

    let tree = tree(&git, &base)?;
    let mut seen = HashSet::new();
    for entry in &tree {
        safe_name(&entry.name)?;
        if !seen.insert(entry.name.to_lowercase()) {
            return Err(format!("O Git guarda dois arquivos que o Windows trata como um só: {}. A cópia não seria fiel.", entry.name));
        }
        if entry.mode == "120000" {
            return Err(format!("O projeto usa atalhos do Git, como {}. A cópia separada ainda não trabalha com eles.", entry.name));
        }
    }
    // Arquivo que o Git foi mandado ignorar, ou deixado fora do disco, não apareceria nas contas.
    let flags = git.text(&["ls-files", "-v", "-z"], None)?;
    if flags.split_terminator('\0').any(|l| l.starts_with(|c: char| c == 'S' || c.is_ascii_lowercase())) {
        return Err("O Git deste projeto esconde alguns arquivos. A cópia separada não seria fiel.".into());
    }
    let files: Vec<_> = tree.iter().filter(|e| e.mode != "160000").collect();
    let names: String = files.iter().flat_map(|e| [e.name.as_str(), "\0"]).collect();
    let source = format!("--source={base}");
    let attrs = git.text(&["check-attr", &source, "--stdin", "-z", "filter"], Some(names.as_bytes()))?;
    let cells: Vec<_> = attrs.split_terminator('\0').collect();
    if let Some(row) = cells.chunks(3).find(|row| !matches!(row.get(2), Some(&("unspecified" | "unset")))) {
        return Err(format!(
            "O projeto depende de um filtro do Git ({}), que é um programa. O Órbita não roda programas do repositório, então a cópia não seria fiel.",
            row.get(2).unwrap_or(&"?")
        ));
    }

    let mut id = registry.next + 1;
    let free = |id: u64| {
        let branch = format!("refs/heads/{}", branch(id));
        !base_dir.join(id.to_string()).exists() && git.run(&["show-ref", "--verify", "--quiet", &branch], None, QUICK).is_err()
    };
    while !free(id) {
        id += 1;
        if id > registry.next + 1000 {
            return Err("Não há nome livre para a cópia.".into());
        }
    }
    let folder = base_dir.join(id.to_string()).join(root.file_name().ok_or(FAILED)?);
    if key(base_dir).starts_with(key(root)) || key(root).starts_with(key(base_dir)) {
        return Err("Este projeto contém a pasta em que o Órbita guarda as cópias.".into());
    }
    let room = PATH_LIMIT.saturating_sub(folder.as_os_str().len() + 1);
    if let Some(long) = files.iter().find(|e| e.name.encode_utf16().count() > room) {
        return Err(format!("Um caminho ficaria comprido demais na cópia: {}", long.name));
    }
    let need = files.iter().map(|e| e.size).sum::<u64>() + SPARE;
    if free_space(base_dir).is_none_or(|free| free < need) {
        return Err(format!("Falta espaço em disco para a cópia. Ela precisa de {} MB livres.", need / 1_000_000));
    }
    memory_plan(root, base_dir, &git, &base)?;

    let status = git.text(&["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal", "--ignored=traditional", "--ignore-submodules=all"], None)?;
    let (mut unsaved, mut ignored) = (vec![], vec![]);
    for row in status.split_terminator('\0') {
        let (Some(kind), Some(name)) = (row.get(..2), row.get(3..)) else { continue };
        if kind == "!!" { &mut ignored } else { &mut unsaved }.push(changes::clean(name));
    }
    let above = root.ancestors().skip(1)
        .flat_map(|dir| ["CLAUDE.md", "AGENTS.md", "GEMINI.md"].map(|n| dir.join(n)))
        .filter(|p| p.is_file()).map(|p| p.display().to_string()).collect();
    Ok(Preview {
        token: format!("{id}:{base}"),
        id,
        folder,
        branch: branch(id),
        from: changes::clean(from.trim()),
        short: base[..base.len().min(8)].to_owned(),
        base,
        subject: changes::clean(&subject),
        unsaved,
        ignored,
        submodules: tree.iter().filter(|e| e.mode == "160000").map(|e| changes::clean(&e.name)).collect(),
        above,
    })
}
/// Cria a cópia já anotada na lista. O ramo, a área de preparo e os arquivos do projeto não
/// mudam. Uma falha desfaz só o que esta criação fez.
pub fn make(copy: &Copy, base_dir: &Path) -> Result<(), String> {
    let git = Git::open(&copy.project)?;
    calm(&git)?;
    let head = git.text(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], None)?;
    if head.trim() != copy.base {
        return Err("O projeto ganhou uma versão nova depois da prévia. Confira de novo.".into());
    }
    let expected = base_dir.join(copy.id.to_string());
    if copy.holder() != expected || copy.branch != branch(copy.id) {
        return Err(FAILED.into());
    }
    match fs::create_dir(base_dir) {
        Err(e) if e.kind() != ErrorKind::AlreadyExists => return Err(err(e)),
        _ => {}
    }
    validate(base_dir)?;
    // Falha se já existir: a partir daqui, tudo dentro dela é desta criação.
    fs::create_dir(copy.holder()).map_err(|_| "A pasta da cópia já existe. Confira de novo.")?;
    let built = build(copy, &git, base_dir);
    if built.is_err() {
        undo(copy, &git);
    }
    built
}
fn build(copy: &Copy, git: &Git, base_dir: &Path) -> Result<(), String> {
    if let Some(marker) = memory_plan(&copy.project, base_dir, git, &copy.base)? {
        fs::write(copy.holder().join(MARKER), marker).map_err(err)?;
    }
    let folder = copy.folder.to_str().ok_or(FAILED)?;
    git.run(&["worktree", "add", "--quiet", "--no-track", "-b", &copy.branch, folder, &copy.base], None, SLOW)
        .map_err(|e| if e == FAILED { "O Git não conseguiu criar a cópia. O projeto ficou como estava.".to_string() } else { e })?;
    copy.check()?;
    // Uma mudança já ao nascer quer dizer que a cópia não ficou igual à versão salva.
    let twin = Git::at(&copy.folder, git.quiet.clone());
    let seen = differs(&twin, &copy.base, &copy.holder().join("indice"))?;
    if !seen.is_empty() || !same_memory(&copy.project, &copy.folder, base_dir.parent().ok_or(FAILED)?) {
        return Err("A cópia não ficou igual à versão salva, então foi desfeita. O projeto ficou como estava.".into());
    }
    Ok(())
}
/// Só apaga o que `make` acabou de criar numa pasta que não existia.
fn undo(copy: &Copy, git: &Git) {
    let _ = wipe(copy.holder());
    release(copy, git);
}
/// Tira do Git o registro da cópia já apagada. O ramo só sai se a IA não gravou nada nele.
pub fn release(copy: &Copy, git: &Git) {
    if let (false, Some(folder)) = (copy.folder.exists(), copy.folder.to_str()) {
        let _ = git.run(&["worktree", "remove", "--force", folder], None, QUICK);
        let branch = format!("refs/heads/{}", copy.branch);
        // Com o valor esperado: o Git recusa se o ramo andou.
        let _ = git.run(&["update-ref", "-d", &branch, &copy.base], None, QUICK);
    }
}
pub fn branch(id: u64) -> String {
    format!("orbita-copia-{id}")
}

/// Marcador que a cópia precisa ter acima dela para cair na mesma memória do projeto.
fn memory_plan(root: &Path, base_dir: &Path, git: &Git, base: &str) -> Result<Option<Vec<u8>>, String> {
    const DIFFERENT: &str = "O marcador de memória do projeto mudou e ainda não foi salvo no Git. A cópia usaria outra memória.";
    let profile = base_dir.parent().ok_or(FAILED)?;
    let own = names(root, profile);
    if own["state"] == "unknown" {
        return Err("Não deu para conferir a memória desta pasta, e a cópia poderia usar outra.".into());
    }
    let place = format!("{base}:{MARKER}");
    let saved = git.run(&["cat-file", "blob", &place], None, QUICK).ok();
    if own["state"] == "none" {
        // Um marcador acima da pasta das cópias levaria a conversa para outra memória.
        if saved.is_some() || [base_dir, profile].iter().any(|dir| dir.join(MARKER).exists()) {
            return Err("Este projeto não tem marcador de memória, e a cópia herdaria o de outra pasta.".into());
        }
        return Ok(None);
    }
    let folder = own["folder"].as_str().ok_or(FAILED)?;
    let marker = fs::read(Path::new(folder).join(MARKER)).map_err(|_| DIFFERENT)?;
    let flat = |b: &[u8]| String::from_utf8_lossy(b).replace("\r\n", "\n");
    if saved.is_some_and(|s| flat(&s) != flat(&marker)) {
        return Err(DIFFERENT.into());
    }
    Ok(Some(marker))
}
fn names(folder: &Path, profile: &Path) -> serde_json::Value {
    serde_json::to_value(memory::within(folder, profile)).unwrap_or_default()
}
fn same_memory(a: &Path, b: &Path, profile: &Path) -> bool {
    let (a, b) = (names(a, profile), names(b, profile));
    let none = |v: &serde_json::Value| v["state"] == "none";
    b["state"] != "unknown" && none(&a) == none(&b) && a["workspace"] == b["workspace"] && a["project"] == b["project"]
}

/// Repositório em que dá para trabalhar: a pasta do projeto é a raiz dele e o Git é um só.
pub struct Git {
    pub root: PathBuf,
    quiet: Vec<String>,
}
impl Git {
    pub fn open(root: &Path) -> Result<Self, String> {
        validate(root)?;
        let dot = root.join(".git");
        let Ok(meta) = fs::symlink_metadata(&dot) else {
            return Err(if root.ancestors().skip(1).any(|p| p.join(".git").exists()) {
                "Este projeto é só uma parte de um repositório maior. A cópia separada precisa da pasta principal dele."
            } else {
                NO_GIT
            }.into());
        };
        if !meta.is_dir() || linked(&meta) {
            return Err("Esta pasta já é uma cópia ou parte de outro repositório. Use o projeto principal.".into());
        }
        let git = Self::at(root, changes::mute(root)?);
        let top = git.text(&["rev-parse", "--show-toplevel"], None)?;
        let real = |p: &Path| fs::canonicalize(p).map(|p| key(&p)).map_err(|_| FAILED.to_string());
        if real(Path::new(top.trim()))? != real(root)? {
            return Err("O Git deste projeto aponta para outra pasta.".into());
        }
        Ok(git)
    }
    pub fn at(root: &Path, quiet: Vec<String>) -> Self {
        Self { root: root.to_owned(), quiet }
    }
    /// O mesmo repositório visto de dentro da cópia.
    pub fn twin(&self, copy: &Copy) -> Self {
        Self::at(&copy.folder, self.quiet.clone())
    }
    pub fn text(&self, args: &[&str], input: Option<&[u8]>) -> Result<String, String> {
        // Um nome que não é UTF-8 viraria outro nome sem ninguém perceber.
        String::from_utf8(self.run(args, input, QUICK)?)
            .map_err(|_| "O projeto tem um nome de arquivo que o Órbita não consegue ler.".into())
    }
    pub fn run(&self, args: &[&str], input: Option<&[u8]>, patience: Duration) -> Result<Vec<u8>, String> {
        self.call(None, args, input, patience)
    }
    fn call(&self, index: Option<&Path>, args: &[&str], input: Option<&[u8]>, patience: Duration) -> Result<Vec<u8>, String> {
        let mut cmd = changes::command(&self.root);
        cmd.args(["-c", "submodule.recurse=false", "-c", "core.untrackedCache=false", "-c", "core.splitIndex=false"])
            .args(["-c", "diff.autoRefreshIndex=true", "-c", "worktree.useRelativePaths=false"])
            .args(&self.quiet)
            .args(args)
            .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(index) = index {
            cmd.env("GIT_INDEX_FILE", index);
        }
        let mut child = cmd.spawn().map_err(|e| match e.kind() {
            ErrorKind::NotFound => "O Git não está instalado neste PC.",
            _ => FAILED,
        })?;
        let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
        let mut bytes = vec![];
        let end = Instant::now() + patience;
        let status = std::thread::scope(|s| {
            s.spawn(|| stdin.zip(input).map(|(mut pipe, input)| pipe.write_all(input)));
            s.spawn(|| stdout.map(|o| o.take(OUTPUT).read_to_end(&mut bytes)));
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => return Some(status),
                    Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(5)),
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return None;
                    }
                }
            }
        });
        let status = status.ok_or("O Git demorou demais para responder. Tente de novo.")?;
        if bytes.len() as u64 >= OUTPUT {
            return Err("O projeto tem arquivos demais para uma cópia separada.".into());
        }
        if !status.success() {
            return Err(FAILED.into());
        }
        Ok(bytes)
    }
}
/// No meio de uma junção o Git guarda estado que a cópia não leva nem sabe devolver.
pub fn calm(git: &Git) -> Result<(), String> {
    let dot = git.root.join(".git");
    let busy = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply", "sequencer"];
    if busy.iter().any(|n| dot.join(n).exists()) || !git.run(&["ls-files", "--unmerged", "-z"], None, QUICK)?.is_empty() {
        return Err("O projeto está no meio de uma junção do Git. Termine ou cancele antes.".into());
    }
    Ok(())
}
struct Entry {
    mode: String,
    size: u64,
    name: String,
}
fn tree(git: &Git, base: &str) -> Result<Vec<Entry>, String> {
    let out = git.text(&["ls-tree", "-r", "-l", "-z", "--full-tree", base], None)?;
    out.split_terminator('\0').map(|row| {
        let (head, name) = row.split_once('\t').ok_or(FAILED)?;
        let cells: Vec<_> = head.split_whitespace().collect();
        Ok(Entry {
            mode: cells.first().ok_or(FAILED)?.to_string(),
            size: cells.get(3).and_then(|n| n.parse().ok()).unwrap_or(0),
            name: name.to_owned(),
        })
    }).collect()
}
/// Área de preparo descartável, igual à versão `base`. A de verdade não é lida nem tocada, e
/// uma marca que a IA tenha posto na dela não esconde mudança.
/// Cada leitura tem o seu arquivo: a conta que roda sozinha não pode estragar uma prévia.
struct Index(PathBuf);
impl Index {
    fn new(git: &Git, base: &str, file: &Path) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let turn = format!("{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let index = Self(file.with_added_extension(turn));
        index.clear();
        git.call(Some(&index.0), &["read-tree", base], None, QUICK)?;
        Ok(index)
    }
    fn clear(&self) {
        let _ = fs::remove_file(&self.0);
        let _ = fs::remove_file(self.0.with_added_extension("lock"));
    }
    fn list(&self, git: &Git, args: &[&str]) -> Result<Vec<String>, String> {
        let bytes = git.call(Some(&self.0), args, None, SLOW)?;
        let text = String::from_utf8(bytes).map_err(|_| "Há um nome de arquivo que o Órbita não consegue ler.")?;
        Ok(text.split_terminator('\0').map(str::to_owned).collect())
    }
}
impl Drop for Index {
    fn drop(&mut self) {
        self.clear();
    }
}
const DIFF: [&str; 9] = [
    "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all", "--",
];
/// Arquivos da versão `base` que estão diferentes na pasta. Compara conteúdo, não data.
pub fn differs(git: &Git, base: &str, index: &Path) -> Result<Vec<String>, String> {
    Index::new(git, base, index)?.list(git, &DIFF)
}
/// Tudo o que há numa cópia, separado pelo que o Git sabe dizer de cada coisa.
#[derive(Debug, Default)]
pub struct Contents {
    /// Mudou, nasceu ou sumiu desde a versão de partida.
    pub changed: BTreeMap<String, Print>,
    /// Resumido por pasta quando ela inteira é ignorada. Pasta termina em barra.
    pub ignored: Vec<String>,
    /// Atalho, repositório dentro da cópia ou nome que não dá para levar.
    pub odd: Vec<String>,
    /// Da versão de partida.
    pub known: Vec<String>,
}
pub fn contents(git: &Git, copy: &Copy) -> Result<Contents, String> {
    let git = git.twin(copy);
    let file = copy.holder().join("indice");
    let index = Index::new(&git, &copy.base, &file)?;
    let mut out = Contents {
        known: index.list(&git, &["ls-files", "-z"])?,
        ignored: index.list(&git, &["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"])?,
        ..Default::default()
    };
    let changed = index.list(&git, &DIFF)?;
    let new = index.list(&git, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    for name in changed.into_iter().chain(new) {
        let path = git.root.join(&name);
        if name.ends_with('/') || safe_name(&name).is_err() || through_link(&git.root, &name) {
            out.odd.push(name);
            continue;
        }
        // Virou pasta: o arquivo saiu, e o que há dentro dela aparece como novo.
        let print = if path.is_dir() { None } else { print(&path)? };
        out.changed.insert(name, print);
    }
    Ok(out)
}

pub(crate) fn linked(meta: &fs::Metadata) -> bool {
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}
fn plain_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && !linked(&m))
}
/// Algum pedaço do caminho, a partir da raiz, é atalho ou junção?
pub fn through_link(root: &Path, name: &str) -> bool {
    let mut path = root.to_owned();
    name.split('/').any(|part| {
        path.push(part);
        fs::symlink_metadata(&path).is_ok_and(|m| linked(&m))
    })
}
/// Um nome vindo do Git só serve se ficar dentro da pasta e for o mesmo para o Windows.
pub fn safe_name(name: &str) -> Result<(), String> {
    let device = |part: &str| {
        let stem = part.split('.').next().unwrap_or("").trim_end().to_uppercase();
        let port = |p: &str| stem.strip_prefix(p).is_some_and(|n| n.chars().count() == 1 && !n.starts_with(|c: char| c.is_ascii_alphabetic()));
        matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") || port("COM") || port("LPT")
    };
    let good = !name.is_empty()
        && Path::new(name).components().all(|c| matches!(c, Component::Normal(_)))
        && name.split('/').all(|part| {
            !part.is_empty()
                && !part.ends_with(['.', ' '])
                && !part.contains(|c: char| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
                && !part.eq_ignore_ascii_case(".git")
                && !part.to_lowercase().starts_with("git~")
                && !device(part)
        });
    good.then_some(()).ok_or_else(|| format!("O projeto tem um nome que o Windows não guarda igual: {}", changes::clean(name)))
}
/// Impressão do conteúdo. Atalho e pasta dão erro, nunca uma impressão.
pub fn print(path: &Path) -> Result<Print, String> {
    use windows_sys::Win32::Security::Cryptography::*;
    let odd = || format!("Não deu para ler {}. Feche o programa que usa esse arquivo e tente de novo.", path.display());
    match fs::symlink_metadata(path) {
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => return Ok(None),
        Ok(m) if m.is_file() && !linked(&m) => {}
        _ => return Err(odd()),
    }
    let mut file = patient(|| fs::File::open(path)).map_err(|_| odd())?;
    struct Hash(BCRYPT_HASH_HANDLE);
    impl Drop for Hash {
        fn drop(&mut self) {
            unsafe { BCryptDestroyHash(self.0) };
        }
    }
    let mut hash = Hash(std::ptr::null_mut());
    let good = |status: i32| if status == 0 { Ok(()) } else { Err(odd()) };
    let mut buf = vec![0; 1 << 16];
    let mut out = [0u8; 32];
    unsafe {
        good(BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &mut hash.0, std::ptr::null_mut(), 0, std::ptr::null(), 0, 0))?;
        loop {
            let n = file.read(&mut buf).map_err(|_| odd())?;
            if n == 0 {
                break;
            }
            good(BCryptHashData(hash.0, buf.as_ptr(), n as u32, 0))?;
        }
        good(BCryptFinishHash(hash.0, out.as_mut_ptr(), 32, 0))?;
    }
    Ok(Some(out.iter().map(|b| format!("{b:02x}")).collect()))
}
/// Resumo curto de um pedido. A confirmação só vale para exatamente o que foi mostrado.
pub fn seal<'a>(parts: impl Iterator<Item = &'a str>) -> String {
    let mut hash = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d_u128;
    for byte in parts.flat_map(|p| p.bytes().chain([0])) {
        hash = (hash ^ u128::from(byte)).wrapping_mul(0x0000_0000_0100_0000_0000_0000_0000_013b);
    }
    format!("{hash:032x}")
}
/// Apaga uma pasta do app, arquivo por arquivo. Para no primeiro atalho, sem segui-lo.
pub fn wipe(dir: &Path) -> std::io::Result<()> {
    if linked(&fs::symlink_metadata(dir)?) {
        return Err(ErrorKind::InvalidInput.into());
    }
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        let meta = fs::symlink_metadata(&path)?;
        if linked(&meta) {
            return Err(ErrorKind::InvalidInput.into());
        }
        if meta.is_dir() {
            wipe(&path)?;
        } else {
            drop_file(&path)?;
        }
    }
    patient(|| fs::remove_dir(dir))
}
/// Arquivo só de leitura também sai.
pub fn drop_file(path: &Path) -> std::io::Result<()> {
    let mut mode = fs::symlink_metadata(path)?.permissions();
    if mode.readonly() {
        #[allow(clippy::permissions_set_readonly_false)]
        mode.set_readonly(false);
        fs::set_permissions(path, mode)?;
    }
    patient(|| fs::remove_file(path))
}
fn free_space(dir: &Path) -> Option<u64> {
    let dir = dir.ancestors().find(|p| p.is_dir())?;
    let mut free = 0;
    let ok = unsafe { GetDiskFreeSpaceExW(wide(dir).as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tests::Scratch;
    use std::process::Command;

    /// Projeto inventado, perfil próprio e pasta de cópias só deste teste.
    pub(crate) struct Lab {
        pub tmp: Scratch,
        pub root: PathBuf,
        pub base: PathBuf,
        pub list: Registry,
    }
    pub(crate) fn run(root: &Path, args: &[&str]) -> String {
        let out = Command::new("git").current_dir(root)
            .args(["-c", "user.name=Teste", "-c", "user.email=teste@localhost", "-c", "core.autocrlf=false", "-c", "protocol.file.allow=always"])
            .args(args).output().unwrap();
        assert!(out.status.success(), "{args:?} {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_owned()
    }
    /// Tudo na pasta, com data, para provar que nada mudou.
    pub(crate) fn photo(root: &Path, skip: &[&str]) -> BTreeMap<String, (Vec<u8>, std::time::SystemTime)> {
        let (mut out, mut dirs) = (BTreeMap::new(), vec![root.to_owned()]);
        while let Some(dir) = dirs.pop() {
            for e in fs::read_dir(dir).unwrap().flatten() {
                let name = e.path().strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                if skip.contains(&name.as_str()) {
                    continue;
                }
                if e.path().is_dir() {
                    dirs.push(e.path());
                } else {
                    out.insert(name, (fs::read(e.path()).unwrap(), e.metadata().unwrap().modified().unwrap()));
                }
            }
        }
        out
    }
    impl Lab {
        pub fn new() -> Self {
            Self::named("Loja")
        }
        pub fn named(name: &str) -> Self {
            let tmp = Scratch::new();
            let root = tmp.dir(name);
            let base = tmp.dir("perfil").join("OrbitaCopias");
            run(&root, &["init", "-q", "-b", "principal"]);
            fs::create_dir(root.join("web")).unwrap();
            for (name, text) in [("web/filtro.js", "um\ndois\n"), ("velho.txt", "sai\n"), ("ação é.txt", "a\r\nb\r\n"), ("-rf", "hífen\n"), (".gitignore", "*.log\nsolto/\n"), (".ai-memory.toml", "project = \"loja\"\n")] {
                fs::write(root.join(name), text).unwrap();
            }
            run(&root, &["add", "--", "."]);
            run(&root, &["commit", "-qm", "base"]);
            Self { tmp, root, base, list: Registry::default() }
        }
        pub fn look(&self) -> Result<Preview, String> {
            look(&self.list, &self.root, &self.base)
        }
        pub fn copy(&mut self) -> Copy {
            let (list, copy) = self.list.plan(&self.root, &self.look().unwrap(), 1).unwrap();
            make(&copy, &self.base).unwrap();
            self.list = list.with(copy.id, |c| c.ready = true);
            self.list.get(copy.id).unwrap().clone()
        }
        fn refused(&self) -> String {
            let error = self.look().unwrap_err();
            assert!(!self.base.exists(), "a recusa criou pasta");
            error
        }
    }
    /// O que o Git acrescenta ao registrar uma cópia. Todo o resto tem de ficar igual.
    const ADDED: [&str; 3] = [".git/worktrees", ".git/refs/heads/orbita-copia-1", ".git/logs/refs/heads/orbita-copia-1"];
    fn sorted(mut list: Vec<String>) -> Vec<String> {
        list.sort();
        list
    }

    #[test]
    fn creating_leaves_the_project_byte_for_byte_and_the_preview_says_what_stays() {
        let mut lab = Lab::new();
        fs::write(lab.root.join("web/filtro.js"), "sem gravar\n").unwrap();
        fs::write(lab.root.join("preparado.txt"), "x\n").unwrap();
        run(&lab.root, &["add", "preparado.txt"]);
        fs::write(lab.root.join("debug.log"), "x").unwrap();
        fs::write(lab.tmp.0.join("AGENTS.md"), "regras").unwrap();
        let before = photo(&lab.root, &[]);
        let seen = lab.look().unwrap();
        assert_eq!(photo(&lab.root, &[]), before, "a prévia escreveu");
        assert!(!lab.base.exists());
        assert_eq!((seen.from.as_str(), seen.subject.as_str(), seen.branch.as_str()), ("principal", "base", "orbita-copia-1"));
        assert_eq!(seen.folder, lab.base.join("1").join("Loja"));
        assert_eq!(sorted(seen.unsaved), ["preparado.txt", "web/filtro.js"]);
        assert_eq!(seen.ignored, ["debug.log"]);
        assert!(seen.above.iter().any(|p| p.ends_with("AGENTS.md")));
        let copy = lab.copy();
        assert_eq!(photo(&lab.root, &ADDED), before, "criar mexeu no projeto");
        let text = |name: &str| fs::read_to_string(copy.folder.join(name)).unwrap().replace('\r', "");
        assert_eq!((text("web/filtro.js").as_str(), text("-rf").as_str(), text("ação é.txt").as_str()), ("um\ndois\n", "hífen\n", "a\nb\n"));
        assert!(!copy.folder.join("preparado.txt").exists() && !copy.folder.join("debug.log").exists());
        assert_eq!(copy.state(), "ok");
        // Com a configuração de quebra de linha deste PC, que é a que a IA vai usar.
        let status = Command::new("git").current_dir(&copy.folder).args(["status", "--porcelain"]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&status.stdout), "");
        assert_eq!(run(&copy.folder, &["symbolic-ref", "--short", "HEAD"]), "orbita-copia-1");
    }
    #[test]
    fn two_editors_do_not_see_each_other_and_the_lock_treats_them_apart() {
        let mut lab = Lab::new();
        let (a, b) = (lab.copy(), lab.copy());
        fs::write(lab.root.join("web/filtro.js"), "projeto\n").unwrap();
        fs::write(a.folder.join("web/filtro.js"), "cópia a\n").unwrap();
        fs::write(b.folder.join("novo.txt"), "cópia b\n").unwrap();
        let text = |root: &Path| fs::read_to_string(root.join("web/filtro.js")).unwrap().replace('\r', "");
        assert_eq!([text(&lab.root), text(&a.folder), text(&b.folder)], ["projeto\n", "cópia a\n", "um\ndois\n"]);
        assert!(!lab.root.join("novo.txt").exists() && !a.folder.join("novo.txt").exists());
        assert!(crate::can_edit(&a.folder, [&lab.root, &b.folder].into_iter()));
        assert!(!crate::can_edit(&a.folder, [&lab.root, &a.folder].into_iter()));
        assert!(!crate::can_edit(&lab.root, [&lab.root].into_iter()));
    }
    /// A conta do que falta trazer roda sozinha e pode cair no meio de uma prévia.
    #[test]
    fn two_readings_of_a_copy_at_once_never_spoil_each_other() {
        let mut lab = Lab::new();
        let copy = lab.copy();
        fs::write(copy.folder.join("web/filtro.js"), "um\nDOIS\n").unwrap();
        let git = Git::open(&copy.project).unwrap();
        let twin = git.twin(&copy);
        let file = copy.holder().join("indice");
        let first = Index::new(&twin, &copy.base, &file).unwrap();
        assert_eq!(contents(&git, &copy).unwrap().changed.len(), 1);
        assert_eq!(first.list(&twin, &["ls-files", "--others", "--exclude-standard", "-z"]).unwrap(), Vec::<String>::new());
        assert_eq!(first.list(&twin, &DIFF).unwrap(), ["web/filtro.js"]);
        drop(first);
        let left = fs::read_dir(copy.holder()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("indice"));
        assert_eq!(left.count(), 0, "sobrou arquivo de trabalho");
    }
    #[test]
    fn three_copies_at_most_and_a_number_never_comes_back() {
        let mut lab = Lab::new();
        let first = lab.copy();
        lab.copy();
        lab.copy();
        assert!(lab.look().unwrap_err().contains("já tem 3"));
        lab.list = lab.list.without(first.id);
        assert_eq!(lab.look().unwrap().id, 4);
        run(&lab.root, &["branch", "orbita-copia-4"]);
        assert_eq!(lab.look().unwrap().id, 5);
    }
    #[test]
    fn unsuitable_projects_are_refused_with_a_reason() {
        let lab = Lab::new();
        let plain = lab.tmp.dir("Sem versão");
        // A pasta dos testes pode estar dentro de um repositório.
        let why = look(&lab.list, &plain, &lab.base).unwrap_err();
        assert!(why.contains("não usa Git") || why.contains("repositório maior"), "{why}");
        assert!(look(&lab.list, &lab.root.join("web"), &lab.base).unwrap_err().contains("repositório maior"));
        let empty = lab.tmp.dir("Vazio");
        run(&empty, &["init", "-q"]);
        assert!(look(&lab.list, &empty, &lab.base).unwrap_err().contains("ainda não tem uma versão salva"));

        run(&lab.root, &["checkout", "-qb", "lado"]);
        fs::write(lab.root.join("velho.txt"), "lado\n").unwrap();
        run(&lab.root, &["commit", "-qam", "lado"]);
        run(&lab.root, &["checkout", "-q", "principal"]);
        fs::write(lab.root.join("velho.txt"), "tronco\n").unwrap();
        run(&lab.root, &["commit", "-qam", "tronco"]);
        let merge = Command::new("git").current_dir(&lab.root).args(["-c", "user.name=T", "-c", "user.email=t@localhost", "merge", "lado"]).output().unwrap();
        assert!(!merge.status.success());
        assert!(lab.refused().contains("junção"));
        run(&lab.root, &["merge", "--abort"]);
        run(&lab.root, &["update-index", "--skip-worktree", "velho.txt"]);
        assert!(lab.refused().contains("esconde"));
        run(&lab.root, &["update-index", "--no-skip-worktree", "velho.txt"]);
        assert!(lab.look().is_ok());
    }
    #[test]
    fn filters_symlinks_and_bad_names_are_refused() {
        let lab = Lab::new();
        fs::write(lab.root.join(".gitattributes"), "*.psd filter=lfs diff=lfs merge=lfs -text\n").unwrap();
        run(&lab.root, &["add", "."]);
        run(&lab.root, &["commit", "-qm", "regra"]);
        // A regra sozinha não atinge ninguém.
        assert!(lab.look().is_ok());
        fs::write(lab.root.join("arte.psd"), "x").unwrap();
        run(&lab.root, &["-c", "filter.lfs.clean=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false", "add", "."]);
        run(&lab.root, &["commit", "-qm", "arte"]);
        assert!(lab.refused().contains("filtro do Git (lfs)"));

        let tree = |mode: &str, name: &str| {
            let lab = Lab::new();
            let blob = run(&lab.root, &["hash-object", "-w", "velho.txt"]);
            run(&lab.root, &["-c", "core.protectNTFS=false", "update-index", "--add", "--cacheinfo", &format!("{mode},{blob},{name}")]);
            run(&lab.root, &["-c", "core.protectNTFS=false", "commit", "-qm", "x"]);
            lab.refused()
        };
        assert!(tree("120000", "atalho").contains("atalhos do Git"));
        assert!(tree("100644", "nul.txt").contains("não guarda igual"));
        assert!(tree("100644", "VELHO.txt").contains("como um só"));
        assert!(tree("100644", &format!("{}/x.txt", "pasta-comprida/".repeat(16).trim_end_matches('/'))).contains("comprido demais"));
    }
    #[test]
    fn names_that_leave_the_folder_or_change_on_windows_are_not_safe() {
        for bad in ["", "../x", "/x", "C:/x", "a/../b", "a//b", ".git/config", "a/.GIT/x", "git~1/x", "a.", "a ", "a/con", "COM1.txt", "a:b", "a\\b", "a\nb"] {
            assert!(safe_name(bad).is_err(), "{bad:?}");
        }
        for good in ["-rf", "ação é.txt", "com espaço/x", ".gitignore", "console.js", "a..b", "commit.txt", "<b>".trim_matches(['<', '>'])] {
            assert!(safe_name(good).is_ok(), "{good:?}");
        }
    }
    #[test]
    fn hooks_and_programs_of_the_repository_never_run() {
        let mut lab = Lab::new();
        let mark = lab.tmp.0.join("rodou.txt");
        let bait = format!("echo x >> '{}'", mark.display()).replace('\\', "/");
        for hook in ["post-checkout", "post-index-change", "reference-transaction", "post-commit"] {
            fs::write(lab.root.join(".git/hooks").join(hook), format!("#!/bin/sh\n{bait}\n")).unwrap();
        }
        for name in ["core.fsmonitor", "filter.isca.smudge", "filter.isca.clean", "diff.external", "gpg.program", "core.pager"] {
            run(&lab.root, &["-c", "core.hooksPath=NUL", "config", name, &bait]);
        }
        run(&lab.root, &["-c", "core.hooksPath=NUL", "config", "log.showSignature", "true"]);
        let copy = lab.copy();
        fs::write(copy.folder.join("velho.txt"), "novo\n").unwrap();
        fs::write(copy.folder.join(".gitattributes"), "* filter=isca\n").unwrap();
        let plan = crate::copies_bring::plan(&copy).unwrap();
        crate::copies_bring::bring(&copy, &plan.token).unwrap();
        let copy = lab.list.get(1).unwrap().clone();
        let seen = crate::copies_leave::check(&copy).unwrap();
        crate::copies_leave::leave(&copy, &seen.token, true).unwrap();
        assert!(!mark.exists(), "um programa do repositório rodou");
        // A isca funciona quando nada a desliga.
        run(&lab.root, &["-c", "core.fsmonitor=false", "branch", "isca"]);
        assert!(mark.exists(), "a isca não prova nada");
    }
    #[test]
    fn submodules_stay_out_and_are_listed() {
        let mut lab = Lab::new();
        let part = lab.tmp.dir("Peça");
        run(&part, &["init", "-q"]);
        fs::write(part.join("peça.txt"), "x\n").unwrap();
        run(&part, &["add", "."]);
        run(&part, &["commit", "-qm", "peça"]);
        run(&lab.root, &["submodule", "--quiet", "add", &part.to_string_lossy().replace('\\', "/"), "peças"]);
        run(&lab.root, &["commit", "-qm", "submódulo"]);
        run(&lab.root, &["config", "submodule.recurse", "true"]);
        assert_eq!(lab.look().unwrap().submodules, ["peças"]);
        let copy = lab.copy();
        assert!(!copy.folder.join("peças/peça.txt").exists());
        assert!(crate::copies_leave::check(&copy).unwrap().clear());
        // Algo posto ali não é explicado pelo Git, e por isso segura a retirada.
        fs::create_dir_all(copy.folder.join("peças")).unwrap();
        fs::write(copy.folder.join("peças/achado.txt"), "x").unwrap();
        assert!(!crate::copies_leave::check(&copy).unwrap().doubts.is_empty());
    }
    #[test]
    fn memory_is_the_same_or_there_is_no_copy() {
        let profile = |lab: &Lab| lab.base.parent().unwrap().to_owned();
        // Marcador fora do Git: vai para a pasta de cima da cópia.
        let mut lab = Lab::new();
        run(&lab.root, &["rm", "-q", "--cached", ".ai-memory.toml"]);
        run(&lab.root, &["commit", "-qm", "sem marcador"]);
        fs::write(lab.root.join(MARKER), "workspace = \"casa\"\nproject = \"loja\"\n").unwrap();
        let copy = lab.copy();
        let found = names(&copy.folder, &profile(&lab));
        assert_eq!((found["workspace"].as_str(), found["project"].as_str()), (Some("casa"), Some("loja")));
        assert!(!copy.folder.join(MARKER).exists());
        // Marcador salvo no Git e depois mudado: a cópia cairia no antigo.
        let lab = Lab::new();
        fs::write(lab.root.join(MARKER), "project = \"outra\"\n").unwrap();
        assert!(lab.refused().contains("marcador de memória do projeto mudou"));
        // Projeto sem marcador, com um no perfil.
        let mut lab = Lab::new();
        run(&lab.root, &["rm", "-q", MARKER]);
        run(&lab.root, &["commit", "-qm", "sem marcador"]);
        fs::write(profile(&lab).join(MARKER), "project = \"perfil\"\n").unwrap();
        assert!(lab.refused().contains("herdaria"));
        fs::remove_file(profile(&lab).join(MARKER)).unwrap();
        let copy = lab.copy();
        assert_eq!(names(&copy.folder, &profile(&lab))["state"], "none");
    }
    #[test]
    fn a_new_version_after_the_preview_or_a_failure_leaves_nothing_behind() {
        let lab = Lab::new();
        let (_, copy) = lab.list.plan(&lab.root, &lab.look().unwrap(), 1).unwrap();
        run(&lab.root, &["commit", "-q", "--allow-empty", "-m", "outra"]);
        assert!(make(&copy, &lab.base).unwrap_err().contains("versão nova"));
        assert!(!lab.base.exists());
        let (_, copy) = lab.list.plan(&lab.root, &lab.look().unwrap(), 1).unwrap();
        // Um conteúdo que falta no Git faz a criação parar no meio.
        let blob = run(&lab.root, &["rev-parse", "HEAD:web/filtro.js"]);
        let object = lab.root.join(".git/objects").join(&blob[..2]).join(&blob[2..]);
        let saved = fs::read(&object).unwrap();
        drop_file(&object).unwrap();
        let refs = run(&lab.root, &["for-each-ref"]);
        assert!(make(&copy, &lab.base).is_err());
        fs::write(&object, saved).unwrap();
        assert!(!copy.holder().exists());
        assert_eq!(run(&lab.root, &["for-each-ref"]), refs);
        assert_eq!(run(&lab.root, &["worktree", "list"]).lines().count(), 1);
        make(&copy, &lab.base).unwrap();
    }
    #[test]
    fn the_list_survives_reopening_and_tells_what_happened_outside() {
        let mut lab = Lab::new();
        let copy = lab.copy();
        let file = lab.tmp.0.join("copias-v1.dat");
        lab.list.save(&file).unwrap();
        let list = Registry::open(&file);
        assert_eq!(list, lab.list);
        assert_eq!(list.get(1).unwrap().state(), "ok");
        assert_eq!(list.of(Path::new(&lab.root.to_string_lossy().to_uppercase())).count(), 1);
        let away = lab.tmp.0.join("levada");
        fs::rename(&copy.folder, &away).unwrap();
        assert_eq!(copy.state(), "missing");
        // Outra pasta no lugar não passa pela cópia.
        fs::create_dir(&copy.folder).unwrap();
        assert_eq!(copy.state(), "moved");
        fs::remove_dir(&copy.folder).unwrap();
        fs::rename(&away, &copy.folder).unwrap();
        assert_eq!(copy.state(), "ok");
        assert_eq!(list.with(1, |c| c.ready = false).get(1).unwrap().state(), "unfinished");
        fs::write(&file, "lixo").unwrap();
        let broken = Registry::open(&file);
        assert!(broken.broken && broken.save(&file).is_err());
        assert!(look(&broken, &lab.root, &lab.base).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"lixo");
    }
}
