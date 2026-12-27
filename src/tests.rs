use super::*;
use std::{
    fs,
    process::Command,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

// Create a new directory under the build tree. The project picker deliberately
// rejects %TEMP% when it lives in AppData.
pub(crate) struct Scratch(pub(crate) PathBuf);
impl Scratch {
    pub(crate) fn new() -> Self {
        let root = env::var_os("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target"));
        let root = if root.is_absolute() {
            root
        } else {
            env::current_dir().unwrap().join(root)
        };
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = root.join(format!(
            "orbita-fixture-{}-{stamp}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    pub(crate) fn dir(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        // Never follow a replaced fixture root.
        if let Ok(meta) = fs::symlink_metadata(&self.0) {
            use std::os::windows::fs::MetadataExt;
            if meta.is_dir() && meta.file_attributes() & 0x400 == 0 {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
    }
}

#[test]
fn catalog_reuses_project_and_remembers_selection() {
    let temp = Scratch::new();
    let mut store = Store::load(&temp.0.join("new.dat")).unwrap();
    assert_eq!(store.font, 15);
    let path = temp.dir("Pasta com acentuação");
    store.add(path.clone()).unwrap();
    let first = store.last;
    store.add(temp.dir("Outro")).unwrap();
    assert_ne!(first, store.last);
    store.add(path).unwrap();
    assert_eq!(store.last, first);
    assert_eq!(store.projects.len(), 2);
    assert_eq!(store.get(first).unwrap().name, "Pasta com acentuação");
    assert!(store.get(0).is_err());
}

#[test]
fn catalog_dpapi_round_trip_replace_and_reject_corruption() {
    let temp = Scratch::new();
    let file = temp.0.join("catalog.dat");
    let mut store = Store::load(&file).unwrap();
    let label = "FICTICIO-SIGILOSO";
    store.add(temp.dir(label)).unwrap();
    store.save(&file).unwrap();
    store.projects[0].pin = true;
    store.font = 19;
    store.save(&file).unwrap();
    assert!(!file.with_extension("novo").exists());
    let mut data = fs::read(&file).unwrap();
    assert!(!data
        .windows(label.len())
        .any(|part| part == label.as_bytes()));
    let loaded = Store::load(&file).unwrap();
    assert_eq!(loaded.font, 19);
    assert_eq!(loaded.get(loaded.last).unwrap().name, label);
    assert!(loaded.get(loaded.last).unwrap().pin);
    let i = data.len() / 2;
    data[i] ^= 1;
    fs::write(&file, &data).unwrap();
    assert!(Store::load(&file).is_err());
    assert_eq!(fs::read(&file).unwrap(), data);
}

#[test]
fn catalog_interruptions_keep_the_last_committed_primary() {
    if let Some(path) = env::var_os("ORBITA_TEST_STOP_BEFORE_RENAME") {
        let dir = env::current_dir().unwrap();
        assert!(dir
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("orbita-fixture-"));
        let file = dir.join(crate::store::CATALOG_FILE);
        let path = PathBuf::from(path);
        assert!(path == file || path == file.with_extension("bak"));
        let mut s = Store::load_catalog(&dir).unwrap();
        s.width += 1;
        s.save(&file).unwrap();
        panic!("child should stop during the write");
    }
    let temp = Scratch::new();
    let file = temp.0.join(crate::store::CATALOG_FILE);
    let mut s = Store::load_catalog(&temp.0).unwrap();
    let canary = "NUNCA-EM-CLARO";
    s.add(temp.dir(canary)).unwrap();
    s.width = 320;
    for attempt in 0..10 {
        assert!(s.save(&file).unwrap());
        let after = attempt % 2 == 1;
        let stop = if after {
            file.with_extension("bak")
        } else {
            file.clone()
        };
        let child = Command::new(env::current_exe().unwrap())
            .current_dir(&temp.0)
            .args([
                "--exact",
                "tests::catalog_interruptions_keep_the_last_committed_primary",
            ])
            .env("ORBITA_TEST_STOP_BEFORE_RENAME", &stop)
            .output()
            .unwrap();
        assert_eq!(child.status.code(), Some(78), "cycle {attempt}");
        let staged = fs::read(stop.with_added_extension("novo")).unwrap();
        assert!(!staged.windows(canary.len()).any(|v| v == canary.as_bytes()));
        let opened = Store::open_catalog(&temp.0, || panic!("unexpected rollback")).unwrap();
        assert_eq!(opened.width, s.width + u16::from(after));
        assert_eq!(opened.get(s.last).unwrap().name, canary);
        s = opened;
    }
    assert!(s.save(&file).unwrap());
    assert_eq!(
        fs::read(&file).unwrap(),
        fs::read(file.with_extension("bak")).unwrap()
    );
}

#[test]
fn mirror_failure_does_not_undo_an_already_committed_primary() {
    let tmp = Scratch::new();
    let file = tmp.0.join(crate::store::CATALOG_FILE);
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    s.width = 310;
    tmp.dir("projetos-v10.bak");
    assert!(!s.save(&file).unwrap());
    assert_eq!(Store::load_catalog(&tmp.0).unwrap().width, 310);
}

#[test]
fn brief_lock_by_another_program_does_not_lose_the_change() {
    use std::os::windows::fs::OpenOptionsExt;
    let tmp = Scratch::new();
    let file = tmp.0.join(crate::store::CATALOG_FILE);
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    s.width = 300;
    s.save(&file).unwrap();
    // An antivirus or a sync tool reads the file without allowing replacement.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&file)
        .unwrap();
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(250));
        drop(held);
    });
    s.width = 310;
    assert!(s.save(&file).unwrap());
    release.join().unwrap();
    assert_eq!(Store::load(&file).unwrap().width, 310);
}

/// Holds a file so that not even reading works, and lets go shortly after.
fn hold(file: &Path) -> std::thread::JoinHandle<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(file)
        .unwrap();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(250));
        drop(held);
    })
}
#[test]
fn brief_lock_while_opening_does_not_forget_choices_or_exchanges() {
    let tmp = Scratch::new();
    let mut store = Store::default();
    store.add(tmp.dir("Loja")).unwrap();
    let file = tmp.0.join("politica-v1.dat");
    let policy = policy::Policy::default()
        .updated(&store, &json!({"1":["claude"]}))
        .unwrap();
    policy.save(&file).unwrap();
    let release = hold(&file);
    assert_eq!(policy::Policy::open(&file), (policy, None));
    release.join().unwrap();

    let file = tmp.0.join("trocas-v1.dat");
    let log = exchanges::Log::default()
        .add(&json!({"from":"codex","seconds":9}), "claude", false, 1)
        .unwrap();
    log.save(&file).unwrap();
    let release = hold(&file);
    assert_eq!(exchanges::Log::open(&file), log);
    release.join().unwrap();
}

#[test]
fn stuck_catalog_is_explained_and_the_last_state_survives() {
    use std::os::windows::fs::OpenOptionsExt;
    let tmp = Scratch::new();
    let file = tmp.0.join(crate::store::CATALOG_FILE);
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    s.width = 300;
    s.save(&file).unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&file)
        .unwrap();
    s.width = 310;
    let text = s.save(&file).unwrap_err();
    assert!(text.contains("Outro programa"), "{text}");
    assert!(!file.with_added_extension("novo").exists());
    drop(held);
    assert_eq!(Store::load(&file).unwrap().width, 300);
}

#[test]
fn full_disk_is_explained_without_a_system_code() {
    for code in [112, 39] {
        let text = store::explain(&std::io::Error::from_raw_os_error(code));
        assert!(text.contains("Disco cheio"), "{text}");
        assert!(text.contains("última versão salva"), "{text}");
    }
    let other = std::io::Error::from_raw_os_error(3);
    assert_eq!(store::explain(&other), other.to_string());
}

#[test]
fn catalog_mirror_requires_confirmation_and_rejects_bad_copies() {
    let tmp = Scratch::new();
    let file = tmp.0.join(crate::store::CATALOG_FILE);
    let copy = file.with_extension("bak");
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    let marker = "Exemplo-Confidencial";
    s.add(tmp.dir(marker)).unwrap();
    s.save(&file).unwrap();
    let protected = fs::read(&copy).unwrap();
    assert!(!protected
        .windows(marker.len())
        .any(|v| v == marker.as_bytes()));
    assert_eq!(fs::read(&file).unwrap(), protected);
    fs::write(&file, b"broken").unwrap();
    assert!(Store::open_catalog(&tmp.0, || false).is_err());
    assert_eq!(fs::read(&file).unwrap(), b"broken");
    let restored = Store::open_catalog(&tmp.0, || true).unwrap();
    assert_eq!(restored.get(s.last).unwrap().name, marker);
    assert_eq!(fs::read(&file).unwrap(), protected);
    s.projects.clear();
    s.last = 0;
    s.save(&file).unwrap();
    assert!(Store::load(&copy).unwrap().projects.is_empty());
    fs::write(&copy, b"bad copy").unwrap();
    Store::open_catalog(&tmp.0, || panic!("primary is valid")).unwrap();
    fs::write(&file, b"broken").unwrap();
    assert!(Store::open_catalog(&tmp.0, || panic!("invalid mirror")).is_err());
}

