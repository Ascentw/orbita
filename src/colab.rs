//! Modelo no Colab: liga uma placa do Google com a conta da pessoa, abre o Codex nela e devolve.
//! Nada acontece sem clique, e nada é ligado sem o vigia já de pé (`colab_watch.rs`).
use crate::{
    colab_tools::{free_port, healthy, Balance, Fault, Tools, Tunnel},
    colab_watch::{Card, Launcher, Slot, HOW_TO_STOP, SLOT},
    pty, runs,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    process::Child,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

/// Teto por hora de uma placa sem preço conhecido. O Google só informa o preço depois de ligar.
const CEILING: f64 = 14.0;
/// Placa e formatos, na ordem do pedido. A A100 maior só vem no formato de memória alta.
const GPUS: [(&str, &[&str]); 3] = [
    ("L4", &["comum"]),
    ("G4", &["comum"]),
    ("A100", &["alta", "comum"]),
];
const MINUTES: [u64; 3] = [30, 60, 120];
/// Só estes nomes viram argumento do Codex.
const MODELS: [(&str, &str); 4] = [
    ("gpt-oss-20b", "gpt-oss-20b"),
    ("gpt-oss-120b", "gpt-oss-120b"),
    ("qwen3.8-27b", "Qwen3.8-27B"),
    ("qwen3.8-27b-q4", "Qwen3.8-27B"),
];
const STOPPED: &str = "parar";

pub enum Event {
    View,
    Login(u64, Vec<u8>),
    LoginEnd(u64),
}
#[derive(Clone, Serialize)]
struct Quote {
    id: u64,
    gpu: &'static str,
    minutes: u64,
    model: &'static str,
    left: f64,
    price: f64,
    /// Sem preço conhecido, `price` é o teto.
    known: bool,
    at: Option<u64>,
    most: f64,
    #[serde(skip)]
    made: u64,
}
#[derive(Clone, Default, Serialize)]
struct Live {
    name: String,
    gpu: String,
    phase: &'static str,
    model: Option<&'static str>,
    context: u64,
    pct: Option<u64>,
    since: u64,
    deadline: u64,
    price: f64,
    /// Até quando segue tentando achar vaga.
    until: u64,
    #[serde(skip)]
    id: &'static str,
    #[serde(skip)]
    port: u16,
}
#[derive(Clone, Default, Serialize)]
struct View {
    checked: bool,
    python: bool,
    installed: bool,
    signed: bool,
    busy: &'static str,
    quote: Option<Quote>,
    card: Option<Live>,
    error: Option<String>,
    notice: Option<String>,
    /// A última tentativa parou por falta de vaga. A tela oferece insistir.
    full: bool,
}
#[derive(Clone, Copy, Serialize, serde::Deserialize)]
struct Price {
    price: f64,
    at: u64,
}
struct Pace {
    /// Entre uma consulta e outra da fase.
    poll: Duration,
    /// Entre rodadas de pedido sem vaga.
    again: Duration,
    insist: Duration,
    price: Duration,
    health: Duration,
    /// Para o motor responder depois do túnel aberto.
    answer: Duration,
    setup: Duration,
    /// Entre tentativas de devolver.
    back: Duration,
}
impl Default for Pace {
    fn default() -> Self {
        let s = Duration::from_secs;
        Self {
            poll: s(6),
            again: s(240),
            insist: s(3600),
            price: s(5),
            health: s(15),
            answer: s(75),
            setup: s(25 * 60),
            back: s(60),
        }
    }
}
struct Ctx {
    tools: Tools,
    slot: String,
    pace: Pace,
    launcher: Option<Launcher>,
    view: Mutex<View>,
    stop: AtomicBool,
    relink: AtomicBool,
    /// A pessoa disse que desligou pelo site. Sem confirmação do Google.
    forgot: AtomicBool,
    tell: Box<dyn Fn(Event) + Send + Sync>,
}
/// O que muda na abertura do Codex.
#[derive(Debug)]
pub struct Opening {
    pub args: String,
    pub label: String,
    pub card: String,
}
/// Chave nenhuma da OpenAI vai para o modelo, nem para o que ele rodar.
pub const NO_KEYS: [(&str, &str); 2] = [("OPENAI_API_KEY", ""), ("CODEX_API_KEY", "")];

pub struct Colab {
    ctx: Arc<Ctx>,
    login: Option<(u64, pty::Pty)>,
    next: u64,
}
fn brl(v: f64) -> String {
    format!("{v:.2}").replace('.', ",")
}
impl Ctx {
    fn look(&self) -> MutexGuard<'_, View> {
        self.view.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn change(&self, f: impl FnOnce(&mut View)) {
        f(&mut self.look());
        (self.tell)(Event::View);
    }
    fn card(&self, f: impl FnOnce(&mut Live)) {
        self.change(|v| f(v.card.get_or_insert_with(Live::default)));
    }
    fn phase(&self, phase: &'static str) {
        self.card(|c| c.phase = phase);
    }
    /// Espera em fatias curtas. Falso quando a pessoa pediu para parar.
    fn wait(&self, time: Duration) -> bool {
        let end = Instant::now() + time;
        while !self.stop.load(SeqCst) {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return true;
            }
            std::thread::sleep(left.min(Duration::from_millis(100)));
        }
        false
    }
    fn prices(&self) -> BTreeMap<String, Price> {
        // Medido no ensaio de 22/12/2026.
        let first = Price {
            price: 2.73,
            at: 1_797_971_100_000,
        };
        let mut all = BTreeMap::from([("L4".to_owned(), first)]);
        let saved = fs::read(self.tools.dir.join("precos.json")).unwrap_or_default();
        let saved: BTreeMap<String, Price> = serde_json::from_slice(&saved).unwrap_or_default();
        all.extend(
            saved
                .into_iter()
                .filter(|(_, p)| p.price > 0. && p.price < 1000.),
        );
        all
    }
    fn keep_price(&self, gpu: &str, price: f64) {
        let mut all = self.prices();
        all.insert(
            gpu.into(),
            Price {
                price,
                at: runs::now(),
            },
        );
        if let Ok(bytes) = serde_json::to_vec(&all) {
            let _ = crate::store::publish(&self.tools.dir.join("precos.json"), &bytes);
        }
    }
    /// Uma falha que significa login vencido também volta a tela para Entrar.
    fn fail(&self, fault: Fault) {
        self.change(|v| {
            v.error = Some(fault.text().into());
            if fault == Fault::SignIn {
                v.signed = false;
            }
        });
    }
    fn check(&self) {
        let installed = self.tools.installed();
        let python = installed || self.tools.find_python().is_some();
        let signed = if installed {
            self.tools.signed()
        } else {
            Ok(false)
        };
        self.change(|v| {
            v.checked = true;
            v.installed = installed;
            v.python = python;
            v.signed = signed.unwrap_or(false);
            if let Err(fault) = signed {
                v.error = Some(fault.text().into());
            }
        });
    }
    fn quote(&self, id: u64, gpu: &'static str, minutes: u64, model: &'static str) {
        let Balance { left, .. } = match self.tools.balance() {
            Ok(balance) => balance,
            Err(fault) => return self.fail(fault),
        };
        let known = self.prices().get(gpu).copied();
        let price = known.map_or(CEILING, |p| p.price);
        let most = price * minutes as f64 / 60.;
        self.change(|v| {
            v.quote = Some(Quote {
                id,
                gpu,
                minutes,
                model,
                left,
                price,
                known: known.is_some(),
                at: known.map(|p| p.at),
                most,
                made: runs::now(),
            });
        });
    }
    /// Devolve e só diz que devolveu com a confirmação do Google. Sem ela, avisa e insiste.
    fn hand_back(&self, card: &mut Card, reason: Option<String>) {
        self.phase("returning");
        self.stop.store(false, SeqCst);
        for round in 0u32.. {
            if card.give_back(&self.tools) == Ok(true) {
                card.forget(&self.tools.dir);
                return self.close(card, reason);
            }
            // O vigia pode ter confirmado, ou a pessoa disse que desligou pelo site.
            if !self.kept(card) {
                return self.close(card, reason);
            }
            if round < 2 {
                std::thread::sleep(self.pace.back.min(Duration::from_secs(5)));
                continue;
            }
            // O vigia passa a insistir também, mesmo se o Órbita travar.
            if card.deadline == 0 || card.deadline > runs::now() {
                card.deadline = runs::now();
                let _ = card.save(&self.tools.dir);
            }
            self.phase("unconfirmed");
            if !self.wait(self.pace.back) {
                self.stop.store(false, SeqCst);
                self.phase("returning");
            }
            if !self.kept(card) {
                return self.close(card, reason);
            }
        }
    }
    /// O registro desta placa ainda existe?
    fn kept(&self, card: &Card) -> bool {
        !matches!(Card::read(&self.tools.dir), Ok(now) if now.as_ref().is_none_or(|c| c.name != card.name))
    }
    fn close(&self, card: &Card, reason: Option<String>) {
        let hours = runs::now().saturating_sub(card.since) as f64 / 3_600_000.;
        let spent = (card.since > 0 && card.price > 0.).then(|| {
            format!(
                "Placa devolvida. Gasto de cerca de {} créditos.",
                brl(hours * card.price)
            )
        });
        let forgot = self.forgot.swap(false, SeqCst);
        self.change(|v| {
            v.card = None;
            // Sem vaga, o valor fica: a pessoa pode insistir com ele.
            v.quote = v.quote.take().filter(|_| v.full);
            if forgot {
                v.notice = Some(
                    "O Órbita esqueceu esta placa. O Google não confirmou que ela foi desligada."
                        .into(),
                );
                return;
            }
            v.notice = spent.or_else(|| reason.is_none().then(|| "Nenhuma placa ligada.".into()));
            v.error = reason;
        });
    }
    /// A vida inteira de uma placa, do pedido à devolução.
    fn life(&self, q: &Quote, insist: bool) {
        let Some(_slot) = Slot::take(&self.slot, Duration::from_secs(6)) else {
            return self.change(|v| {
                v.card = None;
                v.error = Some(
                    "Já há uma placa ligada por outra janela do Órbita. Devolva por lá primeiro."
                        .into(),
                );
            });
        };
        let mut card = Card {
            name: name(),
            gpu: q.gpu.into(),
            minutes: q.minutes,
            ..Card::default()
        };
        self.card(|c| c.name = card.name.clone());
        // Sem registro ou sem vigia, nada é pedido ao Google.
        let mut keeper = card.save(&self.tools.dir).ok().and_then(|_| self.keeper());
        if keeper.is_none() {
            card.forget(&self.tools.dir);
            return self.change(|v| {
                v.card = None;
                v.error = Some("O vigia que devolve a placa não abriu. Nada foi ligado.".into());
            });
        }
        match self.ask(&mut card, q, insist).and_then(|_| {
            let link = self.prepare(&mut card, q)?;
            self.phase("ready");
            self.mind(&mut card, link, &mut keeper)
        }) {
            Ok(()) => self.hand_back(&mut card, None),
            Err(reason) if reason == STOPPED => self.hand_back(&mut card, None),
            Err(reason) => self.hand_back(&mut card, Some(reason)),
        }
    }
    fn keeper(&self) -> Option<Child> {
        self.launcher.as_ref()?.watch(&self.tools.dir, &self.slot)
    }
    /// Pede a placa. Pedir não gasta. Só volta com sucesso com a placa certa e o preço combinado.
    fn ask(&self, card: &mut Card, q: &Quote, insist: bool) -> Result<(), String> {
        let end = Instant::now() + self.pace.insist;
        if insist {
            self.card(|c| c.until = runs::now() + self.pace.insist.as_millis() as u64);
        }
        let shapes = GPUS.iter().find(|g| g.0 == q.gpu).map_or(&[][..], |g| g.1);
        let (before, real) = 'found: loop {
            let mut worst = Fault::Refused;
            for shape in shapes {
                if self.stop.load(SeqCst) {
                    return Err(STOPPED.into());
                }
                // O gasto por hora é da conta toda. A diferença mostra o desta placa.
                let before = self.tools.balance().map_err(|f| self.told(f))?;
                if before.left < q.most {
                    return Err(short(before.left, q.most));
                }
                card.asked = runs::now();
                card.save(&self.tools.dir)?;
                let answer = self.tools.power_on(&card.name, q.gpu, shape);
                if answer.as_ref().err() != Some(&Fault::Slow) {
                    // O programa terminou: não há mais pedido no ar.
                    card.since = if answer.is_ok() { card.asked } else { 0 };
                    card.asked = 0;
                }
                match answer {
                    Ok((point, real)) => {
                        card.point = point;
                        card.deadline = card.since + q.minutes * 60_000;
                        // O preço combinado vale até a leitura do real.
                        card.price = q.price;
                        break 'found (before, real);
                    }
                    Err(Fault::NoRoom) => worst = Fault::NoRoom,
                    Err(Fault::Refused) => {}
                    Err(fault) => return Err(self.told(fault)),
                }
            }
            if worst == Fault::NoRoom && insist && Instant::now() + self.pace.again < end {
                if !self.wait(self.pace.again) {
                    return Err(STOPPED.into());
                }
                continue;
            }
            self.look().full = worst == Fault::NoRoom;
            return Err(worst.text().into());
        };
        card.save(&self.tools.dir)?;
        self.card(|c| {
            c.phase = "starting";
            (c.since, c.deadline, c.price, c.until) = (card.since, card.deadline, card.price, 0);
        });
        if real != q.gpu {
            return Err("Veio uma placa diferente da pedida. Ela foi devolvida.".into());
        }
        for _ in 0..5 {
            let rate = self.tools.balance().map(|b| b.rate - before.rate);
            if let Some(rate) = rate.ok().filter(|r| *r > 0.01) {
                self.keep_price(q.gpu, rate);
                card.price = rate;
                card.save(&self.tools.dir)?;
                self.card(|c| c.price = rate);
                if rate > q.price + 0.005 {
                    return Err(format!(
                        "Esta placa custa {} créditos por hora, mais que os {} mostrados. Ela foi devolvida. Confira o novo valor se quiser ligar.",
                        brl(rate),
                        brl(q.price)
                    ));
                }
                return Ok(());
            }
            if !self.wait(self.pace.price) {
                return Err(STOPPED.into());
            }
        }
        Err("O Google não informou o preço desta placa. Ela foi devolvida.".into())
    }
    fn told(&self, fault: Fault) -> String {
        if fault == Fault::SignIn {
            self.look().signed = false;
        }
        fault.text().into()
    }
    /// Põe o modelo de pé e abre a ligação.
    fn prepare(&self, card: &mut Card, q: &Quote) -> Result<Tunnel, String> {
        let late = || "O tempo da placa acabou antes de o modelo ficar pronto.".to_string();
        let left = card.deadline.saturating_sub(runs::now()) / 1000;
        self.tools.make_key().map_err(|f| self.told(f))?;
        // A folga deixa o Órbita devolver primeiro.
        self.tools
            .begin(&card.name, q.model, left + 300)
            .map_err(|f| self.told(f))?;
        let end = Instant::now() + self.pace.setup;
        let mut misses = 0;
        loop {
            if !self.wait(self.pace.poll) {
                return Err(STOPPED.into());
            }
            if runs::now() >= card.deadline || Instant::now() > end {
                return Err(late());
            }
            let stage = match self.tools.stage(&card.name) {
                Ok(stage) => stage,
                Err(Fault::Gone) => return Err(Fault::Gone.text().into()),
                Err(fault) => {
                    misses += 1;
                    if misses > 5 {
                        return Err(self.told(fault));
                    }
                    continue;
                }
            };
            misses = 0;
            let model = model(&stage);
            let phase = match stage["fase"].as_str() {
                Some("motor") => "starting",
                Some("baixando") => "downloading",
                Some("carregando") => "loading",
                Some("pronto") => "connecting",
                Some("falhou") => return Err(why(stage["motivo"].as_str()).into()),
                _ => return Err(Fault::Other.text().into()),
            };
            self.card(|c| {
                c.phase = phase;
                c.pct = stage["pct"].as_u64().filter(|p| *p <= 100);
                if let Some((id, label, context)) = model {
                    (c.id, c.model, c.context) = (id, Some(label), context);
                }
            });
            if phase == "connecting" {
                model.ok_or(Fault::Other.text())?;
                break;
            }
        }
        for force in [false, true] {
            // Outro programa pode pegar a porta no intervalo. A segunda volta usa outra.
            let port = free_port().ok_or("Não há porta livre neste PC.")?;
            if let Some(link) = self.link(card, port, force)? {
                self.card(|c| c.port = port);
                return Ok(link);
            }
        }
        Err("O modelo ficou pronto, mas a ligação com o PC não abriu.".into())
    }
    fn link(&self, card: &Card, port: u16, force: bool) -> Result<Option<Tunnel>, String> {
        let tunnel = self.tools.tunnel(&card.name, port, force);
        let mut tunnel = tunnel.map_err(|f| self.told(f))?;
        let end = Instant::now() + self.pace.answer;
        while tunnel.alive() && Instant::now() < end {
            if healthy(port) {
                // A resposta tem de vir da nossa ligação, e não de quem ocupou a porta antes dela.
                return Ok(tunnel.alive().then_some(tunnel));
            }
            if !self.wait(Duration::from_millis(500)) {
                return Err(STOPPED.into());
            }
        }
        Ok(None)
    }
    /// Cuida da placa pronta até a pessoa devolver, o tempo acabar ou ela sumir.
    fn mind(
        &self,
        card: &mut Card,
        link: Tunnel,
        keeper: &mut Option<Child>,
    ) -> Result<(), String> {
        let (mut link, mut misses, mut checked) = (Some(link), 0, Instant::now());
        self.relink.store(false, SeqCst);
        loop {
            if !self.wait(Duration::from_millis(500)) {
                return Ok(());
            }
            if runs::now() >= card.deadline {
                return Err("O tempo escolhido acabou.".into());
            }
            self.guard(keeper);
            if link.as_mut().is_some_and(Tunnel::alive) {
                if checked.elapsed() < self.pace.health {
                    continue;
                }
                checked = Instant::now();
                let port = self.look().card.as_ref().map_or(0, |c| c.port);
                misses = if healthy(port) { 0 } else { misses + 1 };
                if misses < 4 {
                    continue;
                }
            }
            let fresh = link.take().is_some();
            misses = 0;
            // Depois de desistir, só religa se a pessoa pedir.
            if !fresh && !self.relink.swap(false, SeqCst) {
                continue;
            }
            self.phase("reconnecting");
            if self.tools.there(&card.name, &card.point) == Ok(false) {
                return Err(
                    "O Google desligou a placa. O Codex aberto nela parou de responder.".into(),
                );
            }
            // A mesma porta: a sessão aberta do Codex volta a funcionar sozinha.
            let port = self.look().card.as_ref().map_or(0, |c| c.port);
            for _ in 0..3 {
                link = self.link(card, port, true)?;
                if link.is_some() || !self.wait(self.pace.price) {
                    break;
                }
            }
            checked = Instant::now();
            self.phase(if link.is_some() { "ready" } else { "dropped" });
        }
    }
    /// O vigia não pode faltar. Se ele cair, outro entra no lugar.
    fn guard(&self, keeper: &mut Option<Child>) {
        let gone = keeper
            .as_mut()
            .is_none_or(|c| !matches!(c.try_wait(), Ok(None)));
        if gone {
            *keeper = self.keeper();
        }
    }
    /// Placa que ficou de uma vez anterior. Mostra, e devolve no pedido ou no limite.
    fn adopt(&self, mut card: Card) {
        let _slot = Slot::take(&self.slot, Duration::ZERO);
        let mut keeper = None;
        loop {
            match Card::read(&self.tools.dir) {
                Ok(Some(now)) if now.name == card.name => card = now,
                Err(_) => {}
                // O vigia que sobrou da outra vez já devolveu.
                _ => return self.close(&card, None),
            }
            let late = card.deadline > 0 && runs::now() >= card.deadline;
            if late || !self.wait(Duration::from_secs(1)) {
                if !self.kept(&card) {
                    return self.close(&card, None);
                }
                return self.hand_back(&mut card, None);
            }
            self.guard(&mut keeper);
        }
    }
}
fn short(left: f64, most: f64) -> String {
    format!(
        "O saldo é de {} créditos e este tempo pode gastar {}. Escolha menos tempo ou outra placa.",
        brl(left),
        brl(most)
    )
}
fn model(stage: &Value) -> Option<(&'static str, &'static str, u64)> {
    let (id, label) = MODELS.iter().find(|m| stage["modelo"] == m.0)?;
    let context = stage["contexto"].as_u64();
    Some((id, label, context.filter(|c| (8192..=262_144).contains(c))?))
}
fn why(code: Option<&str>) -> &'static str {
    match code {
        Some("download" | "soma") => "A placa não conseguiu baixar o modelo. Ela foi devolvida.",
        Some("motor_sem_placa" | "sem_placa") => {
            "O modelo não conseguiu usar a placa. Ela foi devolvida."
        }
        Some("placa_pequena") => "O modelo não cabe na placa que veio. Ela foi devolvida.",
        Some("molde") => "O Qwen mudou e precisa de um ajuste no Órbita. A placa foi devolvida.",
        _ => "O modelo fechou antes de ficar pronto. A placa foi devolvida.",
    }
}
/// Nome próprio, para nunca confundir com uma máquina que a pessoa abriu.
fn name() -> String {
    let id = crate::bridge::random_id().unwrap_or_else(|| runs::now().to_string());
    format!("orbita-{}", id.replace('-', ""))
}

