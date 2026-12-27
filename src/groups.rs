//! Virtual folders are independent of paths on disk. The WebView can submit
//! scan indices, but never a path to import or an executable to launch.
use crate::{
    err,
    store::{key, validate, Project, Store},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
};

const MAX_DEPTH: usize = 6;
const TOO_DEEP: &str = "É possível criar até seis níveis de grupos.";
const BAD_GROUP: &str = "Grupo não encontrado.";
const STALE: &str = "A seleção mudou. Abra a importação novamente.";
const BAD_TREE: &str = "Há grupos inválidos no cadastro.";

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Group {
    pub id: u64,
    pub parent: u64,
    pub name: String,
    pub collapsed: bool,
}

#[derive(Debug, Serialize)]
pub struct ScanItem {
    pub index: usize,
    pub name: String,
    pub existing: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub id: u64,
    pub name: String,
    pub path: PathBuf,
    pub root_existing: u64,
    pub items: Vec<ScanItem>,
    pub ignored: usize,
}

fn checked_name(name: &str) -> Result<String, String> {
    if name.trim().is_empty() || name.len() > 240 || name.chars().any(char::is_control) {
        return Err("Escolha um nome de grupo válido e mais curto.".into());
    }
    Ok(name.trim().to_owned())
}

fn eligible(name: &str, meta: &fs::Metadata) -> bool {
    meta.is_dir()
        && meta.file_attributes()
            & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_REPARSE_POINT)
            == 0
        && !name.starts_with('.')
        && !name.contains('~')
        && !matches!(
            name.to_lowercase().as_str(),
            "appdata"
                | "node_modules"
                | "bower_components"
                | "vendor"
                | "__pycache__"
                | "dist"
                | "target"
                | "build"
                | "obj"
                | "bin"
                | "out"
                | "venv"
                | "env"
                | "cache"
                | "tmp"
                | "temp"
                | "logs"
                | "coverage"
                | "$recycle.bin"
                | "system volume information"
                | "credentials"
                | "credenciais"
                | "secrets"
                | "passwords"
                | "senhas"
                | "ssh"
                | "tokens"
                | "private keys"
        )
}

pub(crate) fn scan_root(path: &Path) -> Result<String, String> {
    validate(path)?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or(STALE)?;
    if !eligible(name, &fs::symlink_metadata(path).map_err(err)?) {
        return Err("Escolha uma pasta de projetos visível, fora dos diretórios técnicos.".into());
    }
    Ok(name.to_owned())
}

