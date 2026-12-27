//! The sidebar is an overlay. Never change the source chat, cwd or resume ID.
use super::*;
use std::collections::HashSet;

const INVALID: &str = "Escolha outra posição. A árvore aceita até 12 níveis abaixo da raiz.";
const MISSING: &str = "Este atalho não está mais na lista.";
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Node {
    pub id: String,
    pub parent: String,
    pub alias: String,
    pub pin: bool,
    #[serde(default)]
    pub archived_here: bool,
    pub collapsed: bool,
    #[serde(default)]
    pub sort: Option<bool>,
    manual: bool,
}
impl Node {
    fn folder(&self) -> bool {
        self.id.starts_with("g-")
    }
}
pub(crate) fn name(s: &str) -> Result<String, String> {
    let s = s.trim();
    if s.is_empty() || s.chars().count() > 65 || s.chars().any(char::is_control) {
        return Err("Escolha um nome de até 65 caracteres.".into());
    }
    Ok(s.to_owned())
}
fn valid_chain<'a>(mut id: &'a str, links: &HashMap<&str, &'a str>) -> bool {
    for _ in 0..=12 {
        let Some(&parent) = links.get(id) else {
            return false;
        };
        if parent.is_empty() {
            return true;
        }
        id = parent;
    }
    false
}
impl Store {
    // Reconcile removed shortcuts, later imports of their parents and invalid
    // source relationships. A manual placement always wins over imported data.
    pub fn sync_library(&mut self) -> Result<(), String> {
        let source: HashMap<_, _> = self
            .chats
            .iter()
            .map(|c| (c.uuid.as_str(), c.parent.as_deref().unwrap_or("")))
            .collect();
        let mut ids = HashSet::new();
        let mut old = HashMap::new();
        for n in &self.library {
            if n.id.is_empty()
                || !ids.insert(n.id.clone())
                || (n.folder() && n.id[2..].parse::<u32>().is_err())
            {
                return Err(MISSING.into());
            }
            if n.folder() || !n.alias.is_empty() {
                name(&n.alias)?;
            }
            old.insert(n.id.clone(), n.parent.clone());
        }
        self.library
            .retain(|n| n.folder() || source.contains_key(n.id.as_str()));
        ids.retain(|s| s.starts_with("g-") || source.contains_key(s.as_str()));
        for c in &self.chats {
            if ids.insert(c.uuid.clone()) {
                self.library.push(Node {
                    id: c.uuid.clone(),
                    ..Default::default()
                })
            }
        }
        for n in &mut self.library {
            if !n.folder() && !n.manual {
                n.parent = source[n.id.as_str()].to_owned();
            }
            for _ in 0..=12 {
                if ids.contains(&n.parent) || n.parent.is_empty() {
                    break;
                }
                n.parent = old.get(&n.parent).cloned().unwrap_or_default();
                if !n.parent.is_empty() {
                    n.manual = true
                }
            }
        }
        // Detach malformed source chains instead of hiding entire subtrees.
        let links: HashMap<_, _> = self
            .library
            .iter()
            .map(|n| (n.id.as_str(), n.parent.as_str()))
            .collect();
        let mut detach = HashSet::new();
        for n in &self.library {
            if !valid_chain(&n.id, &links) {
                let mut step = n;
                for _ in 0..=12 {
                    if !step.manual {
                        detach.insert(step.id.clone());
                        break;
                    }
                    let Some(up) = self.library.iter().find(|p| p.id == step.parent) else {
                        break;
                    };
                    step = up;
                }
            }
        }
        for n in &mut self.library {
            if detach.contains(&n.id) {
                n.parent.clear()
            }
        }
        self.validate_library()
    }
    fn validate_library(&self) -> Result<(), String> {
        let links: HashMap<_, _> = self
            .library
            .iter()
            .map(|n| (n.id.as_str(), n.parent.as_str()))
            .collect();
        if self.library.iter().any(|n| !valid_chain(&n.id, &links)) {
            return Err(INVALID.into());
        }
        Ok(())
    }
    fn position(&self, key: &str) -> Result<usize, String> {
        self.library
            .iter()
            .position(|n| n.id == key)
            .ok_or_else(|| MISSING.into())
    }
    fn reveal_chat(&mut self, mut parent: String) -> Result<(), String> {
        for _ in 0..=12 {
            if parent.is_empty() {
                return Ok(());
            }
            let i = self.position(&parent)?;
            self.library[i].collapsed = false;
            parent = self.library[i].parent.clone()
        }
        Err(INVALID.into())
    }
    // Called on a disposable Store copy. Publish only after validation and DPAPI save.
    pub fn arrange(&mut self, key: &str, cmd: &Value) -> Result<(), String> {
        let action = cmd["action"].as_str().unwrap_or("");
        let value = cmd["value"].as_str().unwrap_or("");
        match action {
            "archive" | "unarchive" => {
                let items = cmd["value"]
                    .as_array()
                    .filter(|v| !v.is_empty() && v.len() <= 4096)
                    .ok_or(MISSING)?;
                let selected: HashSet<_> = items.iter().filter_map(Value::as_str).collect();
                if selected.len() != items.len()
                    || self
                        .library
                        .iter()
                        .filter(|n| !n.folder() && selected.contains(n.id.as_str()))
                        .count()
                        != items.len()
                {
                    return Err(MISSING.into());
                }
                for n in &mut self.library {
                    if selected.contains(n.id.as_str()) {
                        n.archived_here = action == "archive";
                    }
                }
            }
            "sort" => {
                let enabled = match value {
                    "az" => true,
                    "manual" => false,
                    _ => return Err(INVALID.into()),
                };
                if key.is_empty() {
                    self.sort_chats = enabled;
                    for n in &mut self.library {
                        n.sort = None
                    }
                } else {
                    let i = self.position(key)?;
                    // Change display order only. Preserve the exact vector used by manual mode.
                    let links: HashMap<_, _> = self
                        .library
                        .iter()
                        .map(|n| (n.id.as_str(), n.parent.as_str()))
                        .collect();
                    let descendants: Vec<_> = self
                        .library
                        .iter()
                        .enumerate()
                        .filter_map(|(j, n)| {
                            let mut p = n.parent.as_str();
                            for _ in 0..=12 {
                                if p == key {
                                    return Some(j);
                                }
                                p = links.get(p)?;
                            }
                            None
                        })
                        .collect();
                    for j in descendants {
                        self.library[j].sort = None
                    }
                    self.library[i].sort = Some(enabled);
                }
            }
            "collect" => {
                let items = cmd["value"]
                    .as_array()
                    .filter(|v| !v.is_empty() && v.len() <= 4096)
                    .ok_or(MISSING)?;
                let selected: HashSet<&str> = items.iter().filter_map(|i| i.as_str()).collect();
                let parents: HashMap<_, _> = self
                    .library
                    .iter()
                    .map(|n| (n.id.as_str(), n.parent.as_str()))
                    .collect();
                if selected.len() != items.len()
                    || !parents.contains_key(key)
                    || selected
                        .iter()
                        .any(|&s| s.starts_with("g-") || !parents.contains_key(s))
                {
                    return Err(MISSING.into());
                }
                let has_selected_parent = |id: &str| {
                    let mut cursor = parents.get(id);
                    for _ in 0..=12 {
                        let Some(&parent) = cursor else { break };
                        if selected.contains(parent) {
                            return true;
                        }
                        cursor = parents.get(parent);
                    }
                    false
                };
                if selected.contains(key) || has_selected_parent(key) {
                    return Err(INVALID.into());
                }
                // If a parent and its child are both selected, keep the branch together.
                let roots: HashSet<_> = selected
                    .iter()
                    .copied()
                    .filter(|s| !has_selected_parent(s))
                    .collect();
                self.reveal_chat(key.to_owned())?;
                for n in &mut self.library {
                    if roots.contains(n.id.as_str()) {
                        n.parent = key.to_owned();
                        n.manual = true
                    }
                }
            }
            "create" => {
                let ids: HashSet<_> = self
                    .library
                    .iter()
                    .filter(|n| n.folder())
                    .map(|n| n.id.as_str())
                    .collect();
                let id = (1..=256)
                    .map(|i| format!("g-{i}"))
                    .find(|id| !ids.contains(id.as_str()))
                    .ok_or("Limite de grupos atingido.")?;
                self.reveal_chat(key.to_owned())?;
                self.library.insert(
                    0,
                    Node {
                        id,
                        parent: key.to_owned(),
                        alias: name(value)?,
                        manual: true,
                        ..Default::default()
                    },
                );
            }
            "collapse" | "expand" => {
                for n in &mut self.library {
                    n.collapsed = action == "collapse"
                }
            }
            _ => {
                let i = self.position(key)?;
                match action {
                    "rename" => self.library[i].alias = name(value)?,
                    "original" if !self.library[i].folder() => self.library[i].alias.clear(),
                    "pin" => self.library[i].pin = !self.library[i].pin,
                    "fold" => self.library[i].collapsed = !self.library[i].collapsed,
                    "reveal" => self.reveal_chat(self.library[i].parent.clone())?,
                    "ungroup" if self.library[i].folder() => {
                        let removed = self.library.remove(i);
                        for n in &mut self.library {
                            if n.parent == removed.id {
                                n.parent = removed.parent.clone();
                                n.manual = true;
                            }
                        }
                    }
                    "move" | "before" | "after" => {
                        let dest = cmd["value"].as_str().ok_or(INVALID)?;
                        if dest == key {
                            return Err(INVALID.into());
                        }
                        let mut n = self.library.remove(i);
                        let index = if action == "move" {
                            n.parent = dest.to_owned();
                            self.library.len()
                        } else {
                            let j = self.position(dest)?;
                            let sibling = &self.library[j];
                            n.parent = sibling.parent.clone();
                            if n.pin != sibling.pin {
                                return Err(
                                    "Para reordenar, arraste entre itens com a mesma fixação."
                                        .into(),
                                );
                            }
                            j + usize::from(action == "after")
                        };
                        n.manual = true;
                        self.reveal_chat(n.parent.clone())?;
                        self.library.insert(index, n);
                    }
                    _ => return Err("Opção de organização inválida.".into()),
                }
            }
        }
        self.validate_library()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn library() -> Store {
        let mut s = Store::default();
        for (id, p) in [("a", ""), ("b", "a"), ("c", "a")] {
            s.chats.push(claude::Chat {
                uuid: id.into(),
                parent: (!p.is_empty()).then(|| p.to_owned()),
                title: id.into(),
                at: 0,
                archived: false,
                project: 1,
            });
        }
        s.sync_library().unwrap();
        s
    }
    fn act(s: &mut Store, id: &str, a: &str, v: &str) {
        s.arrange(id, &json!({"action":a,"value":v})).unwrap()
    }
    #[test]
    fn archive_is_reversible_and_independent_of_refresh_and_other_chats() {
        let mut s = library();
        act(&mut s, "b", "rename", "Local");
        act(&mut s, "b", "pin", "");
        act(&mut s, "", "create", "Equipe");
        for ids in [
            json!(["b", "x"]),
            json!(["b", "b"]),
            json!(["g-1"]),
            json!([]),
        ] {
            assert!(s
                .arrange("", &json!({"action":"archive","value":ids}))
                .is_err());
        }
        s.arrange("", &json!({"action":"archive","value":["b","c"]}))
            .unwrap();
        s.sync_library().unwrap();
        assert!(s.chats.iter().all(|c| !c.archived));
        assert!(!s.library[s.position("a").unwrap()].archived_here);
        s.arrange("", &json!({"action":"unarchive","value":["c"]}))
            .unwrap();
        assert!(!s.library[s.position("c").unwrap()].archived_here);
        let b = &s.library[s.position("b").unwrap()];
        assert!(b.archived_here && b.pin && b.parent == "a" && b.alias == "Local");
    }
    #[test]
    fn reimport_preserves_manual_tree_and_source_metadata() {
        let mut s = library();
        act(&mut s, "", "create", "Equipe");
        act(&mut s, "a", "move", "g-1");
        act(&mut s, "c", "before", "b");
        act(&mut s, "c", "pin", "");
        act(&mut s, "a", "rename", "Principal");
        act(&mut s, "a", "fold", "");
        s.chats[0].title = "Novo título".into();
        s.sync_library().unwrap();
        assert_eq!(
            s.library
                .iter()
                .filter(|n| n.parent == "a")
                .map(|n| n.id.as_str())
                .collect::<Vec<_>>(),
            ["c", "b"]
        );
        let node = &s.library[s.position("a").unwrap()];
        assert!(s.library[s.position("c").unwrap()].pin && node.collapsed);
        assert_eq!(node.alias, "Principal");
        assert_eq!(node.parent, "g-1");
        assert_eq!(s.chats[0].title, "Novo título");
        assert!(s.chats[0].parent.is_none());
        act(&mut s, "g-1", "ungroup", "");
        assert_eq!(s.library[s.position("a").unwrap()].parent, "");
        act(&mut s, "a", "original", "");
        assert_eq!(s.library[s.position("a").unwrap()].alias, "");
    }
    #[test]
    fn invalid_moves_are_rejected_and_import_cycles_visible() {
        let mut s = library();
        for (id, op, v) in [
            ("a", "move", "b"),
            ("a", "after", "c"),
            ("c", "move", "unknown"),
            ("b", "rename", "  "),
            ("a", "ungroup", ""),
            ("a", "before", "a"),
        ] {
            assert!(s
                .clone()
                .arrange(id, &json!({"action":op,"value":v}))
                .is_err());
        }
        s.chats[0].parent = Some("b".into());
        s.sync_library().unwrap();
        assert!(s.library.iter().all(|n| n.parent.is_empty()));
        for i in 1..=13 {
            let parent = if i == 1 {
                String::new()
            } else {
                format!("g-{}", i - 1)
            };
            act(&mut s, &parent, "create", "Novo");
        }
        assert!(s
            .arrange("g-13", &json!({"action":"create","value":"Muito fundo"}))
            .is_err());
    }
    #[test]
    fn subtree_order_keeps_manual_positions_and_unrelated_branches() {
        let mut s = library();
        act(&mut s, "", "create", "Outro");
        act(&mut s, "c", "before", "b");
        let before: Vec<_> = s.library.iter().map(|n| n.id.clone()).collect();
        act(&mut s, "b", "sort", "manual");
        act(&mut s, "g-1", "sort", "az");
        act(&mut s, "a", "sort", "az");
        assert_eq!(s.library[s.position("b").unwrap()].sort, None);
        assert_eq!(s.library[s.position("a").unwrap()].sort, Some(true));
        act(&mut s, "a", "sort", "manual");
        assert_eq!(s.library[s.position("g-1").unwrap()].sort, Some(true));
        act(&mut s, "", "sort", "az");
        assert!(s.sort_chats && s.library.iter().all(|n| n.sort.is_none()));
        assert_eq!(
            before,
            s.library.iter().map(|n| n.id.clone()).collect::<Vec<_>>()
        );
    }
    #[test]
    fn collect_preserves_branches_and_rejects_bad_batches() {
        let mut s = library();
        act(&mut s, "", "create", "Coleção");
        for bad in [
            json!([]),
            json!(["a", "a"]),
            json!(["c", "g-1"]),
            json!(["missing", "a"]),
        ] {
            assert!(s
                .arrange("g-1", &json!({"action":"collect","value":bad}))
                .is_err())
        }
        let command = json!({"action":"collect","value":["a","b"]});
        assert!(s.arrange("c", &command).is_err());
        s.arrange("g-1", &command).unwrap();
        s.sync_library().unwrap();
        assert_eq!(s.library[s.position("a").unwrap()].parent, "g-1");
        assert_eq!(s.library[s.position("b").unwrap()].parent, "a");
        assert_eq!(s.library[s.position("c").unwrap()].parent, "a");
    }
    #[test]
    fn missing_ancestor_and_removed_shortcuts_keep_children() {
        let mut s = library();
        let a = s.chats.remove(0);
        s.sync_library().unwrap();
        assert_eq!(s.library[0].parent, "");
        act(&mut s, "b", "move", "");
        s.chats.push(a);
        s.sync_library().unwrap();
        assert_eq!(s.library[s.position("b").unwrap()].parent, "");
        assert_eq!(s.library[s.position("c").unwrap()].parent, "a");
        act(&mut s, "", "create", "Coleção");
        act(&mut s, "a", "move", "g-1");
        s.chats.pop();
        s.sync_library().unwrap();
        s.sync_library().unwrap();
        assert_eq!(s.library[s.position("c").unwrap()].parent, "g-1");
    }
}
