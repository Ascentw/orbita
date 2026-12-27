//! Liga a rodada ao app: abre as sessões pelo `start` de sempre, escreve no terminal certo,
//! ouve o registro de cada conversa e guarda só números e estados.
use crate::{
    can_edit, counts, err,
    orders::{Card, Member, Round},
    orders_read::{Ear, Memory},
    overlap, push, runs,
    store::{crypt, patient, publish},
    Action, App,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tao::event_loop::EventLoopProxy;
use wry::WebView;

const EVERY: Duration = Duration::from_millis(700);
/// Silêncio depois da última tecla da pessoa, para nunca misturar os dois textos.
const QUIET: u64 = 2500;

/// O que a pessoa tem escrito, sem enviar, em cada terminal. Só a contagem.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Keys {
    count: u32,
    at: u64,
}
impl Keys {
    /// O xterm também responde sozinho por este canal. Essas respostas não são digitação.
    pub fn after(self, data: &str, at: u64) -> Self {
        let count = if let Some(rest) = data.strip_prefix('\u{1b}') {
            // Setas trazem mensagens antigas para o campo. Colar e Alt+tecla também escrevem.
            let writes = matches!(rest, "[A" | "[B" | "OA" | "OB")
                || rest.starts_with("[200~")
                || !(rest.is_empty() || rest.starts_with(['[', ']', 'P', 'O', '_', '^']));
            if !writes {
                return self;
            }
            self.count + 1_000
        } else {
            data.chars().fold(self.count, |n, c| match c {
                '\r' | '\u{3}' => 0,
                '\u{7f}' | '\u{8}' => n.saturating_sub(1),
                c if c.is_control() && c != '\n' && c != '\t' => n,
                _ => n.saturating_add(1),
            })
        };
        Self { count, at }
    }
    fn check(self, now: u64, name: &str) -> Result<(), String> {
        if self.count > 0 {
            return Err(format!(
                "Há texto seu no terminal de {name}. Envie ou apague para a rodada seguir."
            ));
        }
        if now < self.at + QUIET {
            return Err(format!("Você está usando o terminal de {name}."));
        }
        Ok(())
    }
}
pub struct Desk {
    round: Option<Round>,
    file: PathBuf,
    keys: HashMap<u64, Keys>,
    /// Terminais que o app pediu para fechar, para reabrir a conversa em outro modo.
    closing: HashSet<u64>,
    ears: Arc<Mutex<Vec<Ear>>>,
    /// Some junto com a rodada, e a escuta para.
    alive: Option<Arc<()>>,
    /// Último estado mandado à tela, para só mandar de novo o que mudou.
    shown: Value,
}
fn save(round: Option<&Round>, file: &Path) -> Result<(), String> {
    let bytes = crypt(&mut serde_json::to_vec(&round).map_err(err)?, true)?;
    publish(file, &bytes)
}
fn load(file: &Path) -> Option<Round> {
    let mut bytes = patient(|| fs::read(file)).ok()?;
    let bytes = crypt(&mut bytes, false).ok()?;
    let round: Round = serde_json::from_slice::<Option<Round>>(&bytes).ok()??;
    (2..=3)
        .contains(&round.members.len())
        .then(|| round.reopen())
}
impl Desk {
    pub fn open(file: PathBuf) -> Self {
        Self {
            round: load(&file),
            file,
            keys: HashMap::new(),
            closing: HashSet::new(),
            ears: Default::default(),
            alive: None,
            shown: Value::Null,
        }
    }
    pub fn typed(&mut self, sid: u64, data: &str) {
        let keys = self.keys.entry(sid).or_default();
        *keys = keys.after(data, runs::now());
    }
    fn listen(&mut self, proxy: EventLoopProxy<Action>, id: u64) {
        if self.alive.is_some() {
            return;
        }
        let alive = Arc::new(());
        let (watch, ears) = (Arc::downgrade(&alive), self.ears.clone());
        self.alive = Some(alive);
        std::thread::spawn(move || {
            let mut seen: HashMap<u64, Memory> = HashMap::new();
            while watch.strong_count() > 0 {
                let list = ears.lock().map(|e| e.clone()).unwrap_or_default();
                let heard = list.iter().filter_map(|ear| {
                    let h = ear.listen(seen.entry(ear.sid).or_default())?;
                    Some((ear.sid, ear.code.clone(), h))
                });
                if proxy
                    .send_event(Action::Orders(id, heard.collect()))
                    .is_err()
                {
                    return;
                }
                std::thread::sleep(EVERY);
            }
        });
    }
}
/// A executora pode trabalhar no modo pedido agora?
#[derive(Debug, PartialEq)]
enum Turn {
    Now,
    /// A vez está com uma colega parada. O terminal dela fecha, e a conversa volta depois.
    After(u64),
    Wait(String),
}
impl App {
    pub fn orders_view(&self) -> Value {
        let Some(r) = &self.orders.round else {
            return Value::Null;
        };
        let mut view = r.view(|card| match self.order_turn(r, card) {
            Turn::Wait(why) => Err(why),
            _ => Ok(()),
        });
        // A tela só escreve quando o terminal está aberto e no modo certo.
        if let Some((m, card, typed)) = r.moving() {
            let edit = typed
                || r.queue
                    .iter()
                    .any(|c| c.id == card && self.in_mode(m, c.edit));
            if let (Some(sid), true) = (m.sid, edit) {
                let code = m.code.as_deref().filter(|_| typed);
                view["write"] = json!({"sid":sid,"card":card,"typed":typed,"code":code});
            }
        }
        view
    }
    fn show_orders(&mut self, view: &WebView, warning: Option<String>) {
        self.orders.shown = self.orders_view();
        push(
            view,
            json!({"type":"orders","orders":self.orders.shown,"warning":warning}),
        );
    }
    fn in_mode(&self, m: &Member, edit: bool) -> bool {
        m.sid
            .and_then(|sid| self.sessions.get(&sid))
            .is_some_and(|s| s.edit == edit)
    }
    /// Ponto único que decide se uma executora pode editar agora. A trava em si é `can_edit`.
    fn order_turn(&self, r: &Round, card: &Card) -> Turn {
        if !card.edit {
            return Turn::Now;
        }
        let Ok(p) = self.store.get(r.project) else {
            return Turn::Wait("O projeto saiu do Órbita.".into());
        };
        let mine = r.members[card.to].sid;
        let others = || {
            self.sessions
                .iter()
                .filter(|(sid, s)| s.edit && Some(**sid) != mine)
        };
        if can_edit(&p.path, others().map(|(_, s)| &s.folder)) {
            return Turn::Now;
        }
        for (sid, s) in others() {
            // Uma cópia separada é outra pasta e não segura a vez.
            if !overlap(&s.folder, &p.path) {
                continue;
            }
            let who = r.members.iter().position(|m| m.sid == Some(*sid));
            return match who {
                Some(i) if r.members[i].idle() && r.members[i].waiting.is_none() => {
                    Turn::After(*sid)
                }
                Some(i) => Turn::Wait(format!("Espera a vez: {} está editando.", r.name(i))),
                None => Turn::Wait(
                    "Espera a vez: há uma sessão de edição aberta fora da rodada nesta pasta."
                        .into(),
                ),
            };
        }
        Turn::Wait("Espera a vez de editar.".into())
    }
    pub fn order(&mut self, op: &str, id: u64, text: &str, cmd: &Value, view: &WebView) {
        let done = match op {
            "order_begin" => self.order_begin(id, text, cmd),
            "order_write" => self.order_write(id, cmd),
            "order_enter" => self.order_enter(id, cmd),
            _ => self.order_change(op, id, text, cmd),
        };
        self.order_step(view);
        self.show_orders(view, done.err());
    }
    /// Uma rodada por vez no app inteiro: assim Parar vale sempre para o que está na tela.
    fn order_begin(&mut self, id: u64, goal: &str, cmd: &Value) -> Result<(), String> {
        if self.orders.round.is_some() {
            return Err("Já há uma rodada aberta. Encerre antes de começar outra.".into());
        }
        let p = self.store.get(id)?;
        let task = self
            .tasks
            .get(p)
            .ok_or("Crie uma tarefa antes de começar.")?;
        let mut members = Vec::new();
        for m in cmd["members"]
            .as_array()
            .ok_or("Escolha as IAs da rodada.")?
        {
            let agent = m["agent"].as_str().unwrap_or("");
            self.policy.check(&self.store, id, agent)?;
            let known = self.agents.iter().find(|a| a.id == agent);
            known
                .and_then(|a| a.exe.as_ref())
                .ok_or("CLI não encontrada.")?;
            let role = m["role"].as_str().map(str::to_owned);
            if let Some(role) = &role {
                p.team.plan.requested(role, agent, false)?;
            }
            members.push(Member::new(agent, role));
        }
        if let Some(run) = p.active_run() {
            run.check_cap()?;
        }
        let open = self.sessions.values().filter(|s| s.project == id).count();
        if open + members.len() > 4 || self.sessions.len() + members.len() > 12 {
            return Err(
                "Feche terminais deste projeto. A rodada precisa de um para cada IA.".into(),
            );
        }
        let alone = match &cmd["alone"] {
            Value::Null => None,
            n => Some(
                n.as_u64()
                    .and_then(|n| n.try_into().ok())
                    .ok_or("Teto inválido.")?,
            ),
        };
        let round = Round::begin(runs::now(), id, task.created, members, goal, alone)?;
        save(Some(&round), &self.orders.file)?;
        self.orders.round = Some(round);
        Ok(())
    }
    fn order_change(&mut self, op: &str, id: u64, text: &str, cmd: &Value) -> Result<(), String> {
        let r = self.orders.round.as_mut().ok_or("Não há rodada aberta.")?;
        if matches!(op, "order_stop" | "order_low") {
            // Um clique atrasado não troca o motivo de quem já parou ou concluiu.
            r.stopped()?;
        }
        match op {
            "order_send" => r.approve(id, text, cmd["auto"] == true)?,
            "order_stop" => r.pause("Você parou a rodada."),
            // Só frases que o próprio app escolhe.
            "order_low" => {
                let name = crate::policy::name(text).ok_or("Agente inválido.")?;
                r.pause(format!(
                    "A cota conhecida de {name} está no fim. Confira antes de continuar."
                ));
            }
            "order_resume" => r.resume(),
            "order_rhythm" => {
                r.stopped()?;
                let cap = cmd["alone"]
                    .as_u64()
                    .map(|n| n.try_into().unwrap_or(u32::MAX));
                r.set_alone(cap)?;
            }
            "order_reply" => r.person(text)?,
            "order_end" => {
                save(None, &self.orders.file)?;
                self.orders.round = None;
                self.orders.alive = None;
                self.orders.closing.clear();
                return self.orders.ears.lock().map(|mut e| e.clear()).map_err(err);
            }
            _ => return Err("Comando inválido.".into()),
        }
        save(self.orders.round.as_ref(), &self.orders.file)
    }
    /// Conversa desta sessão, se ainda é a mesma desde o começo.
    fn order_native(&self, m: &Member) -> Result<Option<String>, String> {
        let s = m.sid.and_then(|sid| self.sessions.get(&sid));
        let s = s.ok_or("O terminal desta IA fechou.")?;
        let other = || "O terminal passou a mostrar outra conversa. Nada foi enviado.".to_string();
        let native = s.conversation();
        if native.is_none() && m.native.is_some() {
            return Err(other());
        }
        if let Some(id) = &native {
            let p = self.store.get(s.project)?;
            let opened = s.probe.as_ref().map_or(0, |v| v.opened);
            let new = m.native.is_some()
                || s.original.is_some()
                || counts::profile(s.agent)
                    .is_some_and(|dir| counts::fresh(s.agent, &dir, &p.path, id, opened));
            if !new || m.native.as_ref().is_some_and(|old| old != id) {
                return Err(other());
            }
        }
        Ok(native)
    }
    /// Tudo o que precisa ser verdade para o app mexer no terminal.
    fn order_target(&self, who: usize, cmd: &Value) -> Result<u64, String> {
        let r = self.orders.round.as_ref().ok_or("Não há rodada aberta.")?;
        r.stopped()?;
        let m = &r.members[who];
        let sid = m.sid.ok_or("O terminal desta IA fechou.")?;
        let s = self
            .sessions
            .get(&sid)
            .ok_or("O terminal desta IA fechou.")?;
        if cmd["id"].as_u64() != Some(sid)
            || cmd["project"].as_u64() != Some(s.project)
            || cmd["agent"].as_str() != Some(s.agent)
            || cmd["edit"].as_bool() != Some(s.edit)
            || s.project != r.project
            || s.agent != m.agent
        {
            return Err("O terminal de destino mudou. Nada foi enviado.".into());
        }
        // A tela só diz que está pronto quando reconhece o campo de mensagem vazio.
        if cmd["ready"] != true {
            return Err("Confira o terminal de destino antes de enviar.".into());
        }
        let p = self.store.get(s.project)?;
        self.policy.check(&self.store, s.project, s.agent)?;
        if let Some(run) = p.active_run() {
            run.check_cap()?;
        }
        let keys = self.orders.keys.get(&sid).copied().unwrap_or_default();
        keys.check(runs::now(), &r.name(who))?;
        self.order_native(m)?;
        Ok(sid)
    }
    fn order_write(&mut self, id: u64, cmd: &Value) -> Result<(), String> {
        let card = cmd["card"].as_u64().ok_or("Cartão inválido.")?;
        let r = self.orders.round.as_ref().ok_or("Não há rodada aberta.")?;
        let next = r.queue.iter().find(|c| c.id == card && c.approved);
        let next = next.ok_or("Este cartão não vale mais.")?;
        let to = next.to;
        if !r.members[to].idle() || self.order_turn(r, next) != Turn::Now {
            return Err("A IA de destino ainda está ocupada.".into());
        }
        if !self.in_mode(&r.members[to], next.edit) {
            return Err("O terminal de destino está em outro modo.".into());
        }
        self.order_target(to, cmd)?;
        let mut round = r.clone();
        let code = crate::bridge::random_id().ok_or("O Windows não gerou o código da rodada.")?;
        let code = format!("{}{}", &code[..8], &code[24..28]).to_uppercase();
        let text = round.write(card, &code, runs::now())?;
        // Primeiro o disco. Se o app cair daqui em diante, este envio já conta como feito.
        save(Some(&round), &self.orders.file)?;
        // Colado, um menu inesperado não lê o texto como atalho.
        let text = if cmd["paste"] == true {
            format!("\u{1b}[200~{text}\u{1b}[201~")
        } else {
            text
        };
        let sent = self.sessions.get(&id).map(|s| s.pty.tx.send(text));
        if !matches!(sent, Some(Ok(()))) {
            round.pause("Não foi possível escrever no terminal. Nada foi repetido.");
        }
        self.orders.round = Some(round);
        Ok(())
    }
    fn order_enter(&mut self, id: u64, cmd: &Value) -> Result<(), String> {
        let card = cmd["card"].as_u64().ok_or("Cartão inválido.")?;
        let r = self.orders.round.as_ref().ok_or("Não há rodada aberta.")?;
        let who = r.members.iter().position(|m| m.sid == Some(id));
        let who = who.ok_or("O terminal desta IA fechou.")?;
        if let Err(why) = self.order_target(who, cmd) {
            // Alguém mexeu depois que o texto entrou. O Enter fica para a pessoa.
            let r = self.orders.round.as_mut().unwrap();
            r.pause(format!("{why} O texto ficou no terminal, sem enviar."));
            return Ok(());
        }
        self.orders
            .round
            .as_mut()
            .unwrap()
            .enter(card, runs::now())?;
        let sent = self.sessions.get(&id).map(|s| s.pty.tx.send("\r".into()));
        if !matches!(sent, Some(Ok(()))) {
            let r = self.orders.round.as_mut().unwrap();
            r.pause("Não foi possível escrever no terminal. Nada foi repetido.");
        }
        Ok(())
    }
    /// Um passo: prazos, terminais que faltam e quem deve ser ouvido.
    fn order_step(&mut self, view: &WebView) {
        let Some(mut r) = self.orders.round.take() else {
            return;
        };
        r.overdue(runs::now());
        r.capped();
        if self.store.get(r.project).is_err() {
            r.pause("O projeto saiu do Órbita.");
        }
        for i in 0..r.members.len() {
            if r.members[i].sid.is_none() {
                continue;
            }
            match self.order_native(&r.members[i]) {
                Ok(native) => r.members[i].native = native.or(r.members[i].native.take()),
                Err(why) if r.stopped().is_ok() => r.pause(why),
                Err(_) => {}
            }
        }
        // Abrir passa pelo mesmo `start` de sempre, com a trava, as IAs permitidas e os limites.
        let next = r
            .moving()
            .filter(|(_, _, typed)| !typed)
            .map(|(_, id, _)| id);
        let next = next.and_then(|id| r.queue.iter().find(|c| c.id == id).cloned());
        if let Some(card) = next {
            let turn = self.order_turn(&r, &card);
            let sid = r.members[card.to].sid;
            let close = match turn {
                Turn::After(sid) => Some(sid),
                Turn::Now => sid.filter(|_| !self.in_mode(&r.members[card.to], card.edit)),
                Turn::Wait(_) => None,
            };
            if let Some(sid) = close {
                let keys = self.orders.keys.get(&sid).copied().unwrap_or_default();
                // Nunca fecha um terminal em que a pessoa está escrevendo.
                if keys.check(runs::now(), "").is_ok() && self.orders.closing.insert(sid) {
                    push(view, json!({"type":"orders_close","sid":sid}));
                }
            } else if turn == Turn::Now && sid.is_none() {
                self.orders.round = Some(r);
                let opened = self.order_open(&card, view);
                r = self.orders.round.take().unwrap();
                match opened {
                    Ok((sid, link)) => {
                        let m = &mut r.members[card.to];
                        (m.sid, m.link, m.native) = (Some(sid), link.or(m.link), None);
                        if let Err(why) = save(Some(&r), &self.orders.file) {
                            r.pause(why);
                        }
                    }
                    Err(why) => r.pause(why),
                }
            }
        }
        self.order_ears(&r);
        self.orders.listen(self.proxy.clone(), r.id);
        self.orders.round = Some(r);
    }
    fn order_open(&mut self, card: &Card, view: &WebView) -> Result<(u64, Option<u64>), String> {
        let r = self.orders.round.as_ref().unwrap();
        let (m, id) = (&r.members[card.to], r.project);
        let p = self.store.get(id)?;
        let task = self.tasks.get(p).filter(|t| t.created == r.task);
        let task = task.ok_or("A tarefa desta rodada foi concluída ou trocada.")?;
        let link = task.links.iter().find(|l| Some(l.id) == m.link);
        // Sem o número certo da conversa, o histórico da CLI deixaria a escolha em aberto.
        let known = link.filter(|l| {
            let dir = counts::profile(&m.agent);
            let native = l.native.as_deref().filter(|id| self.tasks.born(id));
            native
                .zip(dir)
                .is_some_and(|(id, dir)| counts::resumable(&m.agent, &dir, &p.path, id))
        });
        // A executora recebe pedidos completos e pode recomeçar. A mandante perderia o fio.
        if known.is_none() && card.to == 0 && m.link.is_some() {
            return Err(
                "A conversa da mandante não pode ser retomada. Encerre e comece outra rodada."
                    .into(),
            );
        }
        let mut request = json!({"op":"start","id":id,"text":m.agent,"edit":card.edit,"order":true,"measure":false});
        if let Some(l) = known {
            request["link"] = json!(l.id);
        } else {
            request["task"] = json!(true);
            let plan = &p.team.plan;
            let fits = |role: &str| plan.requested(role, &m.agent, card.edit).is_ok();
            // Conselheiro e revisor não editam no mapa. Para editar vale o papel de executor.
            let role = m.role.as_deref().filter(|r| fits(r));
            let role = role.or_else(|| Some("build").filter(|r| m.role.is_some() && fits(r)));
            if let Some(role) = role {
                request["role"] = json!(role);
            }
        }
        let sid = self.next;
        self.command(&request.to_string(), view)?;
        let s = self.sessions.get(&sid).ok_or("A sessão não abriu.")?;
        Ok((sid, s.link))
    }
    fn order_ears(&self, r: &Round) {
        let ear = |m: &Member| {
            let p = self.store.get(r.project).ok()?;
            Some(Ear {
                sid: m.sid?,
                agent: m.agent.clone(),
                profile: counts::profile(&m.agent)?,
                project: p.path.clone(),
                native: m.native.clone()?,
                code: m.code.clone().unwrap_or_default(),
            })
        };
        if let Ok(mut ears) = self.orders.ears.lock() {
            *ears = r.members.iter().filter_map(ear).collect();
        }
    }
    pub fn orders_heard(
        &mut self,
        id: u64,
        heard: Vec<(u64, String, crate::orders::Heard)>,
        view: &WebView,
    ) {
        let Some(r) = self.orders.round.as_mut().filter(|r| r.id == id) else {
            return;
        };
        let mut changed = false;
        for (sid, code, h) in heard {
            // A leitura foi feita fora da tela. O código pode ter mudado enquanto isso.
            let who = r
                .members
                .iter()
                .position(|m| m.sid == Some(sid) && m.code.as_deref().unwrap_or_default() == code);
            if let Some(who) = who {
                changed |= r.hear(who, &h);
            }
        }
        if changed {
            if let Err(why) = save(self.orders.round.as_ref(), &self.orders.file) {
                self.orders.round.as_mut().unwrap().pause(why);
            }
        }
        // O número da conversa pode chegar com o terminal parado.
        self.learn_all(view);
        self.order_step(view);
        if self.orders_view() != self.orders.shown {
            self.show_orders(view, None);
        }
    }
    pub fn order_gone(&mut self, sid: u64, view: &WebView) {
        self.orders.keys.remove(&sid);
        let meant = self.orders.closing.remove(&sid);
        let hit = self
            .orders
            .round
            .as_mut()
            .is_some_and(|r| r.gone(sid, meant));
        if hit {
            self.order_step(view);
            self.show_orders(view, None);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn typed(parts: &[&str]) -> u32 {
        parts
            .iter()
            .fold(Keys::default(), |k, s| k.after(s, 5))
            .count
    }
    #[test]
    fn knows_when_the_person_left_text_in_the_terminal() {
        assert_eq!(typed(&["o", "i"]), 2);
        assert_eq!(typed(&["oi", "\u{7f}", "\u{7f}", "\u{7f}"]), 0);
        assert_eq!(typed(&["oi", "\r"]), 0);
        assert_eq!(typed(&["oi", "\u{3}"]), 0);
        assert!(typed(&["\u{1b}[200~colado\u{1b}[201~"]) > 0);
        assert!(typed(&["\u{1b}[A"]) > 0 && typed(&["\u{1b}\r"]) > 0);
        // Respostas automáticas do terminal, foco e Esc.
        for auto in [
            "\u{1b}[?1;2c",
            "\u{1b}[12;4R",
            "\u{1b}]11;rgb:0e/10/14\u{1b}\\",
            "\u{1b}[I",
            "\u{1b}[O",
            "\u{1b}",
        ] {
            assert_eq!(Keys::default().after(auto, 5), Keys::default(), "{auto:?}");
        }
        let k = Keys::default().after("oi\r", 1000);
        assert!(k.check(1000 + QUIET - 1, "Codex").is_err());
        assert!(k.check(1000 + QUIET, "Codex").is_ok());
        assert!(k
            .after("a", 1000)
            .check(9_999_999, "Codex")
            .unwrap_err()
            .contains("Codex"));
    }
    #[test]
    fn the_file_keeps_numbers_only_and_never_comes_back_running() {
        let root = crate::tests::Scratch::new();
        let file = root.0.join("rodada-v1.dat");
        assert!(load(&file).is_none());
        let members = vec![
            Member::new("claude", None),
            Member::new("agy", Some("build".into())),
        ];
        let mut r = Round::begin(1, 2, 3, members, "Segredo da loja", Some(6)).unwrap();
        let id = r.moving().unwrap().1;
        r.write(id, "CODIGO", 1).unwrap();
        save(Some(&r), &file).unwrap();
        let mut raw = fs::read(&file).unwrap();
        let raw = String::from_utf8(crypt(&mut raw, false).unwrap()).unwrap();
        assert!(!raw.contains("Segredo") && !raw.contains("CODIGO"), "{raw}");
        let back = load(&file).unwrap();
        assert!(back.paused.is_some() && back.alone.is_none() && back.moving().is_none());
        assert_eq!(back.members[0].waiting, Some(id));
        save(None, &file).unwrap();
        assert!(load(&file).is_none());
        fs::write(&file, b"estragado").unwrap();
        assert!(load(&file).is_none());
    }
}
