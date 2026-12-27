//! Link Claude Desktop's Code sessions to the CLI. Desktop session files can
//! contain private material. Deserialize only the fields below, never forward
//! the document, and check the CLI transcript's existence without opening it.
use crate::{
    groups::scan_root,
    privacy,
    store::{key, Store},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
    FILE_ATTRIBUTE_REPARSE_POINT,
};

const MAX: usize = 4096;
const BAD: &str = "Vínculo de conversa inválido. Importe a conversa novamente.";
const MISSING: &str = "Histórico local indisponível nesta pasta. Confira a sessão no Claude Code.";
const SOURCES: [&str; 3] = [
    r"AppData\Local\Claude-Data\claude_pzs8sxrjxfjjc\claude-code-sessions",
    r"AppData\Roaming\Claude\claude-code-sessions",
    r"AppData\Local\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude\claude-code-sessions",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    session_id: String,
    cli_session_id: String,
    cwd: PathBuf,
    title: String,
    #[serde(default)]
    last_activity_at: u64,
    #[serde(default)]
    is_archived: bool,
    display_parent_session_id: Option<String>,
    spawned_from: Option<Spawn>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Spawn {
    session_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Chat {
    pub uuid: String,
    pub parent: Option<String>,
    pub title: String,
    pub at: u64,
    pub archived: bool,
    pub project: u64,
}
#[derive(Debug, Serialize)]
pub struct Item {
    pub path: PathBuf,
    #[serde(flatten)]
    pub chat: Chat,
}
#[derive(Debug, Serialize)]
pub struct Preview {
    pub root: PathBuf,
    pub items: Vec<Item>,
    pub unavailable: usize,
}

pub(crate) fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
pub(crate) fn local(path: &Path, folder: bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        m.file_attributes()
            & (FILE_ATTRIBUTE_REPARSE_POINT
                | FILE_ATTRIBUTE_OFFLINE
                | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
                | FILE_ATTRIBUTE_RECALL_ON_OPEN)
            == 0
            && if folder {
                m.is_dir()
            } else {
                m.is_file() && m.len() > 0
            }
    })
}
pub(crate) fn dirs(root: &Path) -> bool {
    root.ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .all(|p| local(p, true))
}
fn history(profile: &Path, cwd: &Path, id: &str) -> bool {
    transcript(profile, cwd, id).is_some()
}
pub(crate) fn transcript(profile: &Path, cwd: &Path, id: &str) -> Option<PathBuf> {
    if !uuid(id) {
        return None;
    }
    let encoded: String = cwd
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let dir = profile.join(r".claude\projects").join(encoded);
    let file = dir.join(format!("{id}.jsonl"));
    (dirs(&dir) && local(&file, false)).then_some(file)
}
fn clean(s: &str) -> String {
    s.chars()
        .filter(|c| {
            !c.is_control() && !matches!(*c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
        .take(180)
        .collect::<String>()
        .trim()
        .to_owned()
}
fn folders(p: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(p)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| uuid(&e.file_name().to_string_lossy()) && local(&e.path(), true))
        .map(|e| e.path())
}
pub fn profile() -> Result<PathBuf, String> {
    let profile = crate::home();
    if std::env::var_os("CLAUDE_CONFIG_DIR")
        .is_some_and(|d| key(Path::new(&d)) != key(&profile.join(".claude")))
    {
        return Err(
            "O histórico usa um perfil personalizado. Use /resume no terminal do Claude Code."
                .into(),
        );
    }
    Ok(profile)
}

fn visit_records(profile: &Path, mut visit: impl FnMut(Record)) -> Result<(), String> {
    let mut count = 0;
    for base in SOURCES.iter().map(|s| profile.join(s)).filter(|p| dirs(p)) {
        for dir in folders(&base).flat_map(|p| folders(&p)) {
            for f in fs::read_dir(dir).into_iter().flatten().flatten() {
                let path = f.path();
                let Some(name) = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.strip_suffix(".json"))
                else {
                    continue;
                };
                if !name.strip_prefix("local_").is_some_and(uuid) {
                    continue;
                }
                count += 1;
                if count > MAX {
                    return Err(
                        "Há muitos registros do Claude neste perfil. Use /resume na CLI.".into(),
                    );
                }
                let Ok(Some(data)) = privacy::read_local(&path) else {
                    continue;
                };
                let Ok(r) = serde_json::from_str::<Record>(&data) else {
                    continue;
                };
                if r.session_id == name && uuid(&r.cli_session_id) {
                    visit(r);
                }
            }
        }
    }
    Ok(())
}

// Only update metadata for the exact (CLI session, folder) pair already linked.
// Missing records never imply an archive or deletion. Do not read transcripts.
pub type Links = HashSet<(String, PathBuf)>;
pub type Changes = HashMap<(String, PathBuf), (bool, String, u64)>;
pub fn updates(profile: &Path, links: Links) -> Result<Changes, String> {
    let mut out = Changes::new();
    visit_records(profile, |r| {
        let id = (r.cli_session_id, key(&r.cwd));
        if links.contains(&id) {
            out.entry(id).or_insert_with(|| {
                (
                    r.is_archived,
                    clean(&r.title),
                    r.last_activity_at.min(8_640_000_000_000_000),
                )
            });
        }
    })?;
    Ok(out)
}
impl Store {
    pub fn linked_keys(&self) -> Links {
        self.chats
            .iter()
            .filter_map(|c| Some((c.uuid.clone(), key(&self.get(c.project).ok()?.path))))
            .collect()
    }
    pub fn refresh_chats(&mut self, changes: &Changes) -> Result<(usize, usize), String> {
        let paths: HashMap<_, _> = self.projects.iter().map(|p| (p.id, key(&p.path))).collect();
        let (mut found, mut changed) = (0, 0);
        for c in &mut self.chats {
            let pair = (c.uuid.clone(), paths.get(&c.project).ok_or(BAD)?.clone());
            if let Some((archived, title, at)) = changes.get(&pair) {
                found += 1;
                if c.archived != *archived {
                    changed += 1
                }
                c.archived = *archived;
                if !title.is_empty() {
                    c.title = title.clone()
                }
                if *at > 0 {
                    c.at = *at;
                }
            }
        }
        self.chats.sort_by_key(|c| std::cmp::Reverse(c.at));
        self.check_chats()?;
        Ok((found, changed))
    }
}
pub fn scan(profile: &Path, root: PathBuf) -> Result<Preview, String> {
    scan_root(&root)?;
    let scope = key(&root);
    let mut unavailable = 0;
    let mut matched = Vec::new();
    let mut ids = HashMap::new();
    let mut known = HashSet::new();
    visit_records(profile, |r| {
        if !key(&r.cwd).starts_with(&scope) {
            return;
        }
        let title = clean(&r.title);
        if title.is_empty()
            || scan_root(&r.cwd).is_err()
            || !history(profile, &r.cwd, &r.cli_session_id)
        {
            unavailable += 1;
            return;
        }
        if !known.insert(r.cli_session_id.clone()) {
            return;
        }
        ids.insert(r.session_id, r.cli_session_id.clone());
        let parent = r
            .display_parent_session_id
            .or_else(|| r.spawned_from.map(|s| s.session_id));
        matched.push(Item {
            path: r.cwd,
            chat: Chat {
                title,
                parent,
                uuid: r.cli_session_id,
                at: r.last_activity_at.min(8_640_000_000_000_000),
                archived: r.is_archived,
                project: 0,
            },
        });
    })?;
    for item in &mut matched {
        item.chat.parent = item
            .chat
            .parent
            .as_ref()
            .and_then(|id| ids.get(id))
            .cloned();
    }
    matched.sort_by_key(|i| std::cmp::Reverse(i.chat.at));
    Ok(Preview {
        root,
        items: matched,
        unavailable,
    })
}

impl Store {
    pub fn check_chats(&self) -> Result<(), String> {
        let mut keys = HashSet::new();
        if self.chats.len() > MAX
            || self.chats.iter().any(|c| {
                !uuid(&c.uuid)
                    || !keys.insert(&c.uuid)
                    || self.get(c.project).is_err()
                    || c.parent.as_deref().is_some_and(|s| !uuid(s))
                    || clean(&c.title) != c.title
                    || c.title.is_empty()
            })
        {
            return Err(BAD.into());
        }
        Ok(())
    }
    pub fn link(
        &mut self,
        profile: &Path,
        preview: &Preview,
        indices: &[usize],
    ) -> Result<(), String> {
        if indices.is_empty() || indices.len() > preview.items.len() {
            return Err("Marque ao menos uma conversa.".into());
        }
        scan_root(&preview.root)?;
        let last = self.last;
        let mut seen = HashSet::new();
        for n in indices {
            let i = preview.items.get(*n).ok_or(BAD)?;
            if !seen.insert(n) || !key(&i.path).starts_with(key(&preview.root)) {
                return Err(BAD.into());
            }
            scan_root(&i.path)?;
            if !history(profile, &i.path, &i.chat.uuid) {
                return Err(MISSING.into());
            }
            let existing = self
                .projects
                .iter()
                .find(|p| key(&p.path) == key(&i.path))
                .map(|p| p.id);
            let mut chat = i.chat.clone();
            chat.project = if let Some(id) = existing {
                id
            } else {
                self.add(i.path.clone())?;
                self.last
            };
            if let Some(old) = self.chats.iter_mut().find(|c| c.uuid == chat.uuid) {
                if chat.project != old.project {
                    return Err(BAD.into());
                }
                *old = chat;
            } else {
                self.chats.push(chat);
            }
        }
        self.chats.sort_by_key(|c| std::cmp::Reverse(c.at));
        if self.get(last).is_ok() {
            self.last = last
        } else if let Some(chat) = self.chats.first() {
            self.last = chat.project
        }
        self.check_chats()?;
        self.sync_library()
    }
    pub fn resume(
        &self,
        profile: &Path,
        project: u64,
        agent: &str,
        id: &str,
        fork: bool,
    ) -> Result<(String, String), String> {
        if agent != "claude" || !uuid(id) {
            return Err(BAD.into());
        }
        let c = self
            .chats
            .iter()
            .find(|c| c.project == project && c.uuid == id)
            .ok_or(BAD)?;
        let p = &self.get(project)?.path;
        scan_root(p)?;
        if !history(profile, p, id) {
            return Err(MISSING.into());
        }
        let suffix = if fork { " --fork-session" } else { "" };
        let title = self.chat_title(project, id).unwrap_or(&c.title);
        Ok((format!(" --resume {id}{suffix}"), title.to_owned()))
    }
    /// Nome dado no Órbita ou, sem ele, o que veio do Claude.
    pub fn chat_title(&self, project: u64, id: &str) -> Option<&str> {
        let mut chats = self.chats.iter();
        let chat = chats.find(|c| c.project == project && c.uuid == id)?;
        let mut nodes = self.library.iter();
        let alias = nodes.find(|n| n.id == id && !n.alias.is_empty());
        Some(alias.map_or(&chat.title, |n| &n.alias))
    }
}
