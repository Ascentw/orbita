//! O que entra no backup e onde ele pode ficar. Vale só a lista do que entra: nome que não
//! está aqui fica de fora, na cópia e também na restauração.
use super::Places;
use crate::{
    claude::{dirs, uuid},
    store::key,
    vault, wide,
};
use std::{
    fs,
    path::{Component, Path, PathBuf, Prefix},
};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    Storage::FileSystem::{CreateFileW, GetDiskFreeSpaceExW, GetDriveTypeW},
};

pub const FOLDER: &str = "Backup do Órbita";
/// Resultados e anexos que as CLIs guardam junto da conversa.
const KEPT: [&str; 17] = [
    "txt", "log", "json", "jsonl", "md", "html", "htm", "csv", "xml", "pdf", "png", "jpg", "jpeg",
    "webp", "gif", "svg", "bmp",
];

/// Login, chave ou configuração. Nunca entra, nem no meio de uma conversa.
fn secret(name: &str) -> bool {
    name.starts_with(".env")
        || (name.starts_with("settings") && name.ends_with(".json"))
        || matches!(
            name,
            "auth.json"
                | ".credentials.json"
                | "credentials.json"
                | "oauth_creds.json"
                | "token.json"
                | "tokens.json"
                | "config.json"
                | "config.toml"
                | ".claude.json"
        )
}
/// Caminho relativo simples, sem nada que o Windows leia de outro jeito.
fn parts(path: &str) -> Option<Vec<String>> {
    path.split('\\')
        .map(|name| {
            let low = name.to_lowercase();
            let stem = low.split('.').next().unwrap_or("").trim_end();
            let device = matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
                || ["com", "lpt"].iter().any(|d| {
                    stem.strip_prefix(d).is_some_and(|n| {
                        n.chars().count() == 1 && !n.starts_with(char::is_alphabetic)
                    })
                });
            let plain = !name.is_empty()
                && !name.ends_with(['.', ' '])
                && !name.contains(|c: char| c.is_control() || "<>:\"/|?*".contains(c));
            (plain && !device).then_some(low)
        })
        .collect()
}
/// De qual origem é este caminho, relativo ao perfil. `None` fica de fora.
/// Com `folder`, responde se vale a pena entrar na pasta.
pub fn shape(path: &str, folder: bool) -> Option<&'static str> {
    let all = parts(path)?;
    let all: Vec<_> = all.iter().map(String::as_str).collect();
    let name = *all.last()?;
    if secret(name) {
        return None;
    }
    let ext = |list: &[&str]| {
        name.rsplit_once('.')
            .is_some_and(|(_, e)| list.contains(&e))
    };
    let kept = folder && !matches!(name, ".git" | "node_modules") || !folder && ext(&KEPT);
    let digits = |s: &str, n| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
    let rollout = || {
        !folder && name.starts_with("rollout-") && (ext(&["jsonl"]) || name.ends_with(".jsonl.zst"))
    };
    let yes = match all.as_slice() {
        [".claude", "projects", _] => folder,
        [".claude", "projects", _, n] if folder => uuid(n) || n == &"memory",
        [".claude", "projects", _, n] => n
            .strip_suffix(".jsonl")
            .is_some_and(|n| uuid(n) || n.starts_with("agent-")),
        [".claude", "projects", _, n, "custom-title.json" | "precompact.json"] => {
            uuid(n) && !folder
        }
        [".claude", "projects", _, n, "subagents", ..] => {
            uuid(n) && (folder && kept || ext(&["jsonl", "json", "record"]))
        }
        [".claude", "projects", _, n, "workflows", ..] => {
            uuid(n) && (folder && kept || ext(&["jsonl", "json", "js"]))
        }
        // O que o Claude anotou de cada projeto. Só texto.
        [".claude", "projects", _, "memory", _, ..] => folder && kept || ext(&["md"]),
        [".claude", "projects", _, n, "tool-results", rest @ ..] => {
            uuid(n) && (folder || !rest.is_empty()) && kept
        }
        [".codex", "sessions" | "archived_sessions", rest @ ..] => match rest {
            [y] if folder => digits(y, 4),
            [y, m] if folder => digits(y, 4) && digits(m, 2),
            [y, m, d] if folder => digits(y, 4) && digits(m, 2) && digits(d, 2),
            [y, m, d, _] => digits(y, 4) && digits(m, 2) && digits(d, 2) && rollout(),
            [_] => rollout() && all[1] == "archived_sessions",
            _ => false,
        },
        [".gemini", "antigravity-cli", "brain", n] => folder && uuid(n),
        // As versões de um documento são gravadas como `plano.md.resolved.3`.
        [".gemini", "antigravity-cli", "brain", n, _, ..] => {
            uuid(n) && (kept || !folder && name.contains(".md.resolved"))
        }
        [".gemini", "antigravity-cli", "conversations", n] if !folder => [".pb", ".db", ".db-wal"]
            .iter()
            .any(|e| n.strip_suffix(e).is_some_and(uuid)),
        ["appdata", "local", "orbitadesktop" | "orbitabeta", _] => !folder && ext(&["dat"]),
        _ => false,
    };
    yes.then_some(match all[0] {
        ".claude" => "claude",
        ".codex" => "codex",
        ".gemini" => "agy",
        _ => "orbita",
    })
}
pub fn covered(path: &str) -> Option<&'static str> {
    shape(path, false)
}