impl Store {
    /// Return this group and its parents, ending before the virtual root.
    pub(crate) fn ancestry(&self, mut id: u64) -> Result<Vec<u64>, String> {
        let mut chain = Vec::new();
        while id != 0 {
            if chain.contains(&id) || chain.len() == MAX_DEPTH {
                return Err(BAD_TREE.into());
            }
            chain.push(id);
            id = self
                .groups
                .iter()
                .find(|g| g.id == id)
                .ok_or(BAD_GROUP)?
                .parent;
        }
        Ok(chain)
    }
    pub(crate) fn check_groups(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        for g in &self.groups {
            if g.id == 0 || !ids.insert(g.id) {
                return Err(BAD_TREE.into());
            }
            self.ancestry(g.id)?;
        }
        if self
            .projects
            .iter()
            .any(|p| p.group != 0 && !ids.contains(&p.group))
        {
            return Err(BAD_TREE.into());
        }
        Ok(())
    }
    pub(crate) fn reveal(&mut self, id: u64) -> Result<(), String> {
        let chain = self.ancestry(id)?;
        for g in &mut self.groups {
            if chain.contains(&g.id) {
                g.collapsed = false
            }
        }
        Ok(())
    }
    fn can_nest(&self, parent: u64) -> Result<(), String> {
        if self.ancestry(parent)?.len() >= MAX_DEPTH {
            return Err(TOO_DEEP.into());
        }
        Ok(())
    }
    pub fn group_add(&mut self, parent: u64, name: &str) -> Result<u64, String> {
        self.can_nest(parent)?;
        let name = checked_name(name)?;
        let id = self
            .groups
            .iter()
            .map(|g| g.id)
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or(BAD_TREE)?;
        self.reveal(parent)?;
        self.groups.push(Group {
            id,
            parent,
            name,
            collapsed: false,
        });
        Ok(id)
    }
    fn group_mut(&mut self, id: u64) -> Result<&mut Group, String> {
        self.groups
            .iter_mut()
            .find(|g| g.id == id)
            .ok_or(BAD_GROUP.into())
    }
    pub fn group_rename(&mut self, id: u64, name: &str) -> Result<(), String> {
        self.group_mut(id)?.name = checked_name(name)?;
        Ok(())
    }
    pub fn group_toggle(&mut self, id: u64) -> Result<(), String> {
        let g = self.group_mut(id)?;
        g.collapsed = !g.collapsed;
        Ok(())
    }
    pub fn project_toggle(&mut self, id: u64) -> Result<(), String> {
        let p = self
            .projects
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or("Projeto não encontrado.")?;
        p.collapsed = !p.collapsed;
        Ok(())
    }
    pub fn group_remove(&mut self, id: u64) -> Result<(), String> {
        let parent = self.group_mut(id)?.parent;
        self.groups.retain(|g| g.id != id);
        for child in self.groups.iter_mut().filter(|g| g.parent == id) {
            child.parent = parent
        }
        for p in self.projects.iter_mut().filter(|p| p.group == id) {
            p.group = parent
        }
        Ok(())
    }
    pub fn move_group(&mut self, id: u64, parent: u64) -> Result<(), String> {
        let destination = self.ancestry(parent)?;
        if destination.contains(&id) {
            return Err("O destino precisa estar fora do grupo que você quer mover.".into());
        }
        // A parent that fits on its own can still have descendants too deep.
        for g in &self.groups {
            if let Some(distance) = self
                .ancestry(g.id)?
                .iter()
                .position(|&ancestor| ancestor == id)
            {
                if destination.len() + 1 + distance > MAX_DEPTH {
                    return Err(TOO_DEEP.into());
                }
            }
        }
        self.group_mut(id)?.parent = parent;
        self.reveal(parent)
    }
    pub fn move_project(&mut self, id: u64, parent: u64) -> Result<(), String> {
        self.get(id)?;
        self.reveal(parent)?;
        self.projects
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or("Projeto não encontrado.")?
            .group = parent;
        Ok(())
    }
    pub fn scan(&self, id: u64, path: PathBuf) -> Result<Scan, String> {
        self.can_nest(id)?;
        let name = scan_root(&path)?;
        let registered: HashMap<_, _> =
            self.projects.iter().map(|p| (key(&p.path), p.id)).collect();
        let existing = |p: &Path| registered.get(&key(p)).copied().unwrap_or(0);
        let mut items = vec![];
        let mut ignored = 0;
        for entry in fs::read_dir(&path).map_err(err)? {
            let entry = entry.map_err(err)?;
            let Ok(meta) = entry.metadata() else {
                ignored += 1;
                continue;
            };
            if !meta.is_dir() {
                continue;
            }
            let Ok(name) = entry.file_name().into_string() else {
                ignored += 1;
                continue;
            };
            // The parent is already validated and this metadata comes from
            // the directory listing. Validate selected paths again on commit.
            if !eligible(&name, &meta) || name.ends_with(['.', ' ']) {
                ignored += 1;
                continue;
            }
            items.push(ScanItem {
                index: 0,
                name,
                existing: existing(&entry.path()),
            });
        }
        items.sort_by_cached_key(|entry| entry.name.to_lowercase());
        for (index, item) in items.iter_mut().enumerate() {
            item.index = index
        }
        Ok(Scan {
            id,
            name,
            root_existing: existing(&path),
            path,
            items,
            ignored,
        })
    }
    pub fn import(
        &mut self,
        scan: &Scan,
        parent: u64,
        name: &str,
        indices: &[usize],
        root: bool,
    ) -> Result<u64, String> {
        if scan.id != parent || indices.len() > scan.items.len() {
            return Err(STALE.into());
        }
        if !root && indices.is_empty() {
            return Err("Escolha pelo menos uma pasta para importar.".into());
        }
        scan_root(&scan.path)?;
        let mut selected = Vec::new();
        let mut seen = HashSet::new();
        if root {
            selected.push((scan.path.clone(), true))
        }
        for &index in indices {
            let item = scan.items.get(index).ok_or(STALE)?;
            if !seen.insert(index) {
                return Err(STALE.into());
            }
            let path = scan.path.join(&item.name);
            if path.parent() != Some(scan.path.as_path())
                || !eligible(&item.name, &fs::symlink_metadata(&path).map_err(|_| STALE)?)
            {
                return Err(STALE.into());
            }
            validate(&path)?;
            selected.push((path, false));
        }
        // Stage the entire change. A path index avoids quadratic string
        // comparisons, and reusing an existing project preserves its sessions.
        let mut staged = self.clone();
        let name = checked_name(name)?;
        let group = if let Some(id) = staged
            .groups
            .iter()
            .find(|g| g.parent == parent && g.name == name)
            .map(|g| g.id)
        {
            staged.reveal(id)?;
            id
        } else {
            staged.group_add(parent, &name)?
        };
        let mut registered: HashMap<_, _> = staged
            .projects
            .iter()
            .enumerate()
            .map(|(i, p)| (key(&p.path), i))
            .collect();
        let mut max_id = staged.projects.iter().map(|p| p.id).max().unwrap_or(0);
        let mut first_child = None;
        for (path, master) in selected {
            let path_key = key(&path);
            staged.last = if let Some(&index) = registered.get(&path_key) {
                let p = &mut staged.projects[index];
                p.group = group;
                if master && p.name == scan.name {
                    p.name = "Master".into()
                }
                p.id
            } else {
                max_id = max_id
                    .checked_add(1)
                    .ok_or("Limite de projetos atingido.")?;
                let mut p = Project::new(max_id, path, group);
                if master {
                    p.name = "Master".into()
                }
                registered.insert(path_key, staged.projects.len());
                staged.projects.push(p);
                max_id
            };
            if !master {
                first_child.get_or_insert(staged.last);
            }
        }
        if let Some(id) = first_child {
            staged.last = id
        }
        *self = staged;
        Ok(group)
    }
}
