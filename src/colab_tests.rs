//! A vida da placa com processos de verdade e um Python de mentira (tests/app/colab_falso.rs).
use super::*;
use crate::{colab_watch, tests::Scratch};
use std::{path::PathBuf, process::Command, sync::OnceLock};

fn fake() -> &'static Path {
    static EXE: OnceLock<PathBuf> = OnceLock::new();
    EXE.get_or_init(|| {
        let source = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/app/colab_falso.rs");
        // Fica ao lado das pastas de teste e é reaproveitado, em vez de sobrar um por rodada.
        let exe = Scratch::new().0.with_file_name("colab_falso.exe");
        let built = Command::new("rustc")
            .args(["--edition", "2021", "-o"])
            .arg(&exe)
            .arg(source)
            .output();
        assert!(
            built.unwrap().status.success(),
            "o Python de mentira não compilou"
        );
        exe
    })
}
struct Lab {
    app: Colab,
    dir: PathBuf,
    scratch: Scratch,
    data: PathBuf,
}
fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}
fn quick() -> Pace {
    Pace {
        poll: ms(20),
        again: ms(150),
        insist: ms(20_000),
        price: ms(20),
        health: ms(60),
        answer: ms(6000),
        setup: ms(20_000),
        back: ms(150),
    }
}
fn ctx(scratch: &Scratch, pace: Pace) -> Ctx {
    let data = scratch.0.join("dados");
    let dir = scratch.0.join("lab");
    let vars = vec![("COLAB_FALSO".to_owned(), dir.to_string_lossy().into_owned())];
    let test = std::env::current_exe().unwrap();
    Ctx {
        tools: Tools {
            dir: data.join("Colab"),
            roots: vec![scratch.0.join("Python")],
            vars: vars.clone(),
        },
        slot: format!(
            r"Local\OrbitaTest_colab_{}",
            scratch.0.file_name().unwrap().to_string_lossy()
        ),
        pace,
        launcher: Some(Launcher {
            exe: test,
            before: [
                "colab::tests::child_watcher",
                "--exact",
                "--nocapture",
                "--test-threads=1",
                "--",
            ]
            .map(Into::into)
            .into(),
            vars: [vars, vec![("ORBITA_TEST_VIGIA".into(), "1".into())]].concat(),
        }),
        view: Mutex::default(),
        stop: AtomicBool::new(false),
        relink: AtomicBool::new(false),
        forgot: AtomicBool::new(false),
        tell: Box::new(|_| {}),
    }
}
impl Lab {
    fn new(scene: &str) -> Self {
        Self::paced(scene, quick())
    }
    fn paced(scene: &str, pace: Pace) -> Self {
        let scratch = Scratch::new();
        let python = scratch.dir(r"Python\Python313");
        fs::copy(fake(), python.join("python.exe")).unwrap();
        let dir = scratch.dir("lab");
        fs::write(dir.join("cenario.txt"), scene).unwrap();
        let data = scratch.dir("dados");
        let app = Colab::with(ctx(&scratch, pace));
        Self {
            app,
            dir,
            scratch,
            data,
        }
    }
    /// Já instalado e com login, sem passar pelas telas.
    fn ready(scene: &str) -> Self {
        let lab = Self::new(scene);
        fs::write(lab.dir.join("login"), "sim").unwrap();
        lab.app.ctx.tools.install().unwrap();
        lab
    }
    fn send(&mut self, op: &str, extra: Value) {
        if matches!(op, "check" | "install" | "logout" | "quote") {
            self.until("livre", |v| v.busy.is_empty());
        }
        self.app.command(op, &extra).unwrap();
    }
    fn until(&self, what: &str, ok: impl Fn(&View) -> bool) -> View {
        let end = Instant::now() + ms(25_000);
        loop {
            let v = self.app.ctx.look().clone();
            if ok(&v) {
                return v;
            }
            let shown = serde_json::to_string(&v).unwrap();
            assert!(
                Instant::now() < end,
                "esperava {what}: {shown}\n{}",
                self.log()
            );
            std::thread::sleep(ms(10));
        }
    }
    fn phase(&self, phase: &'static str) -> View {
        self.until(phase, |v| v.card.as_ref().is_some_and(|c| c.phase == phase))
    }
    fn over(&self) -> View {
        self.until("sem placa", |v| v.card.is_none())
    }
    fn on(&mut self, gpu: &str, insist: bool) {
        self.send("quote", json!({"gpu":gpu,"minutes":30,"model":"auto"}));
        let id = self.until("valor", |v| v.quote.is_some()).quote.unwrap().id;
        self.send("on", json!({"quote":id,"insist":insist}));
    }
    fn log(&self) -> String {
        fs::read_to_string(self.dir.join("registro.log")).unwrap_or_default()
    }
    fn count(&self, command: &str) -> usize {
        self.log()
            .lines()
            .filter(|l| l.split(' ').next() == Some(command))
            .count()
    }
    fn machine(&self) -> bool {
        self.dir.join("maquina.txt").exists()
    }
    fn record(&self) -> Option<Card> {
        Card::read(&self.app.ctx.tools.dir).unwrap()
    }
    fn scene(&self, text: &str) {
        fs::write(self.dir.join("cenario.txt"), text).unwrap();
    }
}
fn error(v: &View) -> &str {
    v.error.as_deref().unwrap_or_default()
}

