//! Shared memory an agent may use in a folder, read from the nearest `.ai-memory.toml`.
//! Inside the user profile a child folder inherits the marker above it, even with its own Git
//! repository. Outside it, only folders of the same repository do. See tests/memoria.
//! Only the marker is read. The server is never consulted, so no handoff is consumed.
use serde::Serialize;
use std::{
    fs::File,
    io::{ErrorKind, Read},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
const MARKER: &str = ".ai-memory.toml";

#[derive(Serialize, Debug, Default, PartialEq)]
pub(crate) struct Scope {
    /// `own`, `inherited`, `none` or `unknown`.
    state: &'static str,
    folder: Option<PathBuf>,
    workspace: Option<String>,
    project: Option<String>,
}

const AUTO_HANDOFF: &str = "AI_MEMORY_AUTO_HANDOFF";

/// Opção oficial do ai-memory por sessão. A conversa continua gravada, mas não deixa um repasse
/// que a próxima tarefa da pasta receberia no lugar dela. O AGY fica de fora: sem o repasse, a
/// conversa dele aparece para a outra tarefa na hora, como recuperação.
pub(crate) fn no_handoff(agent: &str, chosen: bool) -> Option<(&'static str, &'static str)> {
    (!chosen && matches!(agent, "claude" | "codex")).then_some((AUTO_HANDOFF, "off"))
}
/// Quem já definiu a variável no Windows decide.
pub(crate) fn chosen() -> bool {
    std::env::var_os(AUTO_HANDOFF).is_some_and(|v| !v.is_empty())
}

pub(crate) fn scope(path: &Path) -> Scope {
    within(path, &crate::home())
}

pub(crate) fn within(path: &Path, profile: &Path) -> Scope {
    let empty = |state| Scope {
        state,
        ..Scope::default()
    };
    if crate::store::validate(path).is_err() || !crate::claude::dirs(path) {
        return empty("unknown");
    }
    let same = |a: &Path, b: &Path| crate::store::key(a) == crate::store::key(b);
    // O ai-memory sobe até o perfil. Fora dele, até a raiz do Git, ou só olha a própria pasta.
    let top = path
        .ancestors()
        .find(|dir| same(dir, profile))
        .or_else(|| path.ancestors().find(|dir| dir.join(".git").exists()))
        .unwrap_or(path);
    for folder in path.ancestors().take_while(|dir| dir.starts_with(top)) {
        let text = match read(&folder.join(MARKER)) {
            Ok(text) => text,
            Err(ErrorKind::NotFound) => continue,
            Err(_) => return empty("unknown"),
        };
        let Ok(doc) = toml_edit::Document::parse(text.trim_start_matches('\u{feff}')) else {
            return empty("unknown");
        };
        return Scope {
            state: if folder == path { "own" } else { "inherited" },
            folder: Some(folder.to_owned()),
            workspace: value(&doc, "workspace"),
            project: value(&doc, "project"),
        };
    }
    empty("none")
}

fn read(marker: &Path) -> Result<String, ErrorKind> {
    let kind = |e: std::io::Error| e.kind();
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    marker.symlink_metadata().map_err(kind)?;
    if !crate::claude::local(marker, false) {
        return Err(ErrorKind::InvalidData);
    }
    let mut text = String::new();
    let file = File::options()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(marker)
        .map_err(kind)?;
    if file.metadata().map_err(kind)?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(ErrorKind::InvalidData);
    }
    file.take(65_537).read_to_string(&mut text).map_err(kind)?;
    if text.len() > 65_536 || text.contains('\0') {
        return Err(ErrorKind::InvalidData);
    }
    Ok(text)
}

