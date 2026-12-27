//! Impressão da pasta para saber se algo mudou depois de um teste. Serve com e sem Git.
//! Usa só nome, tamanho e data de cada arquivo. Não abre conteúdo e não executa nada.
use std::{fs, os::windows::fs::MetadataExt, path::Path, time::UNIX_EPOCH};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const LIMIT: usize = 20_000;
/// Pastas que ferramentas recriam sozinhas. Mudança ali não é mudança na entrega.
const SKIP: [&str; 9] = [
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".venv",
    "__pycache__",
    ".next",
    ".cache",
];

pub fn fingerprint(root: &Path) -> Option<String> {
    scan(root, LIMIT)
}
type Row = (String, u64, u128);

pub struct Comparison {
    pub value: String,
    pub files: Vec<String>,
}

/// Uma só leitura para a impressão e as pistas. A data do teste tem precisão de
/// milissegundos. Arquivos apagados ou com data preservada podem não aparecer.
pub fn compare(root: &Path, since: u64, previous: &str) -> Option<Comparison> {
    let mut rows = collect(root, LIMIT)?;
    let value = digest(&rows);
    let mut files = Vec::new();
    if value != previous {
        rows.retain(|(_, _, date)| *date / 1_000_000 > u128::from(since));
        rows.sort_unstable_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
        for (mut name, _, _) in rows.into_iter().take(5) {
            name.retain(|c| !c.is_control() && !matches!(c, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'));
            if name.chars().nth(180).is_some() {
                name = name.chars().take(179).chain(['…']).collect();
            }
            files.push(name);
        }
    }
    Some(Comparison { value, files })
}

fn scan(root: &Path, limit: usize) -> Option<String> {
    Some(digest(&collect(root, limit)?))
}
fn collect(root: &Path, limit: usize) -> Option<Vec<Row>> {
    let mut rows = vec![];
    let mut folders = vec![root.to_owned()];
    while let Some(folder) = folders.pop() {
        // Uma pasta que não abre deixaria a impressão incompleta sem avisar.
        if !crate::claude::dirs(&folder) {
            return None;
        }
        for entry in fs::read_dir(&folder).ok()? {
            let entry = entry.ok()?;
            let meta = entry.metadata().ok()?;
            let linked = meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
            let path = entry.path();
            let skipped = |name: &str| SKIP.iter().any(|s| name.eq_ignore_ascii_case(s));
            if !linked && meta.is_dir() {
                if !skipped(&entry.file_name().to_string_lossy()) {
                    folders.push(path);
                }
                continue;
            }
            let (size, date) = if linked {
                (0, 0)
            } else {
                let date = meta.modified().ok()?.duration_since(UNIX_EPOCH);
                (meta.len(), date.map_or(0, |d| d.as_nanos()))
            };
            let name = path.strip_prefix(root).ok()?.to_string_lossy().into_owned();
            rows.push((name, size, date));
            if rows.len() > limit {
                return None;
            }
        }
    }
    rows.sort_unstable();
    Some(rows)
}
fn digest(rows: &[Row]) -> String {
    // FNV-1a. Só compara versões da mesma pasta, não protege contra má-fé.
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for (name, size, date) in rows {
        for byte in format!("{name}\0{size}\0{date}\n").bytes() {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Scratch;
    use std::time::{Duration, SystemTime};

    fn sample() -> Scratch {
        let tmp = Scratch::new();
        fs::write(tmp.dir("Loja/web").join("filtro.js"), "um").unwrap();
        fs::write(tmp.0.join("Loja/leia.md"), "dois").unwrap();
        tmp
    }
    #[test]
    fn same_folder_gives_the_same_value_and_any_edit_changes_it() {
        let tmp = sample();
        let root = tmp.0.join("Loja");
        let first = fingerprint(&root).unwrap();
        assert_eq!(fingerprint(&root).unwrap(), first);
        let file = root.join("web/filtro.js");
        let date = fs::metadata(&file).unwrap().modified().unwrap();
        let set = |at: SystemTime| {
            fs::File::options()
                .write(true)
                .open(&file)
                .unwrap()
                .set_modified(at)
                .unwrap()
        };
        // Mesmo tamanho e outra data. Depois mesma data e outro tamanho.
        set(date + Duration::from_secs(9));
        assert_ne!(fingerprint(&root).unwrap(), first);
        fs::write(&file, "três").unwrap();
        set(date);
        assert_ne!(fingerprint(&root).unwrap(), first);
        fs::write(&file, "um").unwrap();
        set(date);
        assert_eq!(fingerprint(&root).unwrap(), first);
    }
    #[test]
    fn new_moved_and_removed_files_change_it() {
        let tmp = sample();
        let root = tmp.0.join("Loja");
        let first = fingerprint(&root).unwrap();
        fs::write(root.join("novo.txt"), "").unwrap();
        assert_ne!(fingerprint(&root).unwrap(), first);
        fs::remove_file(root.join("novo.txt")).unwrap();
        assert_eq!(fingerprint(&root).unwrap(), first);
        fs::rename(root.join("leia.md"), root.join("web/leia.md")).unwrap();
        assert_ne!(fingerprint(&root).unwrap(), first);
    }
    #[test]
    fn tool_folders_do_not_count_at_any_depth() {
        let tmp = sample();
        let root = tmp.0.join("Loja");
        let first = fingerprint(&root).unwrap();
        for name in [".git", "node_modules/x", "web/target", "web/__pycache__"] {
            fs::write(tmp.dir(&format!("Loja/{name}")).join("a.bin"), "x").unwrap();
        }
        assert_eq!(fingerprint(&root).unwrap(), first);
        // Um arquivo com nome parecido continua contando.
        fs::write(root.join("target.txt"), "x").unwrap();
        assert_ne!(fingerprint(&root).unwrap(), first);
    }
    #[test]
    fn too_big_or_missing_is_unknown_never_a_partial_value() {
        let tmp = sample();
        let root = tmp.0.join("Loja");
        assert!(scan(&root, 2).is_some());
        assert!(scan(&root, 1).is_none());
        assert!(fingerprint(&tmp.0.join("nada")).is_none());
        assert!(fingerprint(&root.join("leia.md")).is_none());
    }
    #[test]
    fn replaced_project_and_redirected_marker_are_unknown() {
        let tmp = sample();
        let project = tmp.0.join("Loja");
        let target = tmp.dir("redirect");
        fs::write(target.join(".ai-memory.toml"), "project = 'outside'").unwrap();
        let junction = |link: &Path| {
            assert!(std::process::Command::new("cmd")
                .args(["/d", "/c", "mklink", "/J"])
                .args([link, &target])
                .output()
                .unwrap()
                .status
                .success());
        };
        let marker = project.join(".ai-memory.toml");
        junction(&marker);
        let unknown = |path: &Path| {
            assert_eq!(
                serde_json::to_value(crate::memory::scope(path)).unwrap()["state"],
                "unknown"
            )
        };
        unknown(&project);
        fs::remove_dir(marker).unwrap();
        fs::rename(&project, tmp.0.join("original")).unwrap();
        junction(&project);
        unknown(&project);
        assert!(fingerprint(&project).is_none());
        fs::remove_dir(project).unwrap();
    }
    #[test]
    fn comparison_returns_only_newer_relative_names_for_different_versions() {
        let tmp = sample();
        let root = tmp.0.join("Loja");
        let original = fingerprint(&root).unwrap();
        let since = (SystemTime::now() + Duration::from_secs(60))
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let edit = |name: &str, after| {
            let path = root.join(name);
            fs::write(&path, "novo").unwrap();
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_millis(since + after))
                .unwrap();
        };
        edit("leia.md", 0);
        edit("web/filtro.js", 1);
        tmp.dir("Loja/node_modules");
        edit("node_modules/a.js", 90);
        let report = compare(&root, since, &original).unwrap();
        assert_eq!(report.files, [r"web\filtro.js"]);
        assert_eq!(report.value, fingerprint(&root).unwrap());
        assert!(compare(&root, 0, &report.value).unwrap().files.is_empty());
        for n in 2..=7 {
            edit(&format!("n{n}.txt"), n);
        }
        assert_eq!(
            compare(&root, since, &original).unwrap().files,
            ["n7.txt", "n6.txt", "n5.txt", "n4.txt", "n3.txt"]
        );
        let long = format!("\u{202e}{}🪐.txt", "x".repeat(178));
        edit(&long, 90);
        let file = &compare(&root, since, &original).unwrap().files[0];
        assert_eq!(file.chars().count(), 180);
        assert!(file.ends_with("🪐…"));
        assert!(!file.contains('\u{202e}'));
        assert!(compare(&root.join("absent"), since, &original).is_none());
    }

    #[test]
    fn links_are_not_followed() {
        let tmp = sample();
        let root = tmp.0.join("Loja");
        let link = root.join("volta");
        let made = std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/J"])
            .args([&link, &tmp.0])
            .output()
            .unwrap();
        assert!(made.status.success());
        let first = fingerprint(&root).unwrap();
        fs::write(tmp.0.join("fora.txt"), "x").unwrap();
        assert_eq!(fingerprint(&root).unwrap(), first);
        fs::remove_dir(&link).unwrap();
        assert_ne!(fingerprint(&root).unwrap(), first);
    }
}