impl Drop for Lab {
    fn drop(&mut self) {
        // O vigia e as linhas do app largam a pasta quando o registro some.
        self.app.ctx.stop.store(true, SeqCst);
        let _ = fs::remove_file(Card::file(&self.app.ctx.tools.dir));
        let end = Instant::now() + ms(5000);
        while fs::remove_dir_all(&self.scratch.0).is_err() && Instant::now() < end {
            if !self.scratch.0.exists() {
                break;
            }
            std::thread::sleep(ms(50));
        }
    }
}
/// Não é um teste: é o vigia, aberto como processo pelos outros testes.
#[test]
fn child_watcher() {
    if std::env::var_os("ORBITA_TEST_VIGIA").is_none() {
        return;
    }
    let args: Vec<String> = std::env::args().collect();
    let at = args
        .iter()
        .position(|a| a == "--orbita-colab-vigia")
        .unwrap();
    let tools = Tools {
        dir: args[at + 2].clone().into(),
        roots: vec![],
        vars: vec![],
    };
    let rounds = colab_watch::Rounds {
        tick: ms(50),
        grace: 1500,
        retry: ms(50),
        most: ms(60_000),
    };
    let told = tools.dir.join("avisou.txt");
    colab_watch::watch(
        args[at + 1].parse().unwrap(),
        &tools,
        &args[at + 3],
        &rounds,
        |text| fs::write(&told, text).unwrap(),
    );
}
/// Outro: um Órbita que liga a placa e morre sem avisar ninguém.
#[test]
fn child_app_that_dies() {
    let Some(root) = std::env::var_os("ORBITA_TEST_COLAB_MORRE") else {
        return;
    };
    let scratch = std::mem::ManuallyDrop::new(Scratch(root.into()));
    let mut app = Colab::with(ctx(&scratch, quick()));
    app.command("quote", &json!({"gpu":"L4","minutes":30,"model":"auto"}))
        .unwrap();
    let phase = std::env::var("ORBITA_TEST_COLAB_FASE").unwrap();
    let end = Instant::now() + ms(20_000);
    let mut asked = false;
    while Instant::now() < end {
        let v = app.ctx.look().clone();
        if let (Some(q), false) = (&v.quote, asked) {
            asked = true;
            app.command("on", &json!({"quote":q.id})).unwrap();
        }
        let there = scratch.0.join(r"lab\pedidos").exists();
        if v.card.is_some_and(|c| c.phase == phase) && (phase != "asking" || there) {
            std::process::exit(77);
        }
        std::thread::sleep(ms(5));
    }
}