fn value(doc: &toml_edit::Document<&str>, key: &str) -> Option<String> {
    let name = doc.get(key)?.as_str()?;
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    };
    (!name.trim().is_empty() && name.chars().count() <= 120 && !name.chars().any(hidden))
        .then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Scratch;
    use std::fs;

    fn named(scope: &Scope) -> (Option<&str>, Option<&str>) {
        (scope.workspace.as_deref(), scope.project.as_deref())
    }

    #[test]
    fn marker_of_the_folder_wins_over_the_one_above() {
        let tmp = Scratch::new();
        let child = tmp.dir("Mestre/Loja");
        fs::write(tmp.0.join("Mestre").join(MARKER), "project = \"mestre\"\n").unwrap();
        fs::write(
            child.join(MARKER),
            "# nota\nworkspace = \"casa\" # comentário\nproject = 'loja'\n",
        )
        .unwrap();
        let found = scope(&child);
        assert_eq!(found.state, "own");
        assert_eq!(found.folder.as_deref(), Some(child.as_path()));
        assert_eq!(named(&found), (Some("casa"), Some("loja")));
    }
    #[test]
    fn packaged_examples_keep_their_own_memory() {
        // O guia manda testar nelas. Sem marcador, a conversa iria para o projeto que guarda o pacote.
        let found = scope(&Path::new(env!("CARGO_MANIFEST_DIR")).join("Exemplos"));
        assert_eq!(found.state, "own");
        assert_eq!(named(&found), (Some("default"), Some("orbita-exemplos")));
    }
    #[test]
    fn nested_repository_still_inherits_and_says_from_where() {
        let tmp = Scratch::new();
        let child = tmp.dir("Mestre/pacotes/app");
        let scope = |path: &Path| within(path, &tmp.0);
        fs::create_dir(child.join(".git")).unwrap();
        fs::write(tmp.0.join("Mestre").join(MARKER), "project = \"mestre\"\n").unwrap();
        let found = scope(&child);
        assert_eq!(found.state, "inherited");
        assert_eq!(found.folder, Some(tmp.0.join("Mestre")));
        assert_eq!(named(&found), (None, Some("mestre")));
    }
    #[test]
    fn outside_the_profile_only_the_same_repository_inherits() {
        // Regra do ai-memory 3.7.7, conferida em tests/memoria.
        let tmp = Scratch::new();
        let (top, web, app) = (
            tmp.dir("Mestre"),
            tmp.dir("Mestre/web"),
            tmp.dir("Mestre/app"),
        );
        fs::write(top.join(MARKER), "project = \"mestre\"\n").unwrap();
        fs::create_dir(app.join(".git")).unwrap();
        let away = tmp.dir("Perfil");
        assert_eq!(within(&web, &away).state, "none");
        assert_eq!(within(&top, &away).state, "own");
        fs::create_dir(top.join(".git")).unwrap();
        assert_eq!(within(&web, &away).state, "inherited");
        assert_eq!(within(&app, &away).state, "none");
        // Dentro do perfil sobe até ele, inclusive, e não passa dele.
        assert_eq!(within(&app, &top).state, "inherited");
        assert_eq!(within(&app, &app).state, "none");
    }
    #[test]
    fn only_claude_and_codex_close_without_a_handoff_and_a_choice_is_kept() {
        assert_eq!(
            no_handoff("claude", false),
            Some(("AI_MEMORY_AUTO_HANDOFF", "off"))
        );
        assert_eq!(no_handoff("codex", false), no_handoff("claude", false));
        assert_eq!(no_handoff("agy", false), None);
        assert_eq!(no_handoff("claude", true), None);
    }
    #[test]
    fn missing_marker_and_missing_folder_are_different_answers() {
        let tmp = Scratch::new();
        let loja = tmp.dir("Loja");
        assert_eq!(within(&loja, &loja).state, "none");
        assert_eq!(scope(&tmp.0.join("nao-existe")).state, "unknown");
    }
    #[test]
    fn unreadable_marker_is_unknown_and_never_falls_back_to_the_parent() {
        let tmp = Scratch::new();
        let child = tmp.dir("Mestre/Loja");
        let scope = |path: &Path| within(path, &tmp.0);
        fs::write(tmp.0.join("Mestre").join(MARKER), "project = \"mestre\"\n").unwrap();
        fs::write(child.join(MARKER), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(scope(&child).state, "unknown");
        fs::write(child.join(MARKER), vec![b'#'; 70_000]).unwrap();
        assert_eq!(scope(&child).state, "unknown");
        fs::remove_file(child.join(MARKER)).unwrap();
        fs::create_dir(child.join(MARKER)).unwrap();
        assert_eq!(scope(&child).state, "unknown");
    }
    #[test]
    fn only_simple_top_level_names_are_accepted() {
        let value =
            |text: &str, key: &str| super::value(&toml_edit::Document::parse(text).ok()?, key);
        assert_eq!(
            value(r#"project = "a\"b""#, "project").as_deref(),
            Some("a\"b")
        );
        assert_eq!(value("project = 'a'\nproject = 'b'", "project"), None);
        let text = "project_id = \"x\"\n project = \"loja\"\n[outra]\nworkspace = \"errado\"\n";
        assert_eq!(value(text, "project").as_deref(), Some("loja"));
        assert_eq!(value(text, "workspace"), None);
        assert_eq!(value("project = loja", "project"), None);
        assert_eq!(value("project = \"\"", "project"), None);
        assert_eq!(value("project = \"a\u{202e}b\"", "project"), None);
        assert_eq!(
            value(&format!("project = \"{}\"", "x".repeat(121)), "project"),
            None
        );
    }
}
