use super::*;
use crate::{
    claude, counts,
    store::{self, Store},
    tasks,
    tests::Scratch,
    vault::{fault, open, Fresh, BLOCK, CANCELLED},
};
use serde_json::json;
use std::{collections::BTreeMap, env};

const A: &str = "0198a000-0000-7000-8000-00000000000a";
const B: &str = "0198a000-0000-7000-8000-00000000000b";
const LONG: &str = "resultado-muito-comprido-com-ação-e-coração";

struct Lab {
    temp: Scratch,
    places: Places,
    root: PathBuf,
    vault: Vault,
    code: String,
}
fn old() -> std::time::SystemTime {
    std::time::UNIX_EPOCH + Duration::from_millis(1_730_800_000_123)
}
fn put(file: &Path, data: impl AsRef<[u8]>) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, data).unwrap();
    let f = fs::File::options().write(true).open(file).unwrap();
    f.set_modified(old()).unwrap();
}
impl Lab {
    /// Perfil inventado com as três CLIs, os arquivos do Órbita e iscas que não podem entrar.
    fn new() -> Self {
        let temp = Scratch::new();
        let profile = temp.dir("perfil");
        let own = temp.dir(r"perfil\AppData\Local\OrbitaDesktop");
        let shop = temp.dir("Loja");
        let folder = shop
            .to_string_lossy()
            .replace(|c: char| !c.is_ascii_alphanumeric(), "-");
        let chat = format!(r".claude\projects\{folder}\{A}");
        let row = |id| {
            format!(
                "{}\n",
                json!({"type":"session_meta","payload":{"id":id,"cwd":shop}})
            )
        };
        let day = counts::day(counts::stamp(B).unwrap()).unwrap();
        let day = day.display();
        for (path, data) in [
            (format!("{chat}.jsonl"), row(A)),
            (format!(r"{chat}\subagents\agent-a1.jsonl"), row(A)),
            (format!(r"{chat}\subagents\agent-a1.meta.json"), "{}".into()),
            (
                format!(r"{chat}\tool-results\{}.txt", LONG.repeat(4)),
                "saída com acento: ação".into(),
            ),
            (
                format!(r".codex\sessions\{day}\rollout-x-{B}.jsonl"),
                row(B),
            ),
            (
                format!(r".codex\archived_sessions\rollout-y-{A}.jsonl"),
                row(A),
            ),
            (
                format!(
                    r".gemini\antigravity-cli\brain\{B}\.system_generated\logs\transcript.jsonl"
                ),
                row(B),
            ),
            (
                format!(r".gemini\antigravity-cli\brain\{B}\plano.md"),
                "# Plano".into(),
            ),
            (
                format!(r".gemini\antigravity-cli\conversations\{B}.pb"),
                "\u{1}\u{2}".into(),
            ),
        ] {
            put(&profile.join(path), data);
        }
        for bait in [
            r".claude\.credentials.json".into(),
            r".claude\settings.json".into(),
            r".codex\auth.json".into(),
            r".codex\config.toml".into(),
            r".gemini\oauth_creds.json".into(),
            // Dentro das pastas copiadas: contam como itens fora.
            format!(r"{chat}\tool-results\.env"),
            format!(r"{chat}\tool-results\auth.json"),
            format!(r".claude\projects\{folder}\memory\nota.json"),
            format!(r".claude\projects\{folder}\settings.local.json"),
            r".codex\sessions\config.toml".into(),
            format!(r".gemini\antigravity-cli\brain\{B}\.env.local"),
        ] {
            put(&profile.join(bait), "ISCA-SECRETA");
        }
        let mut store = Store::default();
        store.add(shop.clone()).unwrap();
        let mut raw = json!(store);
        raw["chats"] =
            json!([{"uuid":A,"title":"Antiga","at":1,"project":1,"archived":false,"parent":null}]);
        let store: Store = serde_json::from_value(raw).unwrap();
        store.save(&own.join(store::CATALOG_FILE)).unwrap();
        put(&own.join("projetos-v10.bak"), "cópia do cadastro");
        put(&own.join(r"WebView\cache.dat"), "navegador");
        let root = temp.0.join("cofre");
        let fresh = Fresh::new().unwrap();
        let code = fresh.code().to_owned();
        let vault = fresh.save(&root).unwrap();
        let places = Places {
            profile,
            own,
            skip: vec![],
        };
        Lab {
            temp,
            places,
            root,
            vault,
            code,
        }
    }
    fn run(&self) -> Report {
        run(&self.places, &self.root, &self.vault, &mut |_| true).unwrap()
    }
    fn point(&self) -> String {
        points(&self.root)[0].id.clone()
    }
    fn check(&self) -> Vec<String> {
        let seen = check(&self.root, &self.vault, &self.point(), &mut |_| true).unwrap();
        seen.failed.into_iter().map(|f| f.path).collect()
    }
    fn restore(&self, name: &str) -> Result<Restored, String> {
        restore(
            &self.places,
            &self.root,
            &self.vault,
            &self.point(),
            &self.temp.0.join(name),
            &mut |_| true,
        )
    }
    fn chat(&self) -> PathBuf {
        locate(
            &self.places.profile.join(r".claude\projects"),
            &format!("{A}.jsonl"),
        )
    }
    /// Arquivo cifrado que guarda este conteúdo.
    fn object(&self, data: &[u8]) -> PathBuf {
        object(
            &self.root,
            &self.vault.name(&crate::vault::sum(data).unwrap()).unwrap(),
        )
    }
}
fn locate(dir: &Path, name: &str) -> PathBuf {
    picture(dir)
        .into_keys()
        .find(|p| p.ends_with(name))
        .map(|p| dir.join(p))
        .unwrap()
}
/// Todos os arquivos, com conteúdo, data de alteração e de criação.
fn picture(
    dir: &Path,
) -> BTreeMap<String, (Vec<u8>, std::time::SystemTime, std::time::SystemTime)> {
    fn walk(
        root: &Path,
        dir: &Path,
        out: &mut BTreeMap<String, (Vec<u8>, std::time::SystemTime, std::time::SystemTime)>,
    ) {
        for e in fs::read_dir(dir).unwrap().flatten() {
            let (path, meta) = (e.path(), fs::metadata(e.path()).unwrap());
            if meta.is_dir() {
                walk(root, &path, out);
            } else {
                let name = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .to_owned();
                out.insert(
                    name,
                    (
                        fs::read(&path).unwrap(),
                        meta.modified().unwrap(),
                        meta.created().unwrap(),
                    ),
                );
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

#[test]
fn a_lost_profile_comes_back_whole_and_orbita_opens_a_copy_from_it() {
    let lab = Lab::new();
    let before = picture(&lab.places.profile);
    let report = lab.run();
    assert_eq!(
        picture(&lab.places.profile),
        before,
        "as originais não mudam"
    );
    assert_eq!(
        (report.claude, report.codex, report.agy, report.own),
        (4, 2, 3, 1)
    );
    // .env, auth.json, memory, settings, config.toml, .env.local, projetos-v10.bak e WebView.
    assert_eq!(report.outside, 8);
    assert!(report.failed.is_empty() && report.busy == 0);
    assert!(lab.check().is_empty());

    fs::remove_dir_all(&lab.places.profile).unwrap();
    let done = lab.restore("de volta").unwrap();
    assert_eq!((done.files, done.failed.len(), done.rebuilt), (10, 0, 0));
    let home = lab.temp.0.join("de volta");
    let after = picture(&home);
    assert_eq!(after.len(), 10);
    let long = after
        .keys()
        .map(|n| home.join(n).to_string_lossy().chars().count())
        .max();
    assert!(
        long > Some(260),
        "há um caminho além do limite antigo do Windows: {long:?}"
    );
    for (name, value) in &after {
        assert_eq!(Some(value), before.get(name), "{name}");
        assert!(!value.0.windows(12).any(|w| w == b"ISCA-SECRETA"));
    }

    // A pasta restaurada serve de perfil: mesma lista, e a conversa abre como cópia.
    let store = Store::load_catalog(&home.join(r"AppData\Local\OrbitaDesktop")).unwrap();
    assert_eq!(store.chat_title(1, A), Some("Antiga"));
    let project = store.projects[0].clone();
    for (agent, id) in [("claude", A), ("codex", B), ("agy", B)] {
        assert!(
            counts::resumable(agent, &home, &project.path, id),
            "{agent}"
        );
    }
    assert!(claude::transcript(&home, &project.path, A).is_some());
    let board = tasks::Board::default();
    let agent = store::detect()
        .into_iter()
        .find(|a| a.id == "claude")
        .unwrap();
    let opening = crate::opening::Place {
        store: &store,
        folder: &project.path,
        copy: None,
        board: &board,
        profile: Some(home),
        is_open: &|_, _| false,
        in_use: &|_| false,
    }
    .open(
        &project,
        &agent,
        &json!({"resume":A,"fork":true}),
        String::new(),
    )
    .unwrap();
    assert!(opening
        .args
        .ends_with(&format!("--resume {A} --fork-session")));
    assert!(opening.watch.is_some());
}
#[test]
fn only_known_files_enter_whatever_their_neighbours_are() {
    let p = r".claude\projects\D--Loja";
    let b = r".gemini\antigravity-cli\brain";
    for (path, source) in [
        (format!(r"{p}\{A}.jsonl"), "claude"),
        (format!(r"{p}\agent-a12.jsonl"), "claude"),
        (format!(r"{p}\{A}\subagents\grupo\agent-1.jsonl"), "claude"),
        (format!(r"{p}\{A}\tool-results\pdf-1\page-01.jpg"), "claude"),
        (format!(r"{p}\{A}\subagents\model-calls\1.record"), "claude"),
        (format!(r"{p}\{A}\custom-title.json"), "claude"),
        (format!(r"{p}\{A}\precompact.json"), "claude"),
        (format!(r"{p}\{A}\workflows\a.json"), "claude"),
        (format!(r"{p}\{A}\workflows\scripts\a.js"), "claude"),
        (format!(r"{p}\memory\MEMORY.md"), "claude"),
        (
            r".codex\sessions\2026\11\05\rollout-x.jsonl".into(),
            "codex",
        ),
        (r".codex\archived_sessions\rollout-x.jsonl".into(), "codex"),
        (format!(r"{b}\{A}\task.md.resolved.3"), "agy"),
        (r"AppData\Local\OrbitaBeta\tarefas-v1.dat".into(), "orbita"),
    ] {
        assert_eq!(covered(&path), Some(source), "{path}");
    }
    for path in [
        r".claude\.credentials.json",
        r".claude\settings.json",
        r".claude\history.jsonl",
        r".claude\projects\D--Loja\segredo.jsonl",
        r".claude\projects\D--Loja\memory",
        r".claude\projects\D--Loja\memory\chave.json",
        r".claude\projects\D--Loja\outra\custom-title.json",
        r".claude\projects\D--Loja\custom-title.json",
        r".codex\auth.json",
        r".codex\sessions\auth.json",
        r".codex\sessions\2026\11\05\auth.json",
        r".codex\sessions\2026\11\05\outro.jsonl",
        r".gemini\oauth_creds.json",
        r".gemini\antigravity-cli\settings.json",
        r".gemini\antigravity-cli\brain\solto.md",
        r"AppData\Local\OrbitaDesktop\WebView\a.dat",
        r"AppData\Local\Outro\a.dat",
        r"projeto\leia.md",
        "",
    ] {
        assert_eq!(covered(path), None, "{path}");
    }
    for name in [
        "auth.json",
        ".credentials.json",
        ".env",
        ".env.txt",
        "Settings.json",
        "credentials.json",
        "chave.pem",
    ] {
        assert_eq!(
            covered(&format!(r"{p}\{A}\tool-results\{name}")),
            None,
            "{name}"
        );
        assert_eq!(covered(&format!(r"{b}\{A}\{name}")), None, "{name}");
    }
}
#[test]
fn hostile_paths_in_the_list_stop_the_restore_before_writing() {
    let lab = Lab::new();
    lab.run();
    let good = load(&lab.root, &lab.vault, &lab.point()).unwrap();
    let c = r".claude\projects\x";
    for path in [
        r"..\fora.jsonl".to_owned(),
        r"C:\Windows\a.jsonl".into(),
        format!(r"\{c}\{A}.jsonl"),
        format!(r"{c}\..\..\..\..\{A}.jsonl"),
        format!(r"{c}\.\{A}.jsonl"),
        format!(r"{c}\\{A}.jsonl"),
        format!("{c}/{A}.jsonl"),
        format!(r"{c}\{A}.jsonl:fluxo"),
        format!(r"{c}\{A}.jsonl."),
        format!(r"{c} \{A}.jsonl"),
        format!(r"{c}\{A}\tool-results\NUL.txt"),
        format!(r"{c}\{A}\tool-results\com1.txt"),
        format!("{c}\\{A}\\tool-results\\a\n.txt"),
        r".codex\auth.json".into(),
        r"AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\a.bat".into(),
        // Repetido, só com a caixa das letras diferente.
        good.entries[0].path.to_uppercase(),
    ] {
        let mut bad = good.clone();
        let mut entry = bad.entries[0].clone();
        entry.path = path.clone();
        bad.entries.push(entry);
        bad.made += 1;
        publish(&lab.root, &lab.vault, &bad).unwrap();
        let e = lab.restore("saida").unwrap_err();
        assert!(e.contains("caminho"), "{path}: {e}");
        assert!(!lab.temp.0.join("saida").exists(), "{path}");
        fs::remove_file(point_file(&lab.root, &lab.point())).unwrap();
    }
}
#[test]
fn unchanged_files_are_not_written_again() {
    let lab = Lab::new();
    lab.run();
    let first = picture(&lab.root);
    fs::OpenOptions::new()
        .append(true)
        .open(lab.chat())
        .unwrap()
        .write_all(b"{}\n")
        .unwrap();
    let report = lab.run();
    assert_eq!(report.written, 1);
    assert_eq!(points(&lab.root).len(), 2);
    let now = picture(&lab.root);
    assert_eq!(now.len(), first.len() + 2, "um objeto e um ponto");
    for (name, value) in first {
        assert_eq!(now.get(&name), Some(&value), "{name}");
    }
}
#[test]
fn a_changed_cut_or_missing_object_is_named_and_the_rest_comes_back() {
    for harm in ["byte", "corte", "bloco", "falta"] {
        let lab = Lab::new();
        let data = vec![b'x'; 2 * BLOCK + 9];
        put(&lab.chat(), &data);
        lab.run();
        let file = lab.object(&data);
        let mut raw = fs::read(&file).unwrap();
        match harm {
            "byte" => raw[BLOCK / 2] ^= 1,
            "corte" => raw.truncate(raw.len() - 1),
            _ => raw.truncate(raw.len() - 9 - 16),
        }
        fs::remove_file(&file).unwrap();
        if harm != "falta" {
            fs::write(&file, raw).unwrap();
        }
        let failed = lab.check();
        assert_eq!(failed.len(), 1, "{harm}");
        assert!(failed[0].ends_with(&format!("{A}.jsonl")), "{harm}");
        let done = lab.restore("volta").unwrap();
        assert_eq!((done.files, done.failed.len()), (9, 1), "{harm}");
        let home = lab.temp.0.join("volta");
        assert!(!home.join(&failed[0]).exists(), "{harm}: nada pela metade");
        // Com a original ainda no PC, o próximo backup conserta o objeto.
        assert_eq!(lab.run().written, 1, "{harm}");
        assert!(lab.check().is_empty(), "{harm}");
    }
}
#[test]
fn a_damaged_point_is_refused_and_the_older_one_still_opens() {
    let lab = Lab::new();
    lab.run();
    let first = lab.point();
    lab.run();
    let file = point_file(&lab.root, &lab.point());
    let mut raw = fs::read(&file).unwrap();
    let last = raw.len() - 1;
    raw[last] ^= 1;
    fs::write(&file, raw).unwrap();
    assert!(check(&lab.root, &lab.vault, &lab.point(), &mut |_| true).is_err());
    assert!(lab.restore("volta").is_err());
    assert!(check(&lab.root, &lab.vault, &first, &mut |_| true)
        .unwrap()
        .failed
        .is_empty());
    // Trocar o nome não faz um ponto antigo passar por novo.
    fs::copy(point_file(&lab.root, &first), &file).unwrap();
    assert!(lab.restore("volta").is_err());
    for id in [r"..\cofre", "", "a.ponto"] {
        assert!(load(&lab.root, &lab.vault, id).is_err());
    }
}
#[test]
fn a_file_growing_during_the_copy_is_kept_up_to_a_whole_line() {
    let lab = Lab::new();
    let chat = lab.chat();
    let line = format!("{}\n", json!({"type":"user","text":"x".repeat(5000)}));
    put(&chat, line.repeat(500) + "{\"pela metade");
    let mut grown = 0;
    let report = run(&lab.places, &lab.root, &lab.vault, &mut |s| {
        if s.stage == "copy" && grown < 40 {
            grown += 1;
            fs::OpenOptions::new()
                .append(true)
                .open(&chat)
                .unwrap()
                .write_all(b" ainda\"}\n{\"nova")
                .unwrap();
        }
        true
    })
    .unwrap();
    assert_eq!(report.busy, 1);
    assert!(lab.check().is_empty());
    lab.restore("volta").unwrap();
    let kept = fs::read(locate(&lab.temp.0.join("volta"), &format!("{A}.jsonl"))).unwrap();
    assert!(kept.ends_with(b"\n") && kept.len() >= line.len() * 500);
    assert!(fs::read(&chat).unwrap().starts_with(&kept));
    for row in kept
        .split(|b| *b == b'\n')
        .filter(|r| !r.is_empty())
        .take(500)
    {
        serde_json::from_slice::<serde_json::Value>(row).unwrap();
    }
}
#[test]
fn a_file_open_for_writing_is_read_and_a_locked_one_is_named() {
    use std::os::windows::fs::OpenOptionsExt;
    let lab = Lab::new();
    let mut open = fs::OpenOptions::new()
        .append(true)
        .open(lab.chat())
        .unwrap();
    open.write_all(b"{}\n").unwrap();
    assert!(lab.run().failed.is_empty());
    drop(open);
    let _held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(lab.chat())
        .unwrap();
    let report = lab.run();
    assert_eq!(report.failed.len(), 1);
    assert!(report.failed[0].path.ends_with(&format!("{A}.jsonl")));
    assert_eq!(report.claude, 3);
}
#[test]
fn links_are_not_followed() {
    let lab = Lab::new();
    let outside = lab.temp.dir("fora");
    put(&outside.join(format!("{A}.jsonl")), "FORA");
    let link = |at: &Path| {
        let done = std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(at)
            .arg(&outside)
            .output()
            .unwrap();
        assert!(done.status.success());
    };
    link(&lab.places.profile.join(r".claude\projects\atalho"));
    let archived = lab.places.profile.join(r".codex\archived_sessions");
    fs::remove_dir_all(&archived).unwrap();
    link(&archived);
    let report = lab.run();
    assert_eq!((report.claude, report.codex, report.links), (4, 1, 2));
    // Um destino que passa por um atalho também é recusado.
    link(&lab.temp.0.join("porta"));
    assert!(destination(&lab.places, &lab.temp.0.join("porta")).is_err());
    assert!(restore(
        &lab.places,
        &lab.root,
        &lab.vault,
        &lab.point(),
        &lab.temp.0.join(r"porta\nova"),
        &mut |_| true
    )
    .is_err());
}
#[test]
fn stopping_at_any_moment_keeps_the_last_good_point() {
    let lab = Lab::new();
    lab.run();
    let good = lab.point();
    put(&lab.chat(), vec![b'y'; 2 * BLOCK]);
    let mut steps = 0;
    run(&lab.places, &lab.root, &lab.vault, &mut |_| {
        steps += 1;
        true
    })
    .unwrap();
    assert!(steps > 10);
    for n in 0..steps {
        // Um conteúdo novo a cada volta, para sempre haver o que gravar.
        put(&lab.chat(), vec![b'a' + (n % 25) as u8; 2 * BLOCK]);
        let before = points(&lab.root).len();
        let mut left = n;
        let e = run(&lab.places, &lab.root, &lab.vault, &mut |_| {
            left -= 1;
            left >= 0
        })
        .unwrap_err();
        assert_eq!(e, CANCELLED);
        assert_eq!(points(&lab.root).len(), before, "passo {n}");
        assert!(
            !picture(&lab.root).keys().any(|p| p.ends_with(PART)),
            "passo {n}"
        );
    }
    assert!(check(&lab.root, &lab.vault, &good, &mut |_| true)
        .unwrap()
        .failed
        .is_empty());
}
#[test]
fn killing_the_app_midway_keeps_the_last_good_point() {
    // O processo filho entra por aqui e morre no passo pedido.
    if let Some(stop) = env::var_os("ORBITA_TEST_BACKUP_STOP") {
        let base = PathBuf::from(env::var_os("ORBITA_TEST_BACKUP_BASE").unwrap());
        let profile = base.join("perfil");
        let places = Places {
            own: profile.join(r"AppData\Local\OrbitaDesktop"),
            profile,
            skip: vec![],
        };
        let mut left: i32 = stop.to_str().unwrap().parse().unwrap();
        let vault = open(&base.join("cofre"), None).unwrap();
        let _ = run(&places, &base.join("cofre"), &vault, &mut |_| {
            left -= 1;
            if left < 0 {
                std::process::exit(78);
            }
            true
        });
        std::process::exit(0);
    }
    let lab = Lab::new();
    lab.run();
    let good = lab.point();
    let mut killed = 0;
    for stop in [2, 8, 11, 14, 17, 20, 23, 26, 29] {
        put(&lab.chat(), vec![b'a' + stop as u8; 3 * BLOCK]);
        let child = std::process::Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "backup::tests::killing_the_app_midway_keeps_the_last_good_point",
            ])
            .env("ORBITA_TEST_BACKUP_STOP", stop.to_string())
            .env("ORBITA_TEST_BACKUP_BASE", &lab.temp.0)
            .output()
            .unwrap();
        if child.status.code() == Some(78) {
            killed += 1;
        }
        for p in points(&lab.root) {
            let seen = check(&lab.root, &lab.vault, &p.id, &mut |_| true).unwrap();
            assert!(seen.failed.is_empty(), "parada {stop}");
        }
    }
    assert!(killed >= 5, "{killed}");
    assert!(points(&lab.root).iter().any(|p| p.id == good));
    lab.run();
    assert!(lab.check().is_empty());
}
#[test]
fn a_full_disk_is_explained_and_keeps_the_last_good_point() {
    let lab = Lab::new();
    lab.run();
    put(&lab.chat(), vec![b'z'; 3 * BLOCK]);
    // Sem espaço antes de começar: nada é gravado.
    let before = picture(&lab.root);
    fault::FREE.set(Some(1000));
    let e = run(&lab.places, &lab.root, &lab.vault, &mut |_| true).unwrap_err();
    assert!(e.contains("espaço"), "{e}");
    assert_eq!(picture(&lab.root), before);
    fault::FREE.set(None);
    // O disco enche no meio, por causa de outro programa.
    for room in [0, 100, BLOCK as u64 * 2, BLOCK as u64 * 3 + 200] {
        fault::ROOM.set(Some(room));
        let e = run(&lab.places, &lab.root, &lab.vault, &mut |_| true).unwrap_err();
        assert!(e.contains("Disco cheio"), "{e}");
        assert_eq!(points(&lab.root).len(), 1);
    }
    fault::ROOM.set(Some(100));
    assert!(lab.restore("volta").unwrap_err().contains("Disco cheio"));
    fault::ROOM.set(None);
    assert!(lab.check().is_empty());
    lab.run();
    assert_eq!(points(&lab.root).len(), 2);
    assert!(lab.check().is_empty());
}
#[test]
fn another_windows_needs_the_code_and_gets_a_catalog_it_can_open() {
    let lab = Lab::new();
    lab.run();
    let raw = fs::read(lab.places.own.join(store::CATALOG_FILE)).unwrap();
    fault::NO_DPAPI.set(true);
    assert_eq!(
        open(&lab.root, None).err(),
        Some(crate::vault::Refusal::NeedsCode)
    );
    let vault = open(&lab.root, Some(&lab.code)).unwrap();
    let home = lab.temp.0.join("PC novo");
    let done = restore(
        &lab.places,
        &lab.root,
        &vault,
        &lab.point(),
        &home,
        &mut |_| true,
    )
    .unwrap();
    fault::NO_DPAPI.set(false);
    assert_eq!((done.files, done.rebuilt), (10, 1));
    let own = home.join(r"AppData\Local\OrbitaDesktop");
    assert_ne!(fs::read(own.join(store::CATALOG_FILE)).unwrap(), raw);
    assert_eq!(
        Store::load_catalog(&own).unwrap().chat_title(1, A),
        Some("Antiga")
    );
}
#[test]
fn restore_only_goes_to_a_new_or_empty_folder_away_from_the_originals() {
    let lab = Lab::new();
    lab.run();
    let p = &lab.places.profile;
    for bad in [
        p.join(".claude"),
        p.join(r".claude\projects"),
        p.join(r".CODEX\sessions\nova"),
        p.join(".gemini"),
        lab.places.own.join("nova"),
        p.clone(),
        lab.root.clone(),
        lab.root.join("nova"),
        lab.temp.0.join(r"perfil\..\nova"),
        lab.temp.0.join(r"falta\nova"),
        lab.temp.0.join("nova."),
        PathBuf::from("nova"),
        PathBuf::from(r"\\servidor\pasta"),
        PathBuf::from(""),
    ] {
        let before = picture(&lab.temp.0);
        let go = restore(
            &lab.places,
            &lab.root,
            &lab.vault,
            &lab.point(),
            &bad,
            &mut |_| true,
        );
        assert!(go.is_err(), "{}", bad.display());
        assert_eq!(picture(&lab.temp.0), before);
    }
    // Vazia pode, ocupada não.
    let dir = lab.temp.dir("vazia");
    assert!(lab.restore("vazia").is_ok());
    assert!(lab.restore("vazia").unwrap_err().contains("vazia"));
    assert!(dir.join(".claude").is_dir());
}
#[test]
fn the_vault_never_lives_inside_what_it_copies() {
    let lab = Lab::new();
    let p = &lab.places.profile;
    for bad in [
        p.join(".claude"),
        p.join(r".codex\sessions"),
        p.join(".GEMINI"),
        lab.places.own.clone(),
        lab.root.join("objetos"),
        p.join("falta"),
        PathBuf::from(r"C:rel"),
    ] {
        assert!(destination(&lab.places, &bad).is_err(), "{}", bad.display());
    }
    let disk = lab.temp.dir("disco");
    assert_eq!(
        destination(&lab.places, &disk).unwrap(),
        disk.join(scope::FOLDER)
    );
    // Quem aponta para um cofre que já existe, ou para a pasta acima dele, continua nele.
    assert_eq!(destination(&lab.places, &lab.root).unwrap(), lab.root);
    Fresh::new()
        .unwrap()
        .save(&disk.join(scope::FOLDER))
        .unwrap();
    assert_eq!(
        destination(&lab.places, &disk).unwrap(),
        disk.join(scope::FOLDER)
    );
}
#[test]
fn an_empty_or_skipped_source_is_said_and_nothing_at_all_makes_no_point() {
    let mut lab = Lab::new();
    lab.places.skip = vec!["codex"];
    fs::remove_dir_all(lab.places.profile.join(".gemini")).unwrap();
    let report = lab.run();
    assert_eq!((report.codex, report.agy), (0, 0));
    assert_eq!(report.absent, ["codex", "agy"]);
    fs::remove_dir_all(lab.places.profile.join(".claude")).unwrap();
    fs::remove_dir_all(&lab.places.own).unwrap();
    assert!(run(&lab.places, &lab.root, &lab.vault, &mut |_| true).is_err());
    assert_eq!(points(&lab.root).len(), 1);
}
#[test]
fn two_backups_never_write_to_the_same_vault_together() {
    let lab = Lab::new();
    let mut tried = false;
    run(&lab.places, &lab.root, &lab.vault, &mut |_| {
        if !std::mem::replace(&mut tried, true) {
            let e = run(&lab.places, &lab.root, &lab.vault, &mut |_| true).unwrap_err();
            assert!(e.contains("outra janela"), "{e}");
        }
        true
    })
    .unwrap();
    lab.run();
}
#[test]
fn cancelling_a_restore_leaves_only_whole_files() {
    let lab = Lab::new();
    lab.run();
    let before = picture(&lab.places.profile);
    let mut left = 9;
    let dir = lab.temp.0.join("parou");
    let e = restore(
        &lab.places,
        &lab.root,
        &lab.vault,
        &lab.point(),
        &dir,
        &mut |_| {
            left -= 1;
            left > 0
        },
    )
    .unwrap_err();
    assert_eq!(e, CANCELLED);
    let made = picture(&dir);
    assert!(!made.is_empty() && made.len() < 10);
    for (name, value) in made {
        assert_eq!(before.get(&name), Some(&value));
    }
}