#[test]
fn install_asks_for_python_and_uses_only_its_own_folder() {
    let mut lab = Lab::new("");
    fs::remove_dir_all(lab.scratch.0.join("Python")).unwrap();
    lab.send("check", json!({}));
    let v = lab.until("conferido", |v| v.checked && v.busy.is_empty());
    assert!(!v.python && !v.installed && !v.signed);
    lab.send("install", json!({}));
    let v = lab.until("erro", |v| v.error.is_some());
    assert!(error(&v).contains("Python 3.12"));
    // O 3.11 não serve, e a preferência é do que foi ensaiado.
    for name in ["Python311", "Python314", "Python313"] {
        let dir = lab.scratch.dir(&format!(r"Python\{name}"));
        fs::copy(fake(), dir.join("python.exe")).unwrap();
    }
    let found = lab.app.ctx.tools.find_python().unwrap();
    assert!(found.to_string_lossy().contains("Python313"));
    lab.scene("pip=falha");
    lab.until("livre", |v| v.busy.is_empty());
    lab.send("install", json!({}));
    let v = lab.until("falha", |v| v.busy.is_empty() && v.error.is_some());
    assert!(error(&v).contains("baixar") && !v.installed);
    assert!(
        !lab.app.ctx.tools.installed(),
        "ambiente pela metade não conta"
    );
    lab.scene("");
    lab.send("install", json!({}));
    lab.until("instalado", |v| v.installed && v.busy.is_empty());
    let log = lab.log();
    let pip = log.lines().rfind(|l| l.starts_with("pip")).unwrap();
    for part in [
        "--isolated",
        "--only-binary :all:",
        "https://pypi.org/simple",
        PACKAGE,
    ] {
        assert!(pip.contains(part), "{pip}");
    }
    assert!(lab.app.ctx.tools.python().starts_with(&lab.data));
}
use crate::colab_tools::PACKAGE;

#[test]
fn login_goes_through_the_terminal_and_is_never_written() {
    let mut lab = Lab::ready("");
    fs::remove_file(lab.dir.join("login")).unwrap();
    lab.send("check", json!({}));
    assert!(
        !lab.until("conferido", |v| v.checked && v.busy.is_empty())
            .signed
    );
    lab.send("login", json!({}));
    lab.send("login_input", json!({"data":"4/SEGREDO-DE-MENTIRA\r"}));
    let end = Instant::now() + ms(15_000);
    while !lab.dir.join("login").exists() {
        assert!(Instant::now() < end, "{}", lab.log());
        std::thread::sleep(ms(10));
    }
    let id = lab.app.login.as_ref().unwrap().0;
    // O aviso do fim de um terminal antigo não mexe no atual.
    assert!(lab.app.event(Event::LoginEnd(id + 9)).is_none());
    assert_eq!(lab.app.event(Event::LoginEnd(id)).unwrap()["done"], true);
    lab.until("entrou", |v| v.signed);
    fn all(dir: &Path, seen: &mut Vec<u8>) {
        for item in fs::read_dir(dir).unwrap().flatten() {
            if item.path().is_dir() {
                all(&item.path(), seen);
            } else if item.path().extension().is_none_or(|e| e != "exe") {
                seen.extend(fs::read(item.path()).unwrap());
            }
        }
    }
    let mut seen = Vec::new();
    all(&lab.scratch.0, &mut seen);
    assert!(
        !seen.windows(7).any(|w| w == b"SEGREDO"),
        "o código ficou em arquivo"
    );
    assert!(!lab.app.view().to_string().contains("SEGREDO"));
    lab.send("logout", json!({}));
    lab.until("saiu", |v| !v.signed && v.busy.is_empty());
}

#[test]
fn quote_shows_balance_price_and_most_and_refuses_what_does_not_fit() {
    let mut lab = Lab::ready("saldo=1.0");
    lab.send("quote", json!({"gpu":"L4","minutes":120,"model":"auto"}));
    let q = lab.until("valor", |v| v.quote.is_some()).quote.unwrap();
    assert_eq!((q.left, q.price, q.known), (1.0, 2.73, true));
    assert!((q.most - 5.46).abs() < 1e-9);
    let e = lab.app.command("on", &json!({"quote":q.id})).unwrap_err();
    assert!(e.contains("saldo é de 1,00"), "{e}");
    assert!(lab.app.command("on", &json!({"quote":q.id + 1})).is_err());
    assert!(lab.app.command("on", &json!({})).is_err());
    lab.until("livre", |v| v.busy.is_empty());
    lab.send("quote", json!({"gpu":"G4","minutes":60,"model":"auto"}));
    let q = lab
        .until("teto", |v| v.quote.as_ref().is_some_and(|q| q.gpu == "G4"))
        .quote
        .unwrap();
    assert!(!q.known && q.price == CEILING && q.most == CEILING);
    for bad in [
        json!({"gpu":"T4","minutes":30,"model":"auto"}),
        json!({"gpu":"L4","minutes":500,"model":"auto"}),
        json!({"gpu":"L4","minutes":30,"model":"x -c y"}),
    ] {
        assert!(lab.app.command("quote", &bad).is_err());
    }
    assert_eq!(lab.count("ligar"), 0, "olhar o preço não liga nada");
}