#[test]
fn v10_preserves_new_run_fields_without_changing_v9_or_v8() {
    let tmp = Scratch::new();
    assert_eq!(store::CATALOG_FILE, "projetos-v10.dat");
    let old = tmp.0.join("projetos-v9.dat");
    let older = tmp.0.join("projetos-v8.dat");
    let current = tmp.0.join(store::CATALOG_FILE);
    let mut s = Store::default();
    assert!(s.save(&older).unwrap());
    let older_bytes = fs::read(&older).unwrap();
    s.claude_bell = true;
    s.add(tmp.dir("Loja")).unwrap();
    s.projects[0]
        .begin_run(team::Plan::default(), runs::Kind::Feature, 10)
        .unwrap();
    let mut data = json!(s);
    let run = &mut data["projects"][0]["runs"][0];
    run.as_object_mut().unwrap().remove("cap");
    run["checks"] = json!([{"passed": 3, "failed": 1, "approved": false, "at": 11}]);
    let bytes = crypt(&mut serde_json::to_vec(&data).unwrap(), true).unwrap();
    fs::write(&old, &bytes).unwrap();
    fs::write(old.with_extension("bak"), &bytes).unwrap();

    let mut imported = Store::load_catalog(&tmp.0).unwrap();
    assert!(imported.claude_bell);
    let run = &mut imported.projects[0].runs[0];
    assert_eq!(run.cap, None);
    assert!(run.checks[0].seen.is_none());
    run.cap = Some(4);
    run.checks[0].seen = Some(runs::Seen {
        agent: "codex".into(),
        passed: 3,
        failed: 1,
    });
    assert!(imported.save(&current).unwrap());
    for path in [&current, &current.with_extension("bak")] {
        let saved = Store::load(path).unwrap();
        let run = &saved.projects[0].runs[0];
        assert_eq!(run.cap, Some(4));
        assert_eq!(run.checks[0].seen.as_ref().unwrap().failed, 1);
    }
    for (file, original) in [(old, bytes), (older, older_bytes)] {
        assert_eq!(fs::read(&file).unwrap(), original);
        assert_eq!(fs::read(file.with_extension("bak")).unwrap(), original);
    }
}

#[test]
fn v10_and_v9_errors_never_silently_reopen_older_data() {
    let tmp = Scratch::new();
    let old = tmp.0.join("projetos-v9.dat");
    let current = tmp.0.join(store::CATALOG_FILE);
    let mut store = Store::default();
    assert!(store.save(&tmp.0.join("projetos-v8.dat")).unwrap());
    store.width = 410;
    assert!(store.save(&old).unwrap());
    let copy = old.with_extension("bak");
    let bytes = fs::read(&copy).unwrap();
    fs::write(&old, b"broken").unwrap();
    fs::write(&copy, b"broken").unwrap();
    assert!(Store::open_catalog(&tmp.0, || panic!()).is_err());
    fs::write(&copy, &bytes).unwrap();
    assert!(Store::load_catalog(&tmp.0).is_err());
    assert!(!current.exists());
    assert_eq!(Store::open_catalog(&tmp.0, || true).unwrap().width, 410);
    assert_eq!(fs::read(&old).unwrap(), b"broken");
    assert_eq!(fs::read(&copy).unwrap(), bytes);
    assert_eq!(
        Store::load(&current.with_extension("bak")).unwrap().width,
        410
    );
    fs::write(&old, bytes).unwrap();
    fs::write(&current, b"broken").unwrap();
    fs::remove_file(current.with_extension("bak")).unwrap();
    assert!(Store::open_catalog(&tmp.0, || panic!()).is_err());
    assert_eq!(fs::read(current).unwrap(), b"broken");
}

#[test]
fn missing_primary_prefers_confirmed_v8_mirror_to_v6() {
    let tmp = Scratch::new();
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    s.save(&tmp.0.join("projetos-v6.dat")).unwrap();
    let file = tmp.0.join("projetos-v8.dat");
    s.width = 360;
    s.save(&file).unwrap();
    let backup = file.with_extension("bak");
    let original = fs::read(&backup).unwrap();
    let target = tmp.0.join(crate::store::CATALOG_FILE);
    fs::remove_file(&file).unwrap();
    assert!(Store::open_catalog(&tmp.0, || false).is_err());
    assert!(!target.exists());
    assert!(!file.exists());
    assert_eq!(Store::open_catalog(&tmp.0, || true).unwrap().width, 360);
    assert_eq!(Store::load_catalog(&tmp.0).unwrap().width, 360);
    assert!(!file.exists());
    assert_eq!(fs::read(backup).unwrap(), original);
    assert_eq!(
        Store::load(&target.with_extension("bak")).unwrap().width,
        360
    );
}

#[test]
fn restored_v8_warns_when_only_the_new_mirror_fails() {
    let tmp = Scratch::new();
    let old = tmp.0.join("projetos-v8.dat");
    let new = tmp.0.join(crate::store::CATALOG_FILE);
    let store = Store {
        width: 377,
        ..Store::default()
    };
    assert!(store.save(&old).unwrap());
    let copy = fs::read(old.with_extension("bak")).unwrap();
    fs::write(&old, b"broken").unwrap();
    let mut warning = None;
    let restored = Store::open_catalog_with_notice(
        &tmp.0,
        |source| {
            assert_eq!(source, "projetos-v8.dat");
            fs::create_dir(new.with_extension("bak")).unwrap();
            true
        },
        |message| warning = Some(message.to_owned()),
    )
    .unwrap();
    assert!(warning
        .unwrap()
        .contains("Não foi possível salvar a cópia de recuperação v10"));
    assert_eq!(restored.width, 377);
    assert_eq!(
        Store::open_catalog(&tmp.0, || panic!("valid primary"))
            .unwrap()
            .width,
        377
    );
    assert_eq!(fs::read(old.with_extension("bak")).unwrap(), copy);
    assert_eq!(fs::read(old).unwrap(), b"broken");
}

#[test]
fn originals_are_protected_unless_the_catalog_says_otherwise() {
    let tmp = Scratch::new();
    let file = tmp.0.join(store::CATALOG_FILE);
    assert!(Store::default().protects());
    let mut old = json!(Store::default());
    old.as_object_mut()
        .unwrap()
        .remove("open_originals")
        .unwrap();
    let mut s: Store = serde_json::from_value(old).unwrap();
    assert!(s.protects(), "arquivo antigo vale como ligado");
    s.open_originals = true;
    s.save(&file).unwrap();
    assert!(!Store::load_catalog(&tmp.0).unwrap().protects());

    // Desligar pede a confirmação junto. Ligar, não.
    let mut s = Store::default();
    for bad in [
        json!({}),
        json!({"enabled":false}),
        json!({"enabled":"x","confirmed":true}),
    ] {
        assert!(s.set_protection(&bad).is_err() && s.protects());
    }
    s.set_protection(&json!({"enabled":false,"confirmed":true}))
        .unwrap();
    assert!(!s.protects());
    s.set_protection(&json!({"enabled":true})).unwrap();
    assert!(s.protects());
}
#[test]
fn v10_isolated_from_v8_even_when_only_a_broken_mirror_remains() {
    let tmp = Scratch::new();
    let old = tmp.0.join("projetos-v8.dat");
    let new = tmp.0.join(crate::store::CATALOG_FILE);
    let mirror = new.with_extension("bak");
    let mut plan = team::Plan::default();
    plan.tuning.insert(
        "lead".into(),
        models::Tuning {
            model: "claude-opus-5-5".into(),
            effort: "high".into(),
        },
    );
    let mut legacy = serde_json::to_value(Store::default()).unwrap();
    legacy.as_object_mut().unwrap().remove("claude_bell");
    legacy["favorite"] = json!(plan);
    let bytes = crypt(&mut serde_json::to_vec(&legacy).unwrap(), true).unwrap();
    fs::write(&old, &bytes).unwrap();
    fs::write(old.with_extension("bak"), &bytes).unwrap();
    let mut imported = Store::open_catalog(&tmp.0, || panic!()).unwrap();
    assert!(!imported.claude_bell);
    assert!(!imported.windows_notices, "atualizar não ativa avisos");
    assert_eq!(imported.favorite, Some(plan));
    imported.claude_bell = true;
    assert!(imported.save(&new).unwrap());
    assert!(Store::load_catalog(&tmp.0).unwrap().claude_bell);
    fs::remove_file(&new).unwrap();
    assert!(Store::open_catalog(&tmp.0, || false).is_err());
    assert!(Store::open_catalog(&tmp.0, || true).unwrap().claude_bell);
    fs::write(&new, b"broken").unwrap();
    fs::write(&mirror, b"broken").unwrap();
    assert!(Store::open_catalog(&tmp.0, || panic!()).is_err());
    fs::remove_file(&new).unwrap();
    assert!(Store::open_catalog(&tmp.0, || panic!()).is_err());
    assert_eq!(fs::read(&old).unwrap(), bytes);
    assert_eq!(fs::read(old.with_extension("bak")).unwrap(), bytes);
    assert!(!Store::load(&old).unwrap().claude_bell);
}

