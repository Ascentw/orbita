//! Procura o que copiar. Só lista pastas conhecidas, sem abrir nenhum arquivo.
use super::{say, scope, Failed, Places, Report, Tell, LINKED};
use crate::{claude::dirs, vault::explain};
use std::{
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};

pub struct Item {
    pub rel: String,
    pub path: PathBuf,
    pub source: &'static str,
    pub size: u64,
    pub modified: u64,
}
#[derive(Default)]
pub struct Found {
    pub items: Vec<Item>,
    pub report: Report,
}
impl Found {
    fn fail(&mut self, path: &str, why: impl Into<String>) {
        self.report.failed.push(Failed {
            path: path.into(),
            why: why.into(),
        });
    }
    fn walk(&mut self, dir: &Path, rel: &str, tell: Tell) -> Result<(), String> {
        say(tell, "list", self.items.len() as u64, u64::MAX)?;
        let rows = match fs::read_dir(dir) {
            Ok(rows) => rows,
            Err(e) => {
                self.fail(rel, explain(&e));
                return Ok(());
            }
        };
        for row in rows {
            let seen = row.and_then(|row| Ok((row.metadata()?, row)));
            let (meta, row) = match seen {
                Ok(v) => v,
                Err(e) => {
                    self.fail(rel, explain(&e));
                    continue;
                }
            };
            let Ok(name) = row.file_name().into_string() else {
                self.report.outside += 1;
                continue;
            };
            let path = format!(r"{rel}\{name}");
            if meta.file_attributes() & LINKED != 0 {
                self.report.links += 1;
                continue;
            }
            match scope::shape(&path, meta.is_dir()) {
                Some(_) if meta.is_dir() => self.walk(&row.path(), &path, tell)?,
                Some(source) => self.items.push(Item {
                    rel: path,
                    path: row.path(),
                    source,
                    size: meta.len(),
                    modified: meta.last_write_time(),
                }),
                None => self.report.outside += 1,
            }
        }
        Ok(())
    }
}
pub fn find(places: &Places, tell: Tell) -> Result<Found, String> {
    if !dirs(&places.profile) {
        return Err("A pasta do usuário não abriu pelo caminho direto.".into());
    }
    let own = places
        .own
        .strip_prefix(&places.profile)
        .ok()
        .and_then(Path::to_str);
    let own = own.ok_or("A pasta do Órbita não fica no perfil.")?;
    let mut found = Found::default();
    for (source, bases) in [
        ("claude", &[r".claude\projects"][..]),
        ("codex", &[r".codex\sessions", r".codex\archived_sessions"]),
        (
            "agy",
            &[
                r".gemini\antigravity-cli\brain",
                r".gemini\antigravity-cli\conversations",
            ],
        ),
        ("orbita", &[own]),
    ] {
        let mut any = false;
        for base in bases.iter().filter(|_| !places.skip.contains(&source)) {
            let dir = places.profile.join(base);
            if dirs(&dir) {
                any = true;
                found.walk(&dir, base, tell)?;
            } else if fs::symlink_metadata(&dir).is_ok() {
                any = true;
                found.report.links += 1;
                found.fail(base, "Esta pasta é um atalho e não foi copiada.");
            }
        }
        if !any {
            found.report.absent.push(source.into());
        }
    }
    Ok(found)
}