#[test]
fn balance_that_vanished_before_the_request_turns_nothing_on() {
    let mut lab = Lab::ready("");
    lab.send("quote", json!({"gpu":"L4","minutes":30,"model":"auto"}));
    let id = lab.until("valor", |v| v.quote.is_some()).quote.unwrap().id;
    lab.scene("saldo=0.2");
    lab.send("on", json!({"quote":id}));
    let v = lab.over();
    assert!(error(&v).contains("saldo"), "{}", error(&v));
    assert_eq!((lab.count("ligar"), lab.record()), (0, None));
}

#[test]
fn no_room_says_so_insists_only_if_asked_and_can_be_cancelled() {
    let mut lab = Lab::ready("vaga=nunca");
    lab.on("A100", false);
    let v = lab.over();
    assert!(v.full && error(&v).contains("Sem vaga"));
    assert_eq!(lab.count("ligar"), 2, "a A100 é pedida nos dois formatos");
    assert_eq!(lab.record(), None);
    // O valor visto continua valendo para insistir.
    let quote = v.quote.unwrap().id;
    lab.send("on", json!({"quote":quote,"insist":true}));
    let end = Instant::now() + ms(15_000);
    while lab.count("ligar") < 6 {
        assert!(Instant::now() < end, "{}", lab.log());
        std::thread::sleep(ms(10));
    }
    assert!(lab.app.ctx.look().card.as_ref().unwrap().until > runs::now());
    lab.send("off", json!({}));
    let v = lab.over();
    assert!(v.error.is_none() && !lab.machine() && lab.record().is_none());
    let asked = lab.count("ligar");
    std::thread::sleep(ms(400));
    assert_eq!(lab.count("ligar"), asked, "cancelar para de pedir");
    // Encontra na terceira rodada.
    fs::remove_file(lab.dir.join("pedidos")).unwrap();
    lab.scene("vaga=3");
    lab.on("L4", true);
    lab.phase("ready");
    lab.send("off", json!({}));
    lab.over();
}

#[test]
fn price_above_the_shown_or_wrong_card_goes_back() {
    let mut lab = Lab::ready("preco=3.10");
    lab.on("L4", false);
    let v = lab.over();
    assert!(
        error(&v).contains("3,10") && error(&v).contains("2,73"),
        "{}",
        error(&v)
    );
    assert!(!lab.machine() && lab.record().is_none());
    assert_eq!(lab.count("iniciar"), 0);
    // O novo preço passa a ser o mostrado.
    lab.send("quote", json!({"gpu":"L4","minutes":60,"model":"auto"}));
    let q = lab.until("valor", |v| v.quote.is_some()).quote.unwrap();
    assert_eq!(q.price, 3.10);
    lab.scene("veio=T4");
    lab.until("livre", |v| v.busy.is_empty());
    lab.on("L4", false);
    assert!(error(&lab.over()).contains("diferente") && !lab.machine());
    lab.scene("preco=0.0");
    lab.on("L4", false);
    assert!(error(&lab.over()).contains("não informou o preço") && !lab.machine());
}

#[test]
fn failures_while_preparing_always_give_the_card_back() {
    for (scene, text) in [
        ("falha=download", "baixar o modelo"),
        ("falha=motor_sem_placa", "usar a placa"),
        ("falha=<script>", "fechou antes"),
        ("tunel=fechado", "não abriu"),
        ("erro_iniciar=rede", "Sem conexão"),
        ("erro_fase=lixo", "não reconhece"),
    ] {
        let mut lab = Lab::ready(scene);
        lab.on("L4", false);
        let v = lab.over();
        assert!(error(&v).contains(text), "{scene}: {}", error(&v));
        assert!(!lab.machine() && lab.record().is_none(), "{scene}");
        assert!(v.notice.unwrap().contains("devolvida"), "{scene}");
    }
}