impl Places {
    /// Pastas que o backup só lê. Nada é gravado dentro delas.
    fn closed(&self) -> Vec<PathBuf> {
        [".claude", ".codex", ".gemini"]
            .iter()
            .map(|n| self.profile.join(n))
            .chain([self.own.clone()])
            .collect()
    }
}
/// Nome verdadeiro, mesmo que o fim do caminho ainda não exista.
fn real(path: &Path) -> PathBuf {
    path.ancestors()
        .find_map(|p| {
            let rest = path.strip_prefix(p).ok()?;
            Some(fs::canonicalize(p).ok()?.join(rest))
        })
        .unwrap_or_else(|| path.to_owned())
}
fn inside(path: &Path, base: &Path) -> bool {
    key(path).starts_with(key(base)) || key(&real(path)).starts_with(key(&real(base)))
}
fn checked(places: &Places, path: &Path) -> Result<(), String> {
    let text = path.to_str().unwrap_or("");
    let mut names = path.components();
    let disk =
        matches!(names.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)));
    if !disk
        || !path.is_absolute()
        || names.any(|c| match c {
            Component::RootDir => false,
            Component::Normal(n) => parts(n.to_str().unwrap_or("")).is_none(),
            _ => true,
        })
        || text.contains('/')
    {
        return Err("Escolha o caminho completo de uma pasta deste PC, como D:\\Pasta.".into());
    }
    let root = path.ancestors().last().unwrap_or(path);
    if !matches!(unsafe { GetDriveTypeW(wide(root).as_ptr()) }, 2 | 3) {
        return Err("Escolha uma pasta em um disco ligado a este PC.".into());
    }
    if places.closed().iter().any(|p| inside(path, p)) {
        return Err("Esta pasta guarda as conversas originais. Escolha outra, fora dela.".into());
    }
    Ok(())
}
/// Pasta do cofre para o lugar escolhido. Não grava nada.
pub fn destination(places: &Places, chosen: &Path) -> Result<PathBuf, String> {
    checked(places, chosen)?;
    if !dirs(chosen) {
        return Err(
            "Escolha uma pasta que já existe, sem atalho nem sincronização no caminho.".into(),
        );
    }
    if vault::exists(chosen) {
        return Ok(chosen.to_owned());
    }
    if chosen.ancestors().any(vault::exists) {
        return Err("Esta pasta fica dentro de um backup do Órbita. Escolha outra.".into());
    }
    Ok(chosen.join(FOLDER))
}
/// Confere a pasta que vai receber a restauração: nova, com a de cima já existente, ou vazia.
pub fn target(places: &Places, root: &Path, path: &Path) -> Result<(), String> {
    checked(places, path)?;
    if inside(path, root) || path.ancestors().any(vault::exists) {
        return Err("Esta pasta fica dentro do backup. Escolha outra.".into());
    }
    let linked = "Escolha uma pasta nova dentro de outra que já existe, sem atalho no caminho.";
    if fs::symlink_metadata(path).is_ok() {
        if !dirs(path) {
            return Err(linked.into());
        }
        let mut items = fs::read_dir(path).map_err(|e| vault::explain(&e))?;
        if items.next().is_some() {
            return Err(
                "A pasta precisa estar vazia. Escolha outra ou digite um nome novo.".into(),
            );
        }
    } else if !path.parent().is_some_and(dirs) {
        return Err(linked.into());
    }
    Ok(())
}
pub fn free(dir: &Path) -> Result<u64, String> {
    #[cfg(test)]
    if let Some(n) = vault::fault::FREE.get() {
        return Ok(n);
    }
    // A pasta pode não existir ainda. A de cima responde pelo mesmo disco.
    let dir = dir.ancestors().find(|p| p.is_dir()).unwrap_or(dir);
    let mut free = 0;
    let done = unsafe {
        GetDiskFreeSpaceExW(
            wide(dir).as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if done == 0 {
        return Err("Não consegui ver o espaço livre do disco escolhido.".into());
    }
    Ok(free)
}
/// Número do disco físico. Duas letras podem ser partes do mesmo disco.
fn disk(path: &Path) -> Option<u32> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{
            Ioctl::{IOCTL_STORAGE_GET_DEVICE_NUMBER, STORAGE_DEVICE_NUMBER},
            IO::DeviceIoControl,
        },
    };
    let letter = real(path)
        .to_str()?
        .trim_start_matches(r"\\?\")
        .get(..2)
        .filter(|l| l.ends_with(':'))?
        .to_owned();
    unsafe {
        // Acesso zero: só pergunta sobre o disco, sem ler nem precisar de administrador.
        let handle = CreateFileW(
            wide(format!(r"\\.\{letter}")).as_ptr(),
            0,
            7,
            std::ptr::null(),
            3,
            0,
            std::ptr::null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut seen = STORAGE_DEVICE_NUMBER::default();
        let mut size = 0;
        let done = DeviceIoControl(
            handle,
            IOCTL_STORAGE_GET_DEVICE_NUMBER,
            std::ptr::null(),
            0,
            (&raw mut seen).cast(),
            size_of::<STORAGE_DEVICE_NUMBER>() as _,
            &mut size,
            std::ptr::null_mut(),
        );
        CloseHandle(handle);
        (done != 0).then_some(seen.DeviceNumber)
    }
}
/// `None` quando o Windows não diz.
pub fn same_disk(a: &Path, b: &Path) -> Option<bool> {
    Some(disk(a)? == disk(b)?)
}
