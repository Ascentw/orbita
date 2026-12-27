//! O que mudou na pasta desde o último commit, só para ler. Não escreve no projeto, não usa a
//! rede e não roda gancho, filtro ou comparador que o repositório tenha configurado.
use serde_json::{json, Value};
use std::{
    fs,
    io::{ErrorKind, Read},
    os::windows::{fs::MetadataExt, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const BYTES: u64 = 4_000_000;
const FILES: usize = 300;
const ROWS: usize = 8_000;
const FILE_ROWS: usize = 1_500;
const FILE_BYTES: u64 = 200_000;
const WIDTH: usize = 400;
const PATIENCE: Duration = Duration::from_secs(20);
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const NO_GIT: &str = "Esta pasta não usa Git. Sem uma versão salva, não há com o que comparar.";
const IGNORED: &str = "O Git da pasta de cima ignora esta pasta. Não há versão salva para comparar.";
const UNREAD: &str = "Não deu para ler as mudanças desta pasta. Nada foi alterado.";

/// Número na versão anterior, número na atual e texto. Só um dos dois: saiu ou entrou.
type Row = (Option<u32>, Option<u32>, String);
#[derive(Debug, Default, PartialEq)]
pub struct File {
    pub name: String,
    pub state: &'static str,
    pub rows: Vec<Row>,
    /// Por que não há linhas: arquivo binário, nome de segredo ou tamanho.
    pub note: &'static str,
    pub added: usize,
    pub removed: usize,
}
#[derive(Debug, Default, PartialEq)]
pub struct Changes {
    pub files: Vec<File>,
    pub more: usize,
}
impl Changes {
    pub fn view(&self) -> Value {
        let files: Vec<_> = self.files.iter().map(|f| {
            json!({"name":clean(&f.name),"state":f.state,"rows":f.rows,"note":f.note,"added":f.added,"removed":f.removed})
        }).collect();
        json!({"files":files,"more":self.more})
    }
}

pub fn read(root: &Path) -> Result<Changes, String> {
    read_since(root, None)
}
/// `since` compara com um ponto escolhido, e não com a última versão salva. Numa cópia separada,
/// a IA pode ter gravado versões no ramo dela, e isso também é mudança.
pub fn read_since(root: &Path, since: Option<&str>) -> Result<Changes, String> {
    let top = git(root, &[], &["rev-parse", "--show-toplevel"])?.text();
    // `core.worktree` poderia apontar para fora do projeto.
    let real = |p: &Path| fs::canonicalize(p).map_err(|_| UNREAD.to_string());
    let (here, top) = (real(root)?, real(Path::new(top.trim()))?);
    if !here.starts_with(&top) {
        return Err(NO_GIT.into());
    }
    // Sem isto, uma pasta ignorada diria que nada mudou.
    if here != top && git(root, &[], &["check-ignore", "-q", "."]).is_ok() {
        return Err(IGNORED.into());
    }
    let quiet = mute(root)?;
    let base = match since {
        Some(base) => base.to_owned(),
        None => match git(root, &[], &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]) {
            Ok(out) => out.text().trim().to_owned(),
            Err(_) => EMPTY_TREE.to_owned(),
        },
    };
    let diff = git(root, &quiet, &[
        "diff", &base, "--patch-with-raw", "-z", "--relative", "--no-renames", "--no-ext-diff",
        "--no-textconv", "--no-color", "--ignore-submodules=all", "--unified=3", "--", ".",
    ])?;
    let mut files = parse(&diff.bytes)?;
    if diff.bytes.len() as u64 == BYTES {
        if let Some(f) = files.iter_mut().rfind(|f| !f.rows.is_empty()) {
            f.note = "cut";
        }
    }
    // Comparado com a última versão, um conflito aparece como alteração comum.
    let fights = git(root, &[], &["ls-files", "--unmerged", "-z", "--", "."])?.text();
    for entry in fights.split_terminator('\0') {
        let name = entry.split_once('\t').map_or("", |e| e.1);
        if let Some(f) = files.iter_mut().find(|f| f.name == name) {
            f.state = "conflict";
        }
    }
    let loose = git(root, &quiet, &["ls-files", "--others", "--exclude-standard", "-z", "--", "."])?;
    let text = loose.text();
    let names: Vec<_> = text.split_terminator('\0').collect();
    let more = (files.len() + names.len()).saturating_sub(FILES);
    files.truncate(FILES);
    let mut read = 0;
    for name in names.into_iter().take(FILES - files.len()) {
        let file = if read < ROWS {
            untracked(root, name)
        } else {
            File { name: name.into(), state: "new", note: "cut", ..Default::default() }
        };
        read += file.rows.len();
        files.push(file);
    }
    let mut left = ROWS;
    for f in &mut files {
        if secret(&f.name) {
            f.rows.clear();
            f.note = "secret";
        }
        if f.rows.len() > FILE_ROWS.min(left) {
            f.rows.truncate(FILE_ROWS.min(left));
            f.note = "cut";
        }
        left -= f.rows.len();
    }
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(Changes { files, more })
}
/// Nome comum de arquivo com segredo. Aparece na lista, sem o conteúdo.
fn secret(name: &str) -> bool {
    let name = name.rsplit('/').next().unwrap_or(name).to_lowercase();
    name.starts_with(".env")
        || [".pem", ".key", ".pfx", ".p12", ".kdbx", ".ppk"].iter().any(|e| name.ends_with(e))
        || ["auth.json", "credentials.json", ".npmrc", ".netrc", ".pypirc", ".git-credentials"].contains(&name.as_str())
        || ["id_rsa", "id_ed25519", "id_ecdsa", "secrets.", "secret."].iter().any(|s| name.starts_with(s))
}
fn untracked(root: &Path, name: &str) -> File {
    let mut file = File { name: name.into(), state: "new", ..Default::default() };
    let path = root.join(name);
    let usable = fs::symlink_metadata(&path).ok().filter(|m| m.is_file() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0);
    let Some(meta) = usable.filter(|_| !secret(name)) else {
        file.note = "unseen";
        return file;
    };
    if meta.len() > FILE_BYTES {
        file.note = "cut";
        return file;
    }
    let Ok(bytes) = fs::read(&path) else {
        file.note = "unseen";
        return file;
    };
    if bytes.contains(&0) {
        file.note = "binary";
        return file;
    }
    for (n, line) in String::from_utf8_lossy(&bytes).lines().enumerate() {
        file.rows.push((None, Some(n as u32 + 1), clip(line)));
    }
    file.added = file.rows.len();
    file
}
/// Um caractere que inverte a direção do texto faria a linha parecer outra.
pub(crate) fn clean(text: &str) -> String {
    let hidden = |c: char| c.is_control() && c != '\t' || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    text.chars().map(|c| if hidden(c) { '·' } else { c }).collect()
}
fn clip(line: &str) -> String {
    let line = line.trim_end_matches('\r');
    match line.char_indices().nth(WIDTH) {
        Some((at, _)) => clean(&line[..at]) + "…",
        None => clean(line),
    }
}
/// Primeiro a lista, com os nomes crus entre zeros. Depois um trecho por arquivo, na mesma ordem.
fn parse(out: &[u8]) -> Result<Vec<File>, String> {
    let mut files = vec![];
    let mut rest = out;
    let next = |rest: &mut &[u8]| -> Option<String> {
        let at = rest.iter().position(|b| *b == 0)?;
        let cell = String::from_utf8_lossy(&rest[..at]).into_owned();
        *rest = &rest[at + 1..];
        Some(cell)
    };
    while rest.first() == Some(&b':') {
        let (Some(head), Some(name)) = (next(&mut rest), next(&mut rest)) else {
            return Err(UNREAD.into());
        };
        let state = match head.rsplit(' ').next().and_then(|s| s.chars().next()) {
            Some('A') => "new",
            Some('D') => "gone",
            Some('T') => "type",
            _ => "changed",
        };
        files.push(File { name, state, ..Default::default() });
    }
    if rest.first() == Some(&0) {
        rest = &rest[1..];
    }
    let text = String::from_utf8_lossy(rest);
    let mut at = None;
    let mut taken = 0;
    let (mut old, mut new) = (0, 0);
    let mut inside = false;
    for line in text.split('\n') {
        if line.starts_with("diff --git ") {
            // Troca de tipo rende dois trechos para um nome só.
            let again = at.is_some_and(|i: usize| files[i].state == "type" && taken == 1);
            if again {
                taken = 2;
            } else {
                at = Some(at.map_or(0, |i| i + 1));
                taken = 1;
            }
            inside = false;
            continue;
        }
        let Some(file) = at.and_then(|i| files.get_mut(i)) else { continue };
        if let Some(range) = line.strip_prefix("@@ -") {
            let mut parts = range.split(' ');
            let mut start = |sign: char| {
                let cell = parts.next().unwrap_or("").trim_start_matches(sign);
                cell.split(',').next().and_then(|n| n.parse().ok()).unwrap_or(0)
            };
            (old, new) = (start('-'), start('+'));
            inside = true;
            if !file.rows.is_empty() {
                file.rows.push((None, None, String::new()));
            }
        } else if !inside {
            if line.starts_with("Binary files ") {
                file.note = "binary";
            }
        } else if let Some(text) = line.strip_prefix('+') {
            file.rows.push((None, Some(new), clip(text)));
            file.added += 1;
            new += 1;
        } else if let Some(text) = line.strip_prefix('-') {
            file.rows.push((Some(old), None, clip(text)));
            file.removed += 1;
            old += 1;
        } else if let Some(text) = line.strip_prefix(' ') {
            file.rows.push((Some(old), Some(new), clip(text)));
            (old, new) = (old + 1, new + 1);
        }
    }
    let seen = at.map_or(0, |i| i + 1);
    for file in files.iter_mut().skip(seen) {
        file.note = "cut";
    }
    Ok(files)
}
/// Desliga, só nesta leitura, os filtros que o Git rodaria para comparar um arquivo.
pub(crate) fn mute(root: &Path) -> Result<Vec<String>, String> {
    let mut args = vec![];
    // Se a configuração não abrir, não há como saber o que desligar. Melhor não comparar.
    let out = git(root, &[], &["config", "--list", "--name-only", "-z"])?;
    for key in out.text().split_terminator('\0') {
        let Some((name, _)) = key.strip_prefix("filter.").and_then(|k| k.rsplit_once('.')) else {
            continue;
        };
        if name.contains(['=', '\n']) {
            return Err(UNREAD.into());
        }
        for (field, value) in [("clean", ""), ("smudge", ""), ("process", ""), ("required", "false")] {
            args.extend(["-c".into(), format!("filter.{name}.{field}={value}")]);
        }
    }
    Ok(args)
}
struct Output {
    bytes: Vec<u8>,
}
impl Output {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }
}
/// Git sem gancho, monitor de arquivos, rede nem configuração herdada de quem chamou.
pub(crate) fn command(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    // Uma variável herdada poderia apontar para outro repositório ou trazer configuração.
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().to_uppercase().starts_with("GIT_") {
            cmd.env_remove(name);
        }
    }
    cmd.current_dir(root)
        .args(["-c", "core.hooksPath=NUL", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false"])
        .args(["-c", "core.safecrlf=false", "-c", "diff.suppressBlankEmpty=false"])
        .creation_flags(0x0800_0000)
        .env("LC_ALL", "C")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "none")
        .env("GIT_NO_LAZY_FETCH", "1");
    cmd
}
fn git(root: &Path, extra: &[String], args: &[&str]) -> Result<Output, String> {
    let child = command(root)
        .args(extra)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = child.map_err(|e| match e.kind() {
        ErrorKind::NotFound => "O Git não está instalado neste PC.".to_string(),
        _ => UNREAD.into(),
    })?;
    let (out, err) = (child.stdout.take(), child.stderr.take());
    let (mut bytes, mut why) = (vec![], vec![]);
    let end = Instant::now() + PATIENCE;
    let status = std::thread::scope(|s| {
        // Ao soltar a saída no limite, o próprio Git encerra.
        s.spawn(|| out.map(|o| o.take(BYTES).read_to_end(&mut bytes)));
        s.spawn(|| err.map(|e| e.take(20_000).read_to_end(&mut why)));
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
    if status.success() || bytes.len() as u64 == BYTES {
        return Ok(Output { bytes });
    }
    let why = String::from_utf8_lossy(&why);
    Err(if why.contains("not a git repository") || why.contains("must be run in a work tree") {
        NO_GIT
    } else if why.contains("dubious ownership") {
        "O Git não confia nesta pasta porque ela pertence a outro usuário do Windows."
    } else {
        UNREAD
    }
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Scratch;
    use std::path::PathBuf;

    fn run(root: &Path, args: &[&str]) {
        let out = Command::new("git").current_dir(root)
            .args(["-c", "user.name=Teste", "-c", "user.email=teste@localhost", "-c", "core.autocrlf=false"])
            .args(args).output().unwrap();
        assert!(out.status.success(), "{args:?} {}", String::from_utf8_lossy(&out.stderr));
    }
    fn repo() -> (Scratch, PathBuf) {
        let tmp = Scratch::new();
        let root = tmp.dir("Loja");
        run(&root, &["init", "-q"]);
        fs::create_dir(root.join("web")).unwrap();
        fs::write(root.join("web/filtro.js"), "um\ndois\ntrês\n\nfim\n").unwrap();
        fs::write(root.join("velho.txt"), "sai\n").unwrap();
        fs::write(root.join(".gitignore"), "ignorado.txt\n").unwrap();
        run(&root, &["add", "."]);
        run(&root, &["commit", "-qm", "base"]);
        (tmp, root)
    }
    fn names(c: &Changes) -> Vec<(&str, &str)> {
        c.files.iter().map(|f| (f.name.as_str(), f.state)).collect()
    }
    /// Tudo na pasta, com o índice do Git, para provar que ler não escreve.
    fn photo(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        let (mut out, mut dirs) = (vec![], vec![root.to_owned()]);
        while let Some(dir) = dirs.pop() {
            for e in fs::read_dir(dir).unwrap().flatten() {
                if e.path().is_dir() { dirs.push(e.path()) } else { out.push((e.path(), fs::read(e.path()).unwrap())) }
            }
        }
        out.sort();
        out
    }
    #[test]
    fn shows_edited_new_and_removed_files_without_touching_the_folder() {
        let (_tmp, root) = repo();
        assert_eq!(read(&root).unwrap(), Changes::default());
        run(&root, &["config", "diff.suppressBlankEmpty", "true"]);
        fs::write(root.join("web/filtro.js"), "um\nDOIS\ntrês\n\nfim\nquatro\n").unwrap();
        fs::write(root.join("com espaço é.txt"), "oi\n").unwrap();
        fs::write(root.join("ignorado.txt"), "x").unwrap();
        fs::write(root.join("foto.bin"), [1, 0, 2]).unwrap();
        fs::remove_file(root.join("velho.txt")).unwrap();
        let before = photo(&root);
        let c = read(&root).unwrap();
        assert_eq!(photo(&root), before);
        assert_eq!(names(&c), [("com espaço é.txt", "new"), ("foto.bin", "new"), ("velho.txt", "gone"), ("web/filtro.js", "changed")]);
        assert_eq!(c.files[1].note, "binary");
        let f = &c.files[3];
        assert_eq!((f.added, f.removed), (2, 1));
        let row = |o: Option<u32>, n: Option<u32>, t: &str| (o, n, t.to_string());
        assert_eq!(f.rows, [row(Some(1), Some(1), "um"), row(Some(2), None, "dois"), row(None, Some(2), "DOIS"), row(Some(3), Some(3), "três"), row(Some(4), Some(4), ""), row(Some(5), Some(5), "fim"), row(None, Some(6), "quatro")]);
    }
    #[test]
    fn never_runs_programs_set_by_the_repository() {
        let (tmp, root) = repo();
        let mark = tmp.0.join("rodou.txt");
        let bait = format!("echo x >> '{}'; cat", mark.display()).replace('\\', "/");
        fs::write(root.join(".gitattributes"), "*.js filter=isca diff=isca\n").unwrap();
        for key in ["filter.isca.clean", "filter.isca.process", "diff.isca.command", "diff.isca.textconv", "diff.external", "core.fsmonitor", "core.pager"] {
            run(&root, &["config", key, &bait]);
        }
        run(&root, &["config", "filter.isca.required", "true"]);
        fs::write(root.join(".git/hooks/post-index-change"), format!("#!/bin/sh\necho x > '{}'\n", mark.to_string_lossy().replace('\\', "/"))).unwrap();
        fs::write(root.join("web/filtro.js"), "outro\n").unwrap();
        let c = read(&root).unwrap();
        assert!(!mark.exists(), "um programa do repositório rodou");
        assert_eq!(c.files.iter().find(|f| f.name == "web/filtro.js").unwrap().added, 1);
        // A isca funciona: sem as travas, o Git roda o filtro.
        run(&root, &["config", "--unset", "filter.isca.process"]);
        let _ = Command::new("git").current_dir(&root).args(["-c", "core.fsmonitor=false", "hash-object", "--path=web/filtro.js", "web/filtro.js"]).stdin(Stdio::null()).output();
        assert!(mark.exists(), "a isca não prova nada");
    }
    #[test]
    fn a_child_folder_never_shows_the_rest_of_the_repository() {
        let (_tmp, root) = repo();
        fs::write(root.join("fora.txt"), "não mostrar").unwrap();
        fs::write(root.join("velho.txt"), "mudou\n").unwrap();
        fs::write(root.join("web/novo.js"), "a\n").unwrap();
        assert_eq!(names(&read(&root.join("web")).unwrap()), [("novo.js", "new")]);
        fs::create_dir(root.join("fora do git")).unwrap();
        fs::write(root.join("fora do git/a.txt"), "a\n").unwrap();
        fs::write(root.join(".gitignore"), "fora do git/\n").unwrap();
        assert_eq!(read(&root.join("fora do git")).unwrap_err(), IGNORED);
    }
    #[test]
    fn secrets_are_listed_without_content() {
        let (_tmp, root) = repo();
        for name in [".env.local", "chave.pem", "web/auth.json"] {
            fs::write(root.join(name), "ISCA-segredo\n").unwrap();
        }
        fs::write(root.join(".env"), "a\n").unwrap();
        run(&root, &["add", ".env"]);
        run(&root, &["commit", "-qm", "env"]);
        fs::write(root.join(".env"), "ISCA-segredo\n").unwrap();
        let c = read(&root).unwrap();
        assert_eq!(c.files.len(), 4);
        assert!(!c.view().to_string().contains("ISCA"));
    }
    #[test]
    fn explains_missing_git_and_reads_a_repository_without_commits() {
        let tmp = Scratch::new();
        let root = tmp.dir("Nova");
        // A pasta de teste pode ficar dentro de um repositório que a ignora.
        assert!([NO_GIT, IGNORED].contains(&read(&root).unwrap_err().as_str()));
        run(&root, &["init", "-q"]);
        fs::write(root.join("a.txt"), "um\n").unwrap();
        fs::write(root.join("b.txt"), "dois\n").unwrap();
        run(&root, &["add", "a.txt"]);
        assert_eq!(names(&read(&root).unwrap()), [("a.txt", "new"), ("b.txt", "new")]);
    }
    #[test]
    fn conflicts_and_big_changes_stay_readable() {
        let (_tmp, root) = repo();
        run(&root, &["checkout", "-qb", "lado"]);
        fs::write(root.join("velho.txt"), "lado\n").unwrap();
        run(&root, &["commit", "-qam", "lado"]);
        run(&root, &["checkout", "-q", "-"]);
        fs::write(root.join("velho.txt"), "tronco\n").unwrap();
        run(&root, &["commit", "-qam", "tronco"]);
        let merge = Command::new("git").current_dir(&root).args(["-c", "user.name=T", "-c", "user.email=t@localhost", "merge", "lado"]).output().unwrap();
        assert!(!merge.status.success());
        fs::write(root.join("web/filtro.js"), "linha\n".repeat(5_000)).unwrap();
        let c = read(&root).unwrap();
        assert!(names(&c).contains(&("velho.txt", "conflict")), "{:?}", names(&c));
        let big = c.files.iter().find(|f| f.name == "web/filtro.js").unwrap();
        assert_eq!((big.rows.len(), big.note, big.added), (FILE_ROWS, "cut", 5_000));
    }
    #[test]
    fn a_huge_change_is_cut_and_says_so() {
        let (_tmp, root) = repo();
        fs::write(root.join("dados.csv"), "1;2;3\n".repeat(700_000)).unwrap();
        fs::write(root.join("zinco é.txt"), "a\r\nb\r\n").unwrap();
        run(&root, &["add", "."]);
        run(&root, &["commit", "-qm", "dados"]);
        fs::write(root.join("dados.csv"), "3;2;1\n".repeat(700_000)).unwrap();
        fs::write(root.join("zinco é.txt"), "a\r\nc\r\n").unwrap();
        for i in 0..FILES + 5 {
            fs::write(root.join(format!("solto {i}.txt")), "x\n").unwrap();
        }
        let c = read(&root).unwrap();
        assert_eq!((c.files.len(), c.more), (FILES, 7));
        let of = |name: &str| c.files.iter().find(|f| f.name == name).unwrap();
        assert_eq!((of("dados.csv").note, of("dados.csv").rows.len()), ("cut", FILE_ROWS));
        // O que não coube diz que não coube, em vez de parecer uma mudança vazia.
        assert_eq!(of("zinco é.txt").note, "cut");
        assert!(c.view().to_string().len() < 6_000_000);
    }
}