#[test]
fn ready_opens_codex_on_the_local_port_and_nowhere_else() {
    let mut lab = Lab::ready("");
    let ask = json!({"edit":true,"colab":true});
    assert!(lab.app.opening("codex", &ask).is_err());
    lab.on("L4", false);
    let card = lab.phase("ready").card.unwrap();
    assert_eq!((card.model, card.context), (Some("gpt-oss-20b"), 131_072));
    let o = lab.app.opening("codex", &ask).unwrap();
    assert_eq!(
        o.args,
        format!(" -m gpt-oss-20b -c model_provider=colab -c model_providers.colab.name=Colab -c model_providers.colab.base_url=http://127.0.0.1:{}/v1 -c model_providers.colab.wire_api=responses -c model_context_window=131072", card.port)
    );
    assert_eq!(
        (o.card, o.label.as_str()),
        (card.name, "Codex · gpt-oss-20b no Colab")
    );
    assert!(healthy(card.port));
    // O pedido passa pela trava de sempre.
    let board = crate::tasks::Board::default();
    crate::opening::gate(&board, "codex", &format!("-s read-only{}", o.args)).unwrap();
    for bad in [
        json!({"picker":true}),
        json!({"resume":"x"}),
        json!({"link":1}),
        json!({"role":"lead"}),
        json!({"task":true}),
    ] {
        assert!(lab.app.opening("codex", &bad).is_err(), "{bad}");
    }
    assert!(lab.app.opening("claude", &ask).is_err());
    assert!(
        lab.app.command("logout", &json!({})).is_err(),
        "com placa ligada não sai"
    );
    assert!(lab
        .app
        .command("quote", &json!({"gpu":"L4","minutes":30,"model":"auto"}))
        .is_err());
    lab.send("off", json!({}));
    let v = lab.over();
    assert!(v.notice.unwrap().contains("devolvida") && v.error.is_none());
    assert!(!lab.machine() && !healthy(card.port));
}

#[test]
fn dropped_tunnel_comes_back_on_the_same_port_or_waits_for_the_person() {
    let mut lab = Lab::ready("");
    lab.on("L4", false);
    let port = lab.phase("ready").card.unwrap().port;
    fs::write(lab.dir.join("derruba"), "").unwrap();
    let end = Instant::now() + ms(15_000);
    while lab.count("tunel") < 2 {
        assert!(Instant::now() < end);
        std::thread::sleep(ms(5));
    }
    assert_eq!(lab.phase("ready").card.unwrap().port, port);
    assert!(lab
        .log()
        .lines()
        .any(|l| l.starts_with("tunel") && l.ends_with("forcar")));
    lab.scene("tunel=so-o-primeiro");
    fs::write(lab.dir.join("derruba"), "").unwrap();
    lab.phase("dropped");
    assert!(
        lab.machine(),
        "sem ligação, a placa segue até a pessoa decidir"
    );
    assert!(lab.app.opening("codex", &json!({})).is_err());
    lab.scene("");
    lab.send("relink", json!({}));
    assert_eq!(lab.phase("ready").card.unwrap().port, port);
    // O Google desligou por conta própria.
    fs::remove_file(lab.dir.join("maquina.txt")).unwrap();
    assert!(error(&lab.over()).contains("O Google desligou"));
}

#[test]
fn time_limit_gives_back_alone() {
    let mut lab = Lab::ready("");
    lab.on("L4", false);
    lab.phase("ready");
    let mut card = lab.record().unwrap();
    assert_eq!(card.deadline - card.since, 30 * 60_000);
    lab.send("off", json!({}));
    lab.over();
    // O mesmo laço, com o prazo já vencido.
    card.name = "orbita-prazo".into();
    fs::write(
        lab.dir.join("maquina.txt"),
        format!("orbita-prazo {} L4", card.point),
    )
    .unwrap();
    card.deadline = runs::now() + 700;
    card.save(&lab.app.ctx.tools.dir).unwrap();
    let ctx = lab.app.ctx.clone();
    ctx.card(|c| c.phase = "ready");
    let port = free_port().unwrap();
    let link = ctx.link(&card, port, false).unwrap().unwrap();
    ctx.card(|c| c.port = port);
    let mut keeper = ctx.keeper();
    let end = ctx.mind(&mut card, link, &mut keeper).unwrap_err();
    assert!(end.contains("acabou") && runs::now() >= card.deadline);
    ctx.hand_back(&mut card, Some(end));
    assert!(!lab.machine() && lab.record().is_none());
}