impl Colab {
    pub fn new(data: &Path, tell: impl Fn(Event) + Send + Sync + 'static) -> Self {
        Self::with(Ctx {
            tools: Tools::new(data),
            slot: SLOT.into(),
            pace: Pace::default(),
            launcher: Launcher::app(),
            view: Mutex::default(),
            stop: AtomicBool::new(false),
            relink: AtomicBool::new(false),
            forgot: AtomicBool::new(false),
            tell: Box::new(tell),
        })
    }
    fn with(ctx: Ctx) -> Self {
        let left = Card::read(&ctx.tools.dir);
        let app = Self {
            ctx: Arc::new(ctx),
            login: None,
            next: 0,
        };
        let shown = |card: &Card, phase| Live {
            name: card.name.clone(),
            gpu: card.gpu.clone(),
            phase,
            since: card.since,
            deadline: card.deadline,
            price: card.price,
            ..Live::default()
        };
        match left {
            Ok(None) => {}
            Ok(Some(card)) => {
                app.ctx.look().card = Some(shown(&card, "left"));
                app.work(move |ctx| ctx.adopt(card));
            }
            // Registro ilegível: não dá para saber o nome, então só a pessoa resolve pelo site.
            Err(_) => app.ctx.look().card = Some(shown(&Card::default(), "unconfirmed")),
        }
        app
    }
    fn work(&self, job: impl FnOnce(&Ctx) + Send + 'static) {
        let ctx = self.ctx.clone();
        std::thread::spawn(move || job(&ctx));
    }
    /// Uma tarefa curta por vez, com a tela dizendo qual.
    fn job(&self, what: &'static str, job: impl FnOnce(&Ctx) + Send + 'static) {
        let mut view = self.ctx.look();
        if !view.busy.is_empty() {
            return;
        }
        view.busy = what;
        (view.error, view.notice, view.full) = (None, None, false);
        if what == "quote" {
            view.quote = None;
        }
        drop(view);
        (self.ctx.tell)(Event::View);
        self.work(move |ctx| {
            job(ctx);
            ctx.change(|v| v.busy = "");
        });
    }
    pub fn view(&self) -> Value {
        json!({"type":"colab","view":&*self.ctx.look()})
    }
    /// Traduz o que veio das outras linhas para a tela.
    pub fn event(&mut self, event: Event) -> Option<Value> {
        let current = |id| self.login.as_ref().is_some_and(|l| l.0 == id);
        match event {
            Event::View => Some(self.view()),
            Event::Login(id, bytes) => {
                current(id).then(|| json!({"type":"colab_login","bytes":bytes}))
            }
            Event::LoginEnd(id) => {
                if current(id) {
                    self.login = None;
                    self.job("check", Ctx::check);
                    return Some(json!({"type":"colab_login","done":true}));
                }
                None
            }
        }
    }
    pub fn command(&mut self, op: &str, cmd: &Value) -> Result<(), String> {
        let has_card = self.ctx.look().card.is_some();
        let free = || {
            if has_card {
                Err("Devolva a placa primeiro.")
            } else {
                Ok(())
            }
        };
        match op {
            "check" => self.job("check", Ctx::check),
            "install" => {
                free()?;
                self.job("install", |ctx| match ctx.tools.install() {
                    Ok(()) => ctx.check(),
                    Err(e) => ctx.change(|v| v.error = Some(e)),
                })
            }
            "login" => self.sign_in()?,
            "login_input" => {
                let text = cmd["data"].as_str().filter(|t| t.len() <= 4096);
                if let (Some((_, pty)), Some(text)) = (&self.login, text) {
                    let _ = pty.tx.send(text.into());
                }
            }
            "login_stop" => self.login = None,
            "logout" => {
                free()?;
                self.job("logout", |ctx| match ctx.tools.sign_out() {
                    Ok(()) => ctx.check(),
                    Err(fault) => ctx.fail(fault),
                })
            }
            "quote" => {
                free()?;
                let gpu = GPUS.iter().find(|g| cmd["gpu"] == g.0).map(|g| g.0);
                let model = ["auto", "qwen"].into_iter().find(|m| cmd["model"] == *m);
                let minutes = cmd["minutes"].as_u64().filter(|m| MINUTES.contains(m));
                let (Some(gpu), Some(model), Some(minutes)) = (gpu, model, minutes) else {
                    return Err("Escolha de placa inválida.".into());
                };
                self.next += 1;
                let id = self.next;
                self.job("quote", move |ctx| ctx.quote(id, gpu, minutes, model))
            }
            "unquote" => self
                .ctx
                .change(|v| (v.quote, v.error, v.full) = (None, None, false)),
            "on" => {
                free()?;
                let quote = self.ctx.look().quote.clone();
                let quote = quote
                    .filter(|q| cmd["quote"].as_u64() == Some(q.id))
                    // Saldo e preço envelhecem. Meia hora cobre quem foi e voltou.
                    .filter(|q| runs::now() < q.made + 1_800_000)
                    .ok_or("O valor mostrado ficou velho. Confira de novo.")?;
                if quote.left < quote.most {
                    return Err(short(quote.left, quote.most));
                }
                let insist = cmd["insist"] == true;
                self.ctx.stop.store(false, SeqCst);
                self.ctx.forgot.store(false, SeqCst);
                self.ctx.change(|v| {
                    (v.error, v.notice, v.full) = (None, None, false);
                    v.card = Some(Live {
                        gpu: quote.gpu.into(),
                        phase: "asking",
                        ..Live::default()
                    });
                });
                self.work(move |ctx| ctx.life(&quote, insist))
            }
            // Vale para cancelar o pedido, devolver e tentar devolver de novo.
            "off" => {
                self.ctx.stop.store(true, SeqCst);
                self.ctx.change(|v| {
                    if let Some(c) = &mut v.card {
                        c.phase = "returning"
                    }
                })
            }
            "relink" => self.ctx.relink.store(true, SeqCst),
            "forget" => {
                let stuck = self
                    .ctx
                    .look()
                    .card
                    .clone()
                    .filter(|c| c.phase == "unconfirmed");
                let stuck = stuck.ok_or("Use Devolver placa.")?;
                self.ctx.forgot.store(true, SeqCst);
                fs::remove_file(Card::file(&self.ctx.tools.dir)).map_err(crate::err)?;
                if stuck.name.is_empty() {
                    // Registro ilegível: ninguém está cuidando dele.
                    self.ctx.close(&Card::default(), None);
                }
                // Acorda quem estava esperando para insistir na devolução.
                self.ctx.stop.store(true, SeqCst)
            }
            _ => return Err("Comando inválido.".into()),
        }
        Ok(())
    }
    /// A pessoa entra no navegador e cola o código neste terminal. O app só repassa as teclas.
    fn sign_in(&mut self) -> Result<(), String> {
        if !self.ctx.tools.installed() {
            return Err("Prepare o Colab primeiro.".into());
        }
        let (exe, args) = self.ctx.tools.login()?;
        self.next += 1;
        let id = self.next;
        let (out, end) = (self.ctx.clone(), self.ctx.clone());
        let vars: Vec<_> = self
            .ctx
            .tools
            .vars
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let pty = pty::Pty::launch_filtered(
            &exe,
            &args,
            &self.ctx.tools.dir,
            &vars,
            move |bytes| (out.tell)(Event::Login(id, bytes)),
            move |_| (end.tell)(Event::LoginEnd(id)),
        )
        .map_err(|_| "O terminal do login não abriu.")?;
        pty.resize(88, 14);
        self.login = Some((id, pty));
        Ok(())
    }
    /// Só uma sessão nova do Codex. Retomar uma conversa antiga nela a mandaria para o Google.
    pub fn opening(&self, agent: &str, cmd: &Value) -> Result<Opening, String> {
        let other = ["role", "resume", "link", "taskSource", "handoff"];
        if agent != "codex"
            || cmd["picker"] == true
            || cmd["task"] == true
            || other
                .iter()
                .any(|key| cmd.get(key).is_some_and(|v| !v.is_null()))
        {
            return Err(
                "O modelo do Colab abre só numa sessão nova do Codex, fora de tarefas e etapas."
                    .into(),
            );
        }
        let view = self.ctx.look();
        let card = view
            .card
            .as_ref()
            .filter(|c| c.phase == "ready" && c.port > 0);
        let card = card.ok_or("O modelo do Colab não está pronto.")?;
        let base = "-c model_providers.colab";
        Ok(Opening {
            args: format!(
                " -m {} -c model_provider=colab {base}.name=Colab {base}.base_url=http://127.0.0.1:{}/v1 {base}.wire_api=responses -c model_context_window={}",
                card.id, card.port, card.context
            ),
            label: format!("Codex · {} no Colab", card.model.unwrap_or_default()),
            card: card.name.clone(),
        })
    }
    /// Texto para a janela de saída, quando há placa.
    pub fn closing(&self) -> Option<&'static str> {
        let view = self.ctx.look();
        let phase = view.card.as_ref()?.phase;
        Some(if phase == "unconfirmed" {
            HOW_TO_STOP
        } else {
            "A placa do Colab será devolvida em seguida."
        })
    }
}
#[cfg(test)]
#[path = "colab_tests.rs"]
mod tests;