#[test]
fn migration_loads_encrypted_v1_once_and_preserves_the_original() {
    let temp = Scratch::new();
    let old = temp.0.join("projetos.dat");
    let new = temp.0.join("projetos-v2.dat");
    let path = temp.dir("Pasta pessoal");
    // Deliberately construct the old on-disk schema without serializing the new Store.
    let legacy = json!({
        "projects": [{"path": path, "id": 37, "name": "Apelido original", "pin": true}],
        "last": 37, "font": 18
    });
    let encrypted = crypt(&mut serde_json::to_vec(&legacy).unwrap(), true).unwrap();
    fs::write(&old, &encrypted).unwrap();
    let mut store = Store::load_catalog(&temp.0).unwrap();
    assert_eq!((store.last, store.font), (37, 18));
    assert!(store.groups.is_empty());
    let p = store.get(37).unwrap();
    assert_eq!(p.path, path);
    assert_eq!(p.name, "Apelido original");
    assert!(p.pin && !p.collapsed && p.group == 0);

    let group = store.group_add(0, "Trabalho").unwrap();
    store.move_project(37, group).unwrap();
    store.project_toggle(37).unwrap();
    store.group_toggle(group).unwrap();
    store.width = 331;
    store.save(&new).unwrap();
    assert_eq!(fs::read(&old).unwrap(), encrypted);
    let reopened = Store::load_catalog(&temp.0).unwrap();
    assert_eq!(
        serde_json::to_value(&reopened).unwrap(),
        serde_json::to_value(&store).unwrap()
    );
    assert!(reopened.groups[0].collapsed && reopened.get(37).unwrap().collapsed);
    assert_eq!(reopened.get(37).unwrap().group, group);
    assert_eq!(reopened.width, 331);
}

#[test]
fn broken_v2_does_not_silently_roll_back_to_old_catalog() {
    let temp = Scratch::new();
    let legacy = temp.0.join("projetos.dat");
    let new = temp.0.join("projetos-v2.dat");
    let first = Store::load_catalog(&temp.0).unwrap();
    assert!(first.groups.is_empty() && first.projects.is_empty());
    assert_eq!(first.font, 15);
    first.save(&legacy).unwrap();
    let bad = b"unreadable";
    fs::write(&new, bad).unwrap();
    assert!(Store::load_catalog(&temp.0).is_err());
    assert_eq!(fs::read(&new).unwrap(), bad);
}

#[test]
fn encrypted_catalog_rejects_broken_tree_links_before_rendering() {
    let temp = Scratch::new();
    let file = temp.0.join("projetos-v2.dat");
    let mut store = Store::default();
    let parent = store.group_add(0, "A").unwrap();
    let child = store.group_add(parent, "B").unwrap();
    store.add_to(temp.dir("Projeto"), child).unwrap();
    for (field, value) in [
        ("/groups/0/parent", child),
        ("/groups/1/id", parent),
        ("/groups/1/parent", 900),
        ("/projects/0/group", 901),
    ] {
        let mut catalog = serde_json::to_value(&store).unwrap();
        *catalog.pointer_mut(field).unwrap() = json!(value);
        let bytes = crypt(&mut serde_json::to_vec(&catalog).unwrap(), true).unwrap();
        fs::write(&file, &bytes).unwrap();
        assert!(Store::load_catalog(&temp.0).is_err(), "{field}");
        assert_eq!(fs::read(&file).unwrap(), bytes);
    }
}

#[test]
fn deleting_a_group_promotes_children_without_changing_files_or_project_ids() {
    let temp = Scratch::new();
    let folder = temp.dir("Pasta independente");
    let sentinel = folder.join("AGENTS.md");
    fs::write(&sentinel, b"untouched").unwrap();
    let mut s = Store::default();
    let parent = s.group_add(0, "Pessoal").unwrap();
    let middle = s.group_add(parent, "Intermediário").unwrap();
    let child = s.group_add(middle, "Neto").unwrap();
    s.add_to(temp.dir("Interno"), child).unwrap();
    let nested = s.last;
    s.add_to(folder.clone(), middle).unwrap();
    let direct = s.last;
    s.group_rename(middle, "Central").unwrap();
    assert!(s
        .groups
        .iter()
        .any(|g| g.id == middle && g.name == "Central"));
    s.group_remove(middle).unwrap();
    assert_eq!(s.groups.len(), 2);
    assert!(s.groups.iter().any(|g| g.id == child && g.parent == parent));
    assert_eq!(s.get(direct).unwrap().group, parent);
    assert_eq!(s.get(nested).unwrap().group, child);
    assert_eq!(s.last, direct);
    s.group_remove(parent).unwrap();
    assert_eq!(s.groups[0].parent, 0);
    assert_eq!(s.get(direct).unwrap().group, 0);
    assert_eq!(s.projects.len(), 2);
    assert_eq!(s.get(direct).unwrap().path, folder);
    assert_eq!(fs::read(sentinel).unwrap(), b"untouched");
}

#[test]
fn group_moves_respect_cycles_and_the_depth_of_the_entire_subtree() {
    let mut s = Store::default();
    let mut levels = vec![];
    let mut id = 0;
    for i in 1..=6 {
        id = s.group_add(id, &format!("Nível {i}")).unwrap();
        levels.push(id);
    }
    let other = s.group_add(0, "Outro").unwrap();
    let leaf = s.group_add(other, "Filho").unwrap();
    let before = serde_json::to_value(&s).unwrap();
    assert!(s.group_add(id, "Excesso").is_err());
    assert!(s.move_group(levels[0], levels[5]).is_err());
    assert!(s.move_group(other, other).is_err());
    // The parent alone fits at depth six, its child would end up at seven.
    assert!(s.move_group(other, levels[4]).is_err());
    assert!(s.move_group(other, u64::MAX).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), before);
    s.move_group(other, levels[3]).unwrap();
    assert!(s
        .groups
        .iter()
        .any(|g| g.id == other && g.parent == levels[3]));
    assert!(s.group_add(leaf, "Excesso").is_err());
    s.move_group(other, 0).unwrap();
    assert!(s.group_add(leaf, "Cabe agora").is_ok());
}

#[test]
fn invalid_names_and_destinations_do_not_leave_orphans() {
    let temp = Scratch::new();
    let mut s = Store::default();
    let g = s.group_add(0, "Oficina").unwrap();
    s.add_to(temp.dir("Primeiro"), g).unwrap();
    let before = serde_json::to_value(&s).unwrap();
    for name in ["   ", "A\nB", &"x".repeat(241)] {
        assert!(s.group_rename(g, name).is_err());
        assert!(s.group_add(0, name).is_err());
    }
    assert!(s.group_add(u64::MAX, "Órfão").is_err());
    assert!(s.add_to(temp.dir("Segundo"), u64::MAX).is_err());
    assert!(s.move_project(s.last, u64::MAX).is_err());
    assert!(s.move_project(u64::MAX, g).is_err());
    assert!(s.group_remove(0).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), before);
}