#[test]
fn watcher_gives_back_when_the_app_hangs_past_the_limit() {
    let lab = Lab::ready("");
    let ctx = &lab.app.ctx;
    let card = Card {
        name: "orbita-travada".into(),
        point: "gpu-falsa-1".into(),
        since: 1,
        deadline: runs::now(),
        ..Card::default()
    };
    fs::write(lab.dir.join("maquina.txt"), "orbita-travada gpu-falsa-1 L4").unwrap();
    card.save(&ctx.tools.dir).unwrap();
    let mut child = ctx.keeper().unwrap();
    child.wait().unwrap();
    assert!(!lab.machine() && lab.record().is_none());
}

#[test]
fn app_that_dies_leaves_the_watcher_to_give_back() {
    for phase in ["ready", "downloading", "asking"] {
        let scene = if phase == "asking" { "demora=700" } else { "" };
        let lab = Lab::ready(scene);
        let died = Command::new(std::env::current_exe().unwrap())
            .args([
                "colab::tests::child_app_that_dies",
                "--exact",
                "--test-threads=1",
            ])
            .env("ORBITA_TEST_COLAB_MORRE", &lab.scratch.0)
            .env("ORBITA_TEST_COLAB_FASE", phase)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert_eq!(died.code(), Some(77), "{phase}: {}", lab.log());
        let end = Instant::now() + ms(20_000);
        // No meio do pedido, a placa liga depois da queda. O vigia espera por ela.
        while lab.machine()
            || lab.count("devolver") == 0
            || (phase == "asking" && lab.count("devolver") < 3)
        {
            assert!(Instant::now() < end, "{phase}: {}", lab.log());
            std::thread::sleep(ms(20));
        }
        assert_eq!(lab.count("ligar"), 1);
        if phase == "asking" {
            // Só solta o registro quando nenhum pedido pode mais estar no ar.
            let mut card = lab.record().expect("ainda de olho");
            card.asked = 1;
            card.save(&lab.app.ctx.tools.dir).unwrap();
        }
        while lab.record().is_some() {
            assert!(Instant::now() < end, "{phase}: {}", lab.log());
            std::thread::sleep(ms(20));
        }
    }
}

#[test]
fn reopening_shows_the_card_left_behind_and_offers_to_give_back() {
    let lab = Lab::ready("");
    let card = Card {
        name: "orbita-antiga".into(),
        gpu: "L4".into(),
        point: "gpu-falsa-9".into(),
        since: runs::now() - 600_000,
        deadline: runs::now() + 600_000,
        price: 2.73,
        ..Card::default()
    };
    fs::write(lab.dir.join("maquina.txt"), "orbita-antiga gpu-falsa-9 L4").unwrap();
    card.save(&lab.app.ctx.tools.dir).unwrap();
    let mut lab = lab;
    lab.app = Colab::with(ctx(&lab.scratch, quick()));
    let v = lab.phase("left");
    assert_eq!(v.card.unwrap().price, 2.73);
    assert!(lab.app.closing().is_some());
    std::thread::sleep(ms(300));
    assert!(
        lab.machine(),
        "só devolve quando a pessoa pede ou o tempo acaba"
    );
    lab.send("off", json!({}));
    assert!(lab.over().notice.unwrap().contains("0,4"));
    assert!(!lab.machine() && lab.record().is_none());
}

#[test]
fn unconfirmed_return_is_said_out_loud_and_never_called_done() {
    let mut lab = Lab::ready("");
    lab.on("L4", false);
    lab.phase("ready");
    lab.scene("devolver=presa");
    let mut fast = false;
    lab.send("off", json!({}));
    let v = lab.until("sem confirmação", |v| {
        v.card.as_ref().is_some_and(|c| c.phase == "unconfirmed")
    });
    assert!(v.notice.is_none() && lab.record().is_some() && lab.machine());
    assert!(lab.app.closing().unwrap().contains("Gerenciar sessões"));
    lab.scene("erro_devolver=rede");
    std::thread::sleep(ms(300));
    assert!(lab.record().is_some(), "erro de rede não confirma nada");
    fast |= lab
        .app
        .command("quote", &json!({"gpu":"L4","minutes":30,"model":"auto"}))
        .is_ok();
    assert!(!fast, "não liga outra com uma em dúvida");
    lab.scene("");
    assert!(lab.over().notice.unwrap().contains("devolvida"));
    // A pessoa desligou pelo site: o app esquece, sem dizer que confirmou.
    lab.on("L4", false);
    lab.phase("ready");
    assert!(lab.app.command("forget", &json!({})).is_err());
    lab.scene("devolver=presa");
    lab.send("off", json!({}));
    lab.phase("unconfirmed");
    lab.send("forget", json!({}));
    let text = lab.over().notice.unwrap();
    assert!(text.contains("não confirmou"), "{text}");
    std::thread::sleep(ms(300));
    assert_eq!(lab.record(), None, "o registro não volta");
}

#[test]
fn watcher_warns_when_alone_and_unable_to_confirm() {
    let lab = Lab::ready("devolver=presa");
    let card = Card {
        name: "orbita-presa".into(),
        point: "gpu-falsa-1".into(),
        ..Card::default()
    };
    card.save(&lab.app.ctx.tools.dir).unwrap();
    let rounds = colab_watch::Rounds {
        tick: ms(10),
        grace: 0,
        retry: ms(5),
        most: ms(4000),
    };
    let mut owner = Command::new("cmd").args(["/c", "exit"]).spawn().unwrap();
    let pid = owner.id();
    let told = std::cell::RefCell::new(vec![]);
    let _hold = &owner;
    colab_watch::watch(pid, &lab.app.ctx.tools, &lab.app.ctx.slot, &rounds, |t| {
        told.borrow_mut().push(t.to_owned())
    });
    owner.wait().unwrap();
    let told = told.into_inner();
    assert_eq!(told.len(), 1, "avisa uma vez");
    assert!(told[0].contains("Gerenciar sessões"));
    assert!(
        lab.record().is_some(),
        "o registro fica para a próxima abertura"
    );
}

#[test]
fn two_windows_share_one_card() {
    let mut lab = Lab::ready("");
    lab.on("L4", false);
    lab.phase("ready");
    // Outra edição do Órbita: outra pasta, a mesma vaga.
    let mut other = Lab::ready("");
    let mut second = ctx(&other.scratch, quick());
    second.slot = lab.app.ctx.slot.clone();
    other.app = Colab::with(second);
    other.on("L4", false);
    let v = other.over();
    assert!(error(&v).contains("outra janela"), "{}", error(&v));
    assert_eq!(other.count("ligar"), 0);
    lab.send("off", json!({}));
    lab.over();
    other.until("livre", |v| v.busy.is_empty());
    other.on("L4", false);
    other.phase("ready");
    other.send("off", json!({}));
    other.over();
}

#[test]
fn without_a_watcher_nothing_is_turned_on() {
    let mut lab = Lab::ready("");
    let mut bare = ctx(&lab.scratch, quick());
    bare.launcher = None;
    lab.app = Colab::with(bare);
    lab.on("L4", false);
    assert!(error(&lab.over()).contains("vigia"));
    assert_eq!((lab.count("ligar"), lab.record()), (0, None));
}

#[test]
fn replies_are_data_with_limits() {
    use crate::colab_tools::{plain, reply};
    assert_eq!(
        reply(b"{\"erro\":\"sem_vaga\"}").unwrap_err(),
        Fault::NoRoom
    );
    for bad in [
        &b"[colab] Session READY."[..],
        b"[]",
        b"{} {}",
        b"",
        b"{\"erro\":7}",
    ] {
        assert_eq!(reply(bad).unwrap_err(), Fault::Other);
    }
    assert!(plain("gpu-l4-s-ut-ase1b1-2vu86va4h168c"));
    for bad in ["", "-s", "a b", "a\"b", "../x", "ação"] {
        assert!(!plain(bad), "{bad}");
    }
    assert!(model(&json!({"modelo":"gpt-oss-20b","contexto":1})).is_none());
    assert!(model(&json!({"modelo":"outro -c x","contexto":32768})).is_none());
}

#[test]
fn damaged_record_asks_the_person_to_check_the_site() {
    let mut lab = Lab::ready("");
    fs::write(Card::file(&lab.app.ctx.tools.dir), "{").unwrap();
    lab.app = Colab::with(ctx(&lab.scratch, quick()));
    lab.phase("unconfirmed");
    assert!(lab
        .app
        .command("quote", &json!({"gpu":"L4","minutes":30,"model":"auto"}))
        .is_err());
    lab.send("forget", json!({}));
    lab.over();
}