#[test]
fn scan_is_one_level_only_and_skips_files_hidden_and_technical_directories() {
    use windows_sys::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN};
    let temp = Scratch::new();
    for name in [
        "Web",
        "alpha",
        r"alpha\Nested",
        ".Git",
        ".agents",
        ".claude",
        ".aws",
        ".outra",
        "AppData",
        "node_modules",
        "target",
        "Credenciais",
    ] {
        temp.dir(name);
    }
    let hidden = temp.dir("Invisível");
    // Exercise Windows hidden attributes independently of dot-prefixed names.
    assert_ne!(
        unsafe { SetFileAttributesW(wide(hidden).as_ptr(), FILE_ATTRIBUTE_HIDDEN) },
        0
    );
    fs::write(temp.0.join("MASTER_MIND.md"), b"not a folder").unwrap();
    let s = Store::default();
    let scan = s.scan(0, temp.0.clone()).unwrap();
    assert_eq!(scan.id, 0);
    assert_eq!(scan.path, temp.0);
    let ui = serde_json::to_value(&scan).unwrap();
    assert_eq!(ui["rootExisting"], 0);
    assert_eq!(ui["items"][0]["name"], "alpha");
    assert_eq!(ui["items"][1]["index"], 1);
    let names: Vec<_> = scan.items.iter().map(|x| x.name.as_str()).collect();
    assert_eq!(names, ["alpha", "Web"]);
    assert!(scan
        .items
        .iter()
        .enumerate()
        .all(|(i, x)| x.index == i && x.existing == 0));
    assert_eq!(scan.root_existing, 0);
    assert!(s.scan(0, temp.0.join(".claude")).is_err());
    assert!(s.scan(0, PathBuf::from(".")).is_err());
    assert!(s.scan(u64::MAX, temp.0.clone()).is_err());
    assert!(s.projects.is_empty() && s.groups.is_empty());
}

#[test]
fn selective_import_leaves_unchecked_projects_in_place_and_omits_the_root() {
    let temp = Scratch::new();
    let a = temp.dir("Alpha");
    let b = temp.dir("Beta");
    temp.dir("Gamma");
    let mut s = Store::default();
    let parent = s.group_add(0, "Workspace").unwrap();
    s.add_to(a, parent).unwrap();
    let a_id = s.last;
    s.group_toggle(parent).unwrap();
    let scan = s.scan(parent, temp.0.clone()).unwrap();
    assert_eq!(scan.items[0].existing, a_id);
    let group = s.import(&scan, parent, "Projetos", &[1], false).unwrap();
    assert_eq!(s.projects.len(), 2);
    assert_eq!(s.get(a_id).unwrap().group, parent);
    assert_eq!(s.get(s.last).unwrap().path, b);
    assert_eq!(s.get(s.last).unwrap().group, group);
    assert!(s
        .groups
        .iter()
        .any(|g| g.id == group && g.parent == parent && g.name == "Projetos"));
    assert!(s.groups.iter().all(|g| !g.collapsed));
}

#[test]
fn import_personal_and_finance_reuses_aliases_and_group() {
    let temp = Scratch::new();
    let root = temp.dir("Personal");
    let finance = temp.dir(r"Personal\Finance");
    let mut store = Store::default();
    store.add(root.clone()).unwrap();
    let master = store.last;
    store.add(finance).unwrap();
    let original = store.last;
    for _ in 0..2 {
        let scan = store.scan(0, root.clone()).unwrap();
        store.import(&scan, 0, "Personal", &[0], true).unwrap();
        assert_eq!(store.get(master).unwrap().name, "Master");
        assert_eq!(store.last, original);
        assert_eq!(store.projects.len(), 2);
        assert_eq!(store.groups.len(), 1);
    }
}

#[test]
fn master_and_children_keep_identity_and_edit_locks_across_virtual_moves() {
    let temp = Scratch::new();
    let a = temp.dir("Alpha");
    let b = temp.dir("Beta");
    let mut s = Store::default();
    let first = s.scan(0, temp.0.clone()).unwrap();
    let group = s.import(&first, 0, "Pessoal", &[0, 1], true).unwrap();
    let master = s.projects.iter().find(|p| p.path == temp.0).unwrap().id;
    assert_eq!(s.get(master).unwrap().name, "Master");
    assert_ne!(s.last, master);
    let child = s.projects.iter().find(|p| p.path == a).unwrap().id;
    let sibling = s.projects.iter().find(|p| p.path == b).unwrap().id;
    for p in &mut s.projects {
        p.name = format!("Apelido {}", p.id);
        p.pin = true;
    }
    // Re-adding the same path individually selects it without moving it.
    s.add_to(a, 0).unwrap();
    assert_eq!(s.last, child);
    assert_eq!(s.get(child).unwrap().group, group);
    let second = s.scan(0, temp.0.clone()).unwrap();
    assert_eq!(second.root_existing, master);
    assert_eq!(second.items[0].existing, child);
    let moved = s.import(&second, 0, "Reorganizado", &[0], true).unwrap();
    assert_eq!(s.projects.len(), 3);
    assert_eq!(s.get(master).unwrap().group, moved);
    assert_eq!(s.get(child).unwrap().group, moved);
    assert_eq!(s.get(sibling).unwrap().group, group);
    for p in &s.projects {
        assert!(p.pin);
        assert_eq!(p.name, format!("Apelido {}", p.id));
    }
    assert!(!can_edit(&s.get(master).unwrap().path, [&s.get(sibling).unwrap().path].into_iter()));
    assert!(can_edit(&s.get(child).unwrap().path, [&s.get(sibling).unwrap().path].into_iter()));
}

#[test]
fn invalid_or_stale_selection_cannot_partially_import_a_workspace() {
    let temp = Scratch::new();
    temp.dir("A");
    let stale = temp.dir("B");
    let mut s = Store::default();
    let other = s.group_add(0, "Outro destino").unwrap();
    let scan = s.scan(0, temp.0.clone()).unwrap();
    let before = serde_json::to_value(&s).unwrap();
    assert!(s.import(&scan, 0, "Vazio", &[], false).is_err());
    assert!(s.import(&scan, other, "Troca", &[0], false).is_err());
    assert!(s
        .import(&scan, 0, "Excesso", &[0, usize::MAX], true)
        .is_err());
    assert!(s.import(&scan, 0, "Repetido", &[0, 0], false).is_err());
    assert!(s.import(&scan, 0, " ", &[0], false).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), before);
    // A new sibling must not silently replace a missing folder at index 1.
    fs::remove_dir(stale).unwrap();
    temp.dir("C");
    assert!(s.import(&scan, 0, "Pendente", &[0, 1], true).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), before);
}

#[test]
fn validation_blocks_sensitive_ancestors_and_non_projects() {
    let temp = Scratch::new();
    validate(&temp.dir("normal")).unwrap();
    for alias in [r"normal\..\normal", "normal.", "normal "] {
        assert!(validate(&temp.0.join(alias)).is_err(), "{alias}");
    }
    for dir in [
        ".ssh", ".Git", "AppData", ".CLAUDE", ".codex", ".aws", ".gemini", ".kube", ".env",
    ] {
        let path = temp.dir(&format!(r"{dir}\child"));
        assert!(validate(&path).is_err(), "{dir}");
    }
    assert!(validate(Path::new(".")).is_err());
    assert!(validate(&home()).is_err());
    assert!(validate(temp.0.ancestors().last().unwrap()).is_err());
    assert!(validate(&temp.0.join("absent")).is_err());
    let file = temp.0.join("file");
    fs::write(&file, b"").unwrap();
    assert!(validate(&file).is_err());
}

#[test]
fn edit_lock_sees_through_junctions_and_nested_repositories() {
    let tmp = Scratch::new();
    let real = tmp.dir("Loja");
    let nested = tmp.dir("Loja/pacotes/app");
    fs::create_dir_all(real.join(".git")).unwrap();
    fs::create_dir_all(nested.join(".git")).unwrap();
    let other = tmp.dir("Agenda");
    let link = tmp.0.join("Atalho");
    let made = Command::new("cmd")
        .args(["/d", "/c", "mklink", "/J"])
        .args([&link, &real])
        .output()
        .unwrap();
    assert!(made.status.success());
    // A repository inside another is still the same area on disk.
    assert!(overlap(&real, &nested));
    assert!(overlap(&link, &real));
    assert!(overlap(&link, &nested));
    assert!(overlap(&link.join("pacotes"), &nested));
    assert!(!overlap(&link, &other));
    fs::remove_dir(&link).unwrap();
}

#[test]
fn edit_lock_covers_ancestors_descendants_and_case_but_not_neighbors() {
    let temp = Scratch::new();
    let mut store = Store::default();
    for name in ["repo", r"repo\child", "repo2"] {
        store.add(temp.dir(name)).unwrap();
    }
    let [a, b, c] = &store.projects[..] else {
        panic!()
    };
    assert!(overlap(
        Path::new(r"C:\Projetos\Repo"),
        Path::new(r"c:\projetos\REPO\src")
    ));
    assert!(can_edit(&a.path, std::iter::empty::<&Path>()));
    assert!(!can_edit(&a.path, [&a.path].into_iter()));
    assert!(!can_edit(&a.path, [&b.path].into_iter()));
    assert!(!can_edit(&b.path, [&a.path].into_iter()));
    assert!(can_edit(&c.path, [&a.path, &b.path].into_iter()));
    assert!(!can_edit(&a.path, [&c.path, &b.path].into_iter()));
    assert!(overlap(&a.path, &temp.0.join("unknown")));
    assert!(overlap(&c.path, &a.path.join(r"..\repo2")));
    assert!(!can_edit(&c.path, [temp.0.join("sumiu")].into_iter()));
}

fn cmd() -> PathBuf {
    PathBuf::from(env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe")
}

fn waiting_pty(dir: &Path) -> (pty::Pty, mpsc::Receiver<Vec<u8>>, mpsc::Receiver<u32>) {
    let (tx, rx) = mpsc::channel();
    let (done, exit) = mpsc::channel();
    let terminal = pty::Pty::launch(
        &cmd(),
        r#"/d /q /v:on /c "set /p orbita_input=READY & echo ACK-!orbita_input! & exit /b 17""#,
        dir,
        move |chunk| {
            let _ = tx.send(chunk);
        },
        move |code| {
            let _ = done.send(code);
        },
    )
    .unwrap();
    let mut data = Vec::new();
    while !data.windows(5).any(|part| part == b"READY") {
        data.extend(rx.recv_timeout(Duration::from_secs(5)).unwrap());
    }
    (terminal, rx, exit)
}

#[test]
fn conpty_independent_round_trips_resize_and_exit() {
    let temp = Scratch::new();
    let (left, out_a, exit_a) = waiting_pty(&temp.dir("Área A"));
    let (right, out_b, exit_b) = waiting_pty(&temp.dir("Área B"));
    left.resize(110, 31);
    right.resize(100, 30);
    right.tx.send("fixture82\r".to_owned()).unwrap();
    left.tx.send("fixture73\r".to_owned()).unwrap();
    for (out, exit, own, other) in [
        (out_a, exit_a, "fixture73", "fixture82"),
        (out_b, exit_b, "fixture82", "fixture73"),
    ] {
        assert_eq!(exit.recv_timeout(Duration::from_secs(8)).unwrap(), 17);
        let data = out.try_iter().flatten().collect::<Vec<_>>();
        let response = String::from_utf8_lossy(&data);
        assert!(response.contains(&format!("ACK-{own}")), "{response:?}");
        assert!(!response.contains(other));
    }
}

#[test]
fn closing_pty_stops_a_waiting_process() {
    let temp = Scratch::new();
    let (terminal, _out, exit) = waiting_pty(&temp.0);
    assert!(matches!(
        exit.recv_timeout(Duration::from_millis(100)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    drop(terminal);
    exit.recv_timeout(Duration::from_secs(8)).unwrap();
}

#[test]
fn conpty_missing_binary_is_not_resolved_via_path() {
    let temp = Scratch::new();
    let result = pty::Pty::launch(
        &temp.0.join("cmd.exe"),
        "/d /q /c exit",
        &temp.0,
        |_| {},
        |_| {},
    );
    assert!(matches!(result, Err(e) if e.kind() == std::io::ErrorKind::NotFound));
}

#[test]
fn static_resources_do_not_expose_filesystem_paths() {
    for name in [
        "/",
        "/app.js",
        "/xterm.js",
        "/style.css",
        "/xterm.css",
        "/icons.js",
        "/addon-fit.js",
        "/planet.svg",
    ] {
        assert!(!resource(name).1.is_empty(), "{name}");
    }
    for name in [
        "/../Cargo.toml",
        "/src/main.rs",
        "/projetos.dat",
        "/projetos-v2.dat",
        "/unknown",
    ] {
        assert!(resource(name).1.is_empty(), "{name}");
    }
}

#[test]
fn launch_profiles_keep_review_modes_and_never_skip_permissions() {
    let agents = detect();
    for (id, expected) in [
        ("codex", "-s read-only -a on-request"),
        ("claude", "--permission-mode plan"),
        ("agy", "--mode plan"),
    ] {
        let a = agents.iter().find(|a| a.id == id).unwrap();
        assert_eq!(a.review, expected);
        assert!(!a.edit.contains("dangerous") && !a.edit.contains("bypass"));
        if let Some(path) = &a.exe {
            assert!(path.is_absolute());
        }
    }
}

// Only run on an explicitly chosen machine with trustworthy CLI installations.
// No account, workspace data, user secrets or prompts are supplied.
#[test]
#[ignore = "runs local CLI binaries with isolated profiles and --help"]
fn installed_cli_help() {
    use std::os::windows::process::CommandExt;
    let temp = Scratch::new();
    let mut count = 0;
    for agent in detect() {
        let Some(exe) = agent.exe else { continue };
        let root = temp.dir(agent.id);
        let mut tool = Command::new(exe);
        tool.current_dir(&root)
            .env_clear()
            .creation_flags(0x08000000);
        for var in [
            "SystemRoot",
            "WINDIR",
            "COMSPEC",
            "PATHEXT",
            "PROCESSOR_ARCHITECTURE",
        ] {
            if let Some(value) = env::var_os(var) {
                tool.env(var, value);
            }
        }
        for var in [
            "HOME",
            "USERPROFILE",
            "LOCALAPPDATA",
            "APPDATA",
            "TEMP",
            "TMP",
            "CODEX_HOME",
            "CLAUDE_CONFIG_DIR",
            "XDG_CONFIG_HOME",
        ] {
            tool.env(var, &root);
        }
        tool.env("PATH", cmd().parent().unwrap())
            .env("DISABLE_AUTOUPDATER", "1")
            .env("DISABLE_TELEMETRY", "1")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
        if agent.id == "codex" {
            // Load the isolated config with real command-line overrides without making a model call.
            let mut local = Command::new(tool.get_program());
            local
                .current_dir(&root)
                .env_clear()
                .creation_flags(0x08000000);
            for (key, value) in tool.get_envs() {
                if let Some(value) = value {
                    local.env(key, value);
                }
            }
            let result = local
                .args(agent.review.split_whitespace())
                .args(CODEX_PRIVACY_ARGS.split_whitespace())
                .args([
                    "--model",
                    "gpt-6.2-sol",
                    "-c",
                    "model_reasoning_effort=medium",
                    "-c",
                    r#"tui.status_line=["thread-id","model-with-reasoning","context-remaining"]"#,
                    "features",
                    "list",
                ])
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "Codex rejected telemetry flags: {}",
                String::from_utf8_lossy(&result.stderr)
            );
            assert!(!result.stdout.is_empty());
            let mut picker = Command::new(tool.get_program());
            picker
                .current_dir(&root)
                .env_clear()
                .creation_flags(0x08000000);
            for (key, value) in tool.get_envs() {
                if let Some(v) = value {
                    picker.env(key, v);
                }
            }
            let args = codex_picker(agent.review, "codex", false, false, true).unwrap();
            let help = picker
                .args(args.split_whitespace())
                .arg("--help")
                .output()
                .unwrap();
            assert!(
                help.status.success()
                    && String::from_utf8_lossy(&help.stdout).contains("picker by default")
            );
        }
        let out = tool.arg("--help").output().unwrap();
        let help = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(out.status.success(), "{}: {:?}", agent.name, out.status);
        assert!(help.contains("--model"));
        if agent.id != "codex" {
            assert!(help.contains("--effort"));
        }
        for flag in agent
            .review
            .split_whitespace()
            .chain(agent.edit.split_whitespace())
            .filter(|s| s.starts_with('-'))
        {
            assert!(help.contains(flag), "{}: {flag}", agent.name);
        }
        assert!(help.len() > 100);
        println!("{} --help: {} bytes", agent.name, help.len());
        count += 1;
    }
    assert!(count > 0, "Nenhuma CLI detectada.");
}

#[test]
fn codex_metrics_blocked_on_first_launch_and_upgrade_then_user_choice_wins() {
    let temp = Scratch::new();
    let mut store = Store::load_catalog(&temp.0).unwrap();
    assert!(store.telemetry_blocked("codex"));
    store.set_telemetry_block("codex", false).unwrap();
    let previous = temp.0.join("projetos-v6.dat");
    store.save(&previous).unwrap();
    let mut upgraded = Store::load_catalog(&temp.0).unwrap();
    assert!(upgraded.telemetry_blocked("codex"));
    assert!(!Store::load(&previous).unwrap().telemetry_blocked("codex"));
    upgraded.set_telemetry_block("codex", false).unwrap();
    upgraded
        .save(&temp.0.join(crate::store::CATALOG_FILE))
        .unwrap();
    assert!(!Store::load_catalog(&temp.0)
        .unwrap()
        .telemetry_blocked("codex"));
}

#[test]
fn switches_survive_restart_and_have_explicit_scope() {
    let temp = Scratch::new();
    let file = temp.0.join("projetos-v2.dat");
    let mut s = Store::load(&file).unwrap();
    assert!(!s.telemetry_blocked("codex") && !s.telemetry_blocked("claude"));
    assert!(s.set_telemetry_block("agy", true).is_err());
    assert!(privacy_url("untrusted").is_none());
    s.set_telemetry_block("codex", true).unwrap();
    s.set_telemetry_block("claude", true).unwrap();
    s.set_telemetry_block("claude", false).unwrap();
    s.save(&file).unwrap();
    let s = Store::load_catalog(&temp.0).unwrap();
    assert!(s.telemetry_blocked("codex"));
    assert!(!s.telemetry_blocked("claude") && !s.telemetry_blocked("agy"));
}

#[test]
fn terminal_link_opens_only_plain_web_addresses() {
    for good in [
        "https://claude.com/docs?tema=1#parte",
        "http://127.0.0.1:3000/",
        "https://xn--80ak6aa92e.com/",
        "https://exemplo.test/a%20b/%C3%A7?q=a%22b",
        "http://[::1]:8080/x",
    ] {
        assert_eq!(web_link(good), Ok(good), "{good}");
    }
    let long = format!("https://exemplo.test/{}", "a".repeat(2048));
    for bad in [
        "",
        "https://",
        "https:///sem-site",
        "https://?x",
        "https:exemplo.test",
        "file:///C:/Windows/notepad.exe",
        r"C:\Windows\notepad.exe",
        r"\\servidor\pasta",
        "javascript:alert(1)",
        "ms-settings:privacy",
        "search-ms:query=x",
        "https://banco.test@outro.test/",
        "https://exemplo.test/a b",
        "https://exemplo.test/\" --flag",
        "https://exemplo.test/a\\b",
        "https://exemplo.test/\n",
        "https://exemplo.test/\0",
        "https://exempl\u{043e}.test/",
        " https://exemplo.test/",
        long.as_str(),
    ] {
        assert!(web_link(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn telemetry_environment_changes_only_the_child() {
    let temp = Scratch::new();
    let before = env::var_os("DISABLE_TELEMETRY");
    let (tx, rx) = mpsc::channel();
    let (done, exit) = mpsc::channel();
    let _session=pty::Pty::launch_filtered(&cmd(),r#"/d /q /c "echo result-%DISABLE_TELEMETRY%-%DISABLE_ERROR_REPORTING%-%CLAUDE_CODE_ENABLE_TELEMETRY%""#,&temp.0,&pty::CLAUDE_PRIVACY,move|d|{let _=tx.send(d);},move|code|{let _=done.send(code);}).unwrap();
    assert_eq!(exit.recv_timeout(Duration::from_secs(8)).unwrap(), 0);
    let bytes = rx.try_iter().flatten().collect::<Vec<_>>();
    assert!(String::from_utf8_lossy(&bytes).contains("result-1-1-0"));
    assert_eq!(env::var_os("DISABLE_TELEMETRY"), before);
}
#[test]
fn handoff_choice_reaches_only_the_child() {
    let temp = Scratch::new();
    let name = "AI_MEMORY_AUTO_HANDOFF";
    let before = env::var_os(name);
    let (tx, rx) = mpsc::channel();
    let (done, exit) = mpsc::channel();
    let _session = pty::Pty::launch_filtered(
        &cmd(),
        r#"/d /q /c "echo repasse-%AI_MEMORY_AUTO_HANDOFF%-%SystemRoot%""#,
        &temp.0,
        &[memory::no_handoff("codex", false).unwrap()],
        move |d| {
            let _ = tx.send(d);
        },
        move |code| {
            let _ = done.send(code);
        },
    )
    .unwrap();
    assert_eq!(exit.recv_timeout(Duration::from_secs(8)).unwrap(), 0);
    let bytes = rx.try_iter().flatten().collect::<Vec<_>>();
    // O resto do ambiente segue junto.
    assert!(String::from_utf8_lossy(&bytes).to_lowercase().contains(r"repasse-off-c:\windows"));
    assert_eq!(env::var_os(name), before);
}
fn mock_chat(
    tmp: &Scratch,
    n: u32,
    cwd: &Path,
    parent: Option<u32>,
    display: Option<u32>,
    archived: bool,
) -> (String, PathBuf) {
    let uuid = |k: u32| format!("acbd5678-9876-1111-2222-{k:012}");
    let dir = tmp.dir(&format!(
        r"AppData\Roaming\Claude\claude-code-sessions\{}\{}",
        uuid(40),
        uuid(50)
    ));
    let id = uuid(n);
    let local = |k| format!("local_{}", uuid(k));
    let meta = json!({"sessionId":local(n),"cliSessionId":id,"cwd":cwd,"title":format!("Teste {n}"),"lastActivityAt":n,
  "isArchived":archived,"spawnedFrom":parent.map(|i|json!({"sessionId":local(i)})),
  "displayParentSessionId":display.map(local),"privateValue":"DO_NOT_COPY"});
    fs::write(dir.join(format!("{}.json", local(n))), meta.to_string()).unwrap();
    let encoded: String = cwd
        .to_string_lossy()
        .chars()
        .map(|v| if v.is_ascii_alphanumeric() { v } else { '-' })
        .collect();
    let log = tmp
        .dir(&format!(r".claude\projects\{encoded}"))
        .join(format!("{id}.jsonl"));
    fs::write(&log, b"PRIVATE_TRANSCRIPT").unwrap();
    (id, log)
}
#[test]
fn claude_scope_metadata_hierarchy_and_idempotent_import() {
    let tmp = Scratch::new();
    let root = tmp.dir("Workspace");
    let child = tmp.dir("Workspace/App");
    let (main, _) = mock_chat(&tmp, 1, &root, None, None, false);
    let (second, _) = mock_chat(&tmp, 2, &child, Some(1), None, false);
    mock_chat(&tmp, 3, &root, Some(1), Some(2), true);
    mock_chat(&tmp, 4, &tmp.dir("Workspace-old"), None, None, false);
    mock_chat(&tmp, 5, &tmp.dir("Workspace/.git"), None, None, false);
    let preview = claude::scan(&tmp.0, root).unwrap();
    assert_eq!(preview.items.len(), 3);
    assert!(preview.items[0].chat.archived);
    assert_eq!(preview.items[0].chat.parent.as_ref(), Some(&second));
    assert_eq!(preview.items[1].chat.parent.as_ref(), Some(&main));
    assert_eq!(preview.unavailable, 1);
    let data = serde_json::to_string(&preview).unwrap();
    for key in ["PRIVATE_TRANSCRIPT", "DO_NOT_COPY", "spawnedFrom", "local_"] {
        assert!(!data.contains(key));
    }
    let mut store = Store::default();
    let group = store.group_add(0, "Apps").unwrap();
    store.add_to(child, group).unwrap();
    store.projects[0].name = "Alias".into();
    for _ in 0..2 {
        store.link(&tmp.0, &preview, &[1, 2]).unwrap();
    }
    assert_eq!(store.chats.len(), 2);
    assert_eq!(store.projects.len(), 2);
    assert_eq!(store.projects[0].name, "Alias");
    assert_eq!(store.projects[0].group, group);
    assert_eq!(store.last, 1);
    assert_eq!(store.chats[0].project, 1);
    assert!(store.link(&tmp.0, &preview, &[123]).is_err());
}
#[test]
fn refresh_archive_flags_and_unarchive_only_known_sessions_in_original_folder() {
    let tmp = Scratch::new();
    let root = tmp.dir("Work");
    let (id, _) = mock_chat(&tmp, 1, &root, None, None, false);
    let (child, _) = mock_chat(&tmp, 2, &root, Some(1), None, false);
    let preview = claude::scan(&tmp.0, root.clone()).unwrap();
    let mut s = Store::default();
    s.link(&tmp.0, &preview, &[0, 1]).unwrap();
    s.arrange(&id, &json!({"action":"rename","value":"Meu nome"}))
        .unwrap();
    let tree = serde_json::to_string(&s.library).unwrap();
    mock_chat(&tmp, 1, &root, None, None, true);
    mock_chat(&tmp, 2, &tmp.dir("Elsewhere"), None, None, true);
    mock_chat(&tmp, 3, &root, None, None, false);
    let updates = claude::updates(&tmp.0, s.linked_keys()).unwrap();
    assert_eq!(s.refresh_chats(&updates).unwrap(), (1, 1));
    assert!(s.chats.iter().find(|c| c.uuid == id).unwrap().archived);
    assert!(!s.chats.iter().find(|c| c.uuid == child).unwrap().archived);
    assert_eq!(s.chats.len(), 2);
    mock_chat(&tmp, 1, &root, None, None, false);
    let updates = claude::updates(&tmp.0, s.linked_keys()).unwrap();
    assert_eq!(s.refresh_chats(&updates).unwrap(), (1, 1));
    assert_eq!(serde_json::to_string(&s.library).unwrap(), tree);
}
#[test]
fn resume_is_bound_to_provider_id_folder_and_existing_local_history() {
    let tmp = Scratch::new();
    let root = tmp.dir("Workspace");
    let (id, file) = mock_chat(&tmp, 1, &root, None, None, false);
    let preview = claude::scan(&tmp.0, root).unwrap();
    let mut store = Store::default();
    store.link(&tmp.0, &preview, &[0]).unwrap();
    assert_eq!(
        store.resume(&tmp.0, 1, "claude", &id, false).unwrap().0,
        format!(" --resume {id}")
    );
    assert_eq!(
        store.resume(&tmp.0, 1, "claude", &id, true).unwrap().0,
        format!(" --resume {id} --fork-session")
    );
    for (project, provider, v) in [
        (1, "codex", id.clone()),
        (2, "claude", id.clone()),
        (1, "claude", format!("{id} --extra")),
    ] {
        assert!(store.resume(&tmp.0, project, provider, &v, false).is_err());
    }
    fs::remove_file(file).unwrap();
    assert!(store.resume(&tmp.0, 1, "claude", &id, false).is_err());
    assert!(store.link(&tmp.0, &preview, &[0]).is_err());
}
#[test]
fn v4_keeps_names_and_resume_targets_after_reimport_and_restart() {
    let tmp = Scratch::new();
    let root = tmp.dir("Demo");
    let (id, _) = mock_chat(&tmp, 1, &root, None, None, false);
    let scan = claude::scan(&tmp.0, root).unwrap();
    let mut s = Store::default();
    s.link(&tmp.0, &scan, &[0]).unwrap();
    let mut old = serde_json::to_value(&s).unwrap();
    old.as_object_mut().unwrap().remove("library");
    let v3 = tmp.0.join("projetos-v3.dat");
    let snapshot = crypt(&mut serde_json::to_vec(&old).unwrap(), true).unwrap();
    fs::write(&v3, &snapshot).unwrap();
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    s.arrange("", &json!({"action":"create","value":"Meu grupo"}))
        .unwrap();
    for (action, value) in [("rename", "Meu chat"), ("move", "g-1"), ("pin", "")] {
        s.arrange(&id, &json!({"action":action,"value":value}))
            .unwrap();
    }
    s.arrange("g-1", &json!({"action":"fold"})).unwrap();
    s.link(&tmp.0, &scan, &[0]).unwrap();
    let target = tmp.0.join("projetos-v4.dat");
    s.save(&target).unwrap();
    let saved = Store::load_catalog(&tmp.0).unwrap();
    assert_eq!(
        saved.resume(&tmp.0, 1, "claude", &id, false).unwrap(),
        (format!(" --resume {id}"), "Meu chat".into())
    );
    assert!(saved.library[0].collapsed && saved.library[1].pin);
    assert_eq!(saved.library[1].parent, "g-1");
    assert_eq!(fs::read(v3).unwrap(), snapshot);
    assert!(!String::from_utf8_lossy(&fs::read(target).unwrap()).contains("Meu chat"));
}
#[test]
fn resume_picker_stays_in_the_selected_codex_project() {
    let flags = format!("-s read-only -a on-request {CODEX_PRIVACY_ARGS}");
    assert_eq!(
        codex_picker(&flags, "codex", false, false, false).unwrap(),
        format!("resume {flags}")
    );
    assert_eq!(
        codex_picker(&flags, "codex", false, false, true).unwrap(),
        format!("fork {flags}")
    );
    for (id, write, assigned) in [
        ("codex", true, false),
        ("codex", false, true),
        ("agy", false, false),
        ("claude", false, false),
    ] {
        assert!(codex_picker(&flags, id, write, assigned, true).is_err())
    }
}
#[test]
fn v6_preserves_v5_and_resumes_measurement_in_its_own_project() {
    let tmp = Scratch::new();
    let mut s = Store::default();
    s.add(tmp.dir("A")).unwrap();
    s.add(tmp.dir("B")).unwrap();
    let mut old = serde_json::to_value(&s).unwrap();
    for p in old["projects"].as_array_mut().unwrap() {
        p.as_object_mut().unwrap().remove("runs");
    }
    let before = crypt(&mut serde_json::to_vec(&old).unwrap(), true).unwrap();
    let file = tmp.0.join("projetos-v5.dat");
    fs::write(&file, &before).unwrap();
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    s.projects[0]
        .begin_run(team::Plan::default(), runs::Kind::Feature, 50)
        .unwrap();
    s.projects[0]
        .track_terminal(50, "claude", &models::Tuning::default(), false, "lead", 52)
        .unwrap();
    s.save(&tmp.0.join("projetos-v6.dat")).unwrap();
    let s = Store::load_catalog(&tmp.0).unwrap();
    assert_eq!(s.projects[0].active_run().unwrap().live, Some(52));
    assert!(s.projects[1].runs.is_empty());
    assert_eq!(fs::read(file).unwrap(), before);
}
#[test]
fn v5_model_choices_preserve_v4_library_and_do_not_cross_projects() {
    let tmp = Scratch::new();
    let mut s = Store::default();
    s.add(tmp.dir("Demo")).unwrap();
    s.add(tmp.dir("Second")).unwrap();
    s.arrange("", &json!({"action":"create","value":"Grupo local"}))
        .unwrap();
    let mut old = serde_json::to_value(s).unwrap();
    old.as_object_mut().unwrap().remove("favorite");
    for p in old["projects"].as_array_mut().unwrap() {
        p["team"].as_object_mut().unwrap().remove("tuning");
    }
    let v4 = tmp.0.join("projetos-v4.dat");
    let snapshot = crypt(&mut serde_json::to_vec(&old).unwrap(), true).unwrap();
    fs::write(&v4, &snapshot).unwrap();
    let mut s = Store::load_catalog(&tmp.0).unwrap();
    let mut plan = s.projects[0].team.plan.clone();
    plan.tuning.insert(
        "build".into(),
        models::Tuning {
            model: "gpt-6.2-sol".into(),
            effort: "medium".into(),
        },
    );
    s.projects[0].team.configure(plan.clone()).unwrap();
    s.favorite = Some(plan.clone());
    s.save(&tmp.0.join("projetos-v5.dat")).unwrap();
    let saved = Store::load_catalog(&tmp.0).unwrap();
    assert_eq!(saved.projects[0].team.plan, plan);
    assert_eq!(saved.favorite, Some(plan));
    assert_eq!(saved.library[0].alias, "Grupo local");
    assert!(saved.projects[1].team.plan.tuning.is_empty());
    assert_eq!(fs::read(v4).unwrap(), snapshot)
}
#[test]
fn retired_choices_survive_reopening_but_cannot_be_applied_or_launched() {
    let tmp = Scratch::new();
    let file = tmp.0.join(crate::store::CATALOG_FILE);
    let mut s = Store::default();
    s.add(tmp.dir("Demo")).unwrap();
    let mut plan = s.projects[0].team.plan.clone();
    plan.tuning.insert(
        "build".into(),
        models::Tuning {
            model: "gpt-retired-1.0".into(),
            effort: "high".into(),
        },
    );
    s.projects[0].team.plan = plan.clone();
    let mut favorite = plan.clone();
    favorite.tuning.insert(
        "build".into(),
        models::Tuning {
            model: "gpt-6.2-sol".into(),
            effort: "retired".into(),
        },
    );
    s.favorite = Some(favorite.clone());
    assert!(s.save(&file).unwrap());
    let mut reopened = Store::open_catalog(&tmp.0, || panic!("unexpected restore")).unwrap();
    assert_eq!(reopened.projects[0].team.plan, plan);
    assert_eq!(reopened.favorite, Some(favorite.clone()));
    for stale in [plan, favorite] {
        assert!(stale.requested("build", "codex", false).is_err());
        assert!(reopened.projects[0].team.configure(stale).is_err());
    }
}
#[test]
fn unsafe_or_malformed_stored_choices_still_fail() {
    let tmp = Scratch::new();
    let file = tmp.0.join("unsafe.dat");
    let plan = serde_json::to_value(crate::team::Plan::default()).unwrap();
    for invalid in [
        json!({"build":"other"}),
        json!({"tuning":{"unknown":{"model":"old","effort":"medium"}}}),
        json!({"tuning":{"advisor":{"model":"old","effort":"medium"}}}),
        json!({"tuning":{"build":{"model":"--flag","effort":"medium"}}}),
        json!({"tuning":{"build":{"model":"old","effort":"high --flag"}}}),
        json!({"tuning":{"build":{"model":"","effort":"high"}}}),
        json!({"tuning":{"build":{"model":"a".repeat(97),"effort":""}}}),
        json!({"tuning":{"build":{"model":"old","effort":"","arg":"x"}}}),
    ] {
        let mut payload = serde_json::to_value(Store::default()).unwrap();
        let mut bad = plan.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        payload["favorite"] = bad;
        fs::write(
            &file,
            crypt(&mut serde_json::to_vec(&payload).unwrap(), true).unwrap(),
        )
        .unwrap();
        assert!(Store::load(&file).is_err(), "{invalid}");
    }
}
#[test]
fn upgrade_opus_v7_preserves_pending_attempt_and_other_providers() {
    let tmp = Scratch::new();
    let mut s = Store::default();
    s.add(tmp.dir("Example")).unwrap();
    let mut plan = team::Plan {
        review: "agy".into(),
        ..Default::default()
    };
    let tuning = models::Tuning {
        model: "claude-opus-5-5".into(),
        effort: "xhigh".into(),
    };
    plan.tuning.insert("lead".into(), tuning.clone());
    plan.tuning.insert(
        "review".into(),
        models::Tuning {
            effort: "high".into(),
            ..tuning.clone()
        },
    );
    s.favorite = Some(plan.clone());
    let p = &mut s.projects[0];
    p.begin_run(plan, runs::Kind::Feature, 10).unwrap();
    p.track_terminal(10, "claude", &tuning, false, "lead", 11)
        .unwrap();
    let v7 = tmp.0.join("projetos-v7.dat");
    let mut data = serde_json::to_value(s).unwrap();
    data["projects"][0]["runs"][0]
        .as_object_mut()
        .unwrap()
        .remove("legacy_opus");
    let bytes = crypt(&mut serde_json::to_vec(&data).unwrap(), true).unwrap();
    fs::write(&v7, &bytes).unwrap();
    let s = Store::open_catalog(&tmp.0, || panic!()).unwrap();
    let fav = &s.favorite.as_ref().unwrap().tuning;
    assert_eq!(fav["lead"].model, "claude-opus-5-6");
    assert_eq!(fav["lead"].effort, "xhigh");
    assert_eq!(fav["review"].model, "claude-opus-5-5");
    assert_eq!(s.projects[0].team.plan.tuning["lead"], tuning);
    let current = tmp.0.join(crate::store::CATALOG_FILE);
    let saved = s.projects[0].favorite_snapshot();
    assert_eq!(saved.tuning["lead"].model, "claude-opus-5-6");
    assert_eq!(saved.tuning["review"].model, "claude-opus-5-5");
    let mut abandoned = s.projects[0].clone();
    abandoned
        .progress_run("abandon", &json!({"run":10,"index":0}), 12)
        .unwrap();
    assert_eq!(abandoned.runs[0].steps[0].choice, tuning);
    assert!(!abandoned.runs[0].legacy_opus);
    assert_eq!(abandoned.team.plan, saved);
    s.save(&current).unwrap();
    let mut s = Store::open_catalog(&tmp.0, || panic!()).unwrap();
    s.projects[0]
        .progress_run("interrupt", &json!({"run":10,"index":0}), 12)
        .unwrap();
    s.save(&current).unwrap();
    let s = Store::open_catalog(&tmp.0, || panic!()).unwrap();
    let p = &s.projects[0];
    assert_eq!(p.team.plan.tuning["lead"].model, "claude-opus-5-6");
    assert_eq!(p.runs[0].steps[0].choice, tuning);
    assert_eq!(fs::read(v7).unwrap(), bytes);
}
#[test]
fn opus_backup_only_waits_for_confirmation_and_keeps_original() {
    let tmp = Scratch::new();
    let mut s = Store::default();
    s.add(tmp.dir("Example")).unwrap();
    let mut plan = team::Plan::default();
    plan.tuning.insert(
        "lead".into(),
        models::Tuning {
            model: "claude-opus-5-5".into(),
            effort: "high".into(),
        },
    );
    s.favorite = Some(plan);
    let bytes = crypt(&mut serde_json::to_vec(&s).unwrap(), true).unwrap();
    let backup = tmp.0.join("projetos-v7.bak");
    fs::write(&backup, &bytes).unwrap();
    let target = tmp.0.join(crate::store::CATALOG_FILE);
    assert!(Store::open_catalog(&tmp.0, || false).is_err());
    assert!(!target.exists());
    let upgraded = Store::open_catalog(&tmp.0, || true).unwrap();
    assert_eq!(
        upgraded.favorite.as_ref().unwrap().tuning["lead"].model,
        "claude-opus-5-6"
    );
    assert_eq!(
        Store::open_catalog(&tmp.0, || panic!()).unwrap().favorite,
        upgraded.favorite
    );
    assert_eq!(fs::read(backup).unwrap(), bytes);
    assert!(!tmp.0.join("projetos-v7.dat").exists());
    assert!(!tmp.0.join("projetos-v8.dat").exists());
    assert!(!tmp.0.join("projetos-v8.bak").exists());
    assert!(target.with_extension("bak").exists());
}
#[test]
fn claude_meter_rejects_nonempty_working_folder() {
    let tmp = Scratch::new();
    let p = usage::claude_dir(&tmp.0).unwrap();
    let f = p.join("demo.txt");
    fs::write(&f, b"example").unwrap();
    assert!(usage::claude_dir(&tmp.0).is_err());
    assert_eq!(fs::read(f).unwrap(), b"example");
}
#[test]
fn team_gate_and_v3_migration_preserve_earlier_snapshots() {
    use crate::team::Stage;
    let t = Scratch::new();
    let old = t.0.join("projetos-v2.dat");
    let latest = t.0.join("projetos-v3.dat");
    let mut store = Store::default();
    store.add(t.dir("Demo")).unwrap();
    store.block_codex = true;
    let mut v2 = serde_json::to_value(&store).unwrap();
    v2.as_object_mut().unwrap().remove("chats");
    v2["projects"][0].as_object_mut().unwrap().remove("team");
    let bytes = crypt(&mut serde_json::to_vec(&v2).unwrap(), true).unwrap();
    fs::write(&old, &bytes).unwrap();
    let mut store = Store::load_catalog(&t.0).unwrap();
    let team = &mut store.projects[0].team;
    assert_eq!(team.stage, Stage::Lead);
    assert!(team.change("approve", "").is_err());
    assert!(team.change("lead", "not-an-agent").is_err());
    team.change("advisor", "agy").unwrap();
    for expected in [Stage::Advisor, Stage::Build, Stage::Review, Stage::Decision] {
        team.change("advance", "").unwrap();
        assert_eq!(team.stage, expected)
    }
    team.change("adjust", "").unwrap();
    assert_eq!(team.stage, Stage::Build);
    assert_eq!(team.rounds, 1);
    for step in ["advance", "advance", "approve"] {
        team.change(step, "").unwrap()
    }
    store.save(&latest).unwrap();
    let back = Store::load_catalog(&t.0).unwrap();
    assert!(back.block_codex);
    assert_eq!(back.projects[0].team.stage, Stage::Done);
    assert_eq!(fs::read(old).unwrap(), bytes);
    fs::write(latest, b"bad").unwrap();
    assert!(Store::load_catalog(&t.0).is_err())
}
#[test]
fn report_reader_only_accepts_bounded_local_documents() {
    let tmp = Scratch::new();
    for (name, ok) in [
        ("painel.HTML", true),
        ("Notas.md", true),
        ("data.txt", true),
        ("data.json", false),
        ("app.js", false),
        ("run.exe", false),
    ] {
        let p = tmp.0.join(name);
        fs::write(&p, "Dados").unwrap();
        assert_eq!(report(&p).is_ok(), ok);
    }
    let p = tmp.0.join("grande.md");
    fs::write(&p, [0xff]).unwrap();
    assert!(report(&p).is_err());
    fs::File::create(&p)
        .unwrap()
        .set_len(5 * 1024 * 1024 + 1)
        .unwrap();
    assert!(report(&p).is_err());
}
