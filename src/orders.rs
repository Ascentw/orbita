//! Uma IA manda, as outras executam, e o app leva as mensagens. Aqui ficam o combinado escrito,
//! a leitura estrita dos blocos e o estado da rodada. Nada daqui abre processo nem toca no disco.
//!
//! O texto de uma IA só vira texto de cartão. Nunca vira comando, argumento, caminho ou HTML.
use crate::draft::forbidden;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Maior texto de um cartão, como no Passar.
pub const LIMIT: usize = 1800;
/// O que o combinado pede. A folga até `LIMIT` evita recusar por pouco.
const ASKED: usize = 1500;
pub const MOST: u32 = 20;
const REPLY: usize = 256 * 1024;
const QUEUE: usize = 8;
const LOG: usize = 80;
/// O texto foi escrito no terminal e o Enter não veio.
const TYPED: u64 = 15_000;
/// O Enter foi dado e a mensagem não apareceu no registro da conversa.
const UNSEEN: u64 = 45_000;

/// Por que uma resposta não virou mensagem.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Flaw {
    Missing,
    WrongCode,
    Cut,
    TooBig,
    Malformed,
    NotLast,
}
impl Flaw {
    fn say(self) -> &'static str {
        match self {
            Flaw::Missing => "a resposta terminou sem o bloco",
            Flaw::WrongCode => "o bloco veio com um código que não é o desta mensagem",
            Flaw::Cut => "o bloco veio cortado, sem a linha final",
            Flaw::TooBig => "o bloco passou do tamanho combinado",
            Flaw::Malformed => "o bloco não seguiu o formato combinado",
            Flaw::NotLast => "havia texto depois do bloco",
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub enum Block {
    Request {
        to: usize,
        edit: bool,
        title: String,
        text: String,
    },
    Wait,
    Ask(String),
    Finish(String),
    Answer(String),
}
/// Uma linha só, sem controles nem marcas invisíveis. Igual ao oneLine da tela.
pub fn clean(s: &str) -> String {
    let plain: String = s
        .chars()
        .map(|c| if forbidden(c) { ' ' } else { c })
        .collect();
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn size(s: &str) -> usize {
    s.encode_utf16().count()
}
/// Texto que a pessoa conferiu, pronto para ir num cartão.
pub fn fit(text: &str) -> Result<String, String> {
    if text.chars().any(forbidden) {
        return Err("O texto tem quebras de linha ou caracteres não permitidos.".into());
    }
    if text.trim().is_empty() {
        return Err("O texto está vazio.".into());
    }
    if size(text) > LIMIT {
        return Err(format!("O texto passa de {LIMIT} caracteres."));
    }
    Ok(text.trim().to_owned())
}
const KEYS: [&str; 9] = [
    "tipo", "para", "modo", "titulo", "texto", "feito", "arquivos", "testes", "duvida",
];
fn plain(s: &str) -> String {
    let base = |c| match c {
        'á' | 'à' | 'â' | 'ã' => 'a',
        'é' | 'ê' => 'e',
        'í' => 'i',
        'ó' | 'ô' | 'õ' => 'o',
        'ú' => 'u',
        'ç' => 'c',
        c => c,
    };
    s.trim().to_lowercase().chars().map(base).collect()
}
fn fields(lines: &[&str]) -> Result<Vec<(&'static str, String)>, Flaw> {
    let mut found: Vec<(&'static str, String)> = Vec::new();
    for line in lines {
        // Depois de `texto:` tudo é texto, mesmo que pareça outro campo.
        let free = found.last().is_some_and(|(k, _)| *k == "texto");
        let split = line.split_once(':').filter(|_| !free);
        let known = split.and_then(|(k, v)| Some((*KEYS.iter().find(|n| **n == plain(k))?, v)));
        if let Some((k, v)) = known {
            if found.iter().any(|(n, _)| *n == k) {
                return Err(Flaw::Malformed);
            }
            found.push((k, v.trim().to_owned()));
        } else if let Some((_, v)) = found.last_mut().filter(|(k, _)| *k != "tipo") {
            v.push(' ');
            v.push_str(line);
        } else if !line.trim().is_empty() {
            return Err(Flaw::Malformed);
        }
    }
    for (_, v) in &mut found {
        *v = clean(v);
        if size(v) > LIMIT {
            return Err(Flaw::TooBig);
        }
    }
    Ok(found)
}
fn block(lines: &[&str], lead: bool, helpers: usize) -> Result<Block, Flaw> {
    let found = fields(lines)?;
    let get = |key: &str| {
        let value = found.iter().find(|(k, _)| *k == key).map(|(_, v)| v);
        value
            .filter(|v| !v.is_empty())
            .cloned()
            .ok_or(Flaw::Malformed)
    };
    let only = |keys: &[&str]| {
        let known = |(k, _): &(&str, String)| *k == "tipo" || keys.contains(k);
        found.iter().all(known).then_some(()).ok_or(Flaw::Malformed)
    };
    if found.first().is_none_or(|(k, _)| *k != "tipo") {
        return Err(Flaw::Malformed);
    }
    match (plain(&get("tipo")?).as_str(), lead) {
        ("pedido", true) => {
            only(&["para", "modo", "titulo", "texto"])?;
            let to = plain(&get("para")?);
            let to = (1..=helpers)
                .find(|n| to == format!("executora {n}"))
                .ok_or(Flaw::Malformed)?;
            let edit = match plain(&get("modo")?).as_str() {
                "revisao" => false,
                "edicao" => true,
                _ => return Err(Flaw::Malformed),
            };
            Ok(Block::Request {
                to,
                edit,
                title: get("titulo")?.chars().take(80).collect(),
                text: get("texto")?,
            })
        }
        ("espera", true) => only(&[]).map(|_| Block::Wait),
        ("conclusao", true) => only(&["texto"]).and_then(|_| get("texto").map(Block::Finish)),
        ("pergunta", _) => only(&["texto"]).and_then(|_| get("texto").map(Block::Ask)),
        ("resposta", false) => {
            only(&["feito", "arquivos", "testes", "duvida"])?;
            get("feito")?;
            let labels = [
                ("feito", "Feito"),
                ("arquivos", "Arquivos"),
                ("testes", "Testes"),
                ("duvida", "Dúvida"),
            ];
            let parts = labels.iter().filter_map(|(k, name)| {
                let value = get(k).ok()?;
                Some(format!("{name}: {value}"))
            });
            let text = parts.collect::<Vec<_>>().join(" | ");
            if size(&text) > LIMIT {
                return Err(Flaw::TooBig);
            }
            Ok(Block::Answer(text))
        }
        _ => Err(Flaw::Malformed),
    }
}
/// Lê os blocos do fim de uma resposta. `helpers`: quantas executoras há, quando quem falou
/// foi a mandante. O bloco precisa ter o código desta mensagem e ser a última coisa escrita.
pub fn parse(text: &str, code: &str, helpers: Option<usize>) -> Result<Vec<Block>, Flaw> {
    if text.len() > REPLY {
        return Err(Flaw::TooBig);
    }
    let (open, close) = (format!("[[ORBITA {code}]]"), format!("[[/ORBITA {code}]]"));
    let mark = |l: &str| l.starts_with("[[ORBITA ") || l.starts_with("[[/ORBITA ");
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let Some(mut at) = lines.iter().position(|l| *l == open) else {
        return Err(if lines.iter().any(|l| mark(l)) {
            Flaw::WrongCode
        } else {
            Flaw::Missing
        });
    };
    let mut blocks = Vec::new();
    while at < lines.len() {
        if lines[at].is_empty() {
            at += 1;
            continue;
        }
        if lines[at] != open {
            return Err(Flaw::NotLast);
        }
        let body = &lines[at + 1..];
        let end = body.iter().position(|l| mark(l)).ok_or(Flaw::Cut)?;
        if body[end] != close {
            return Err(Flaw::Cut);
        }
        blocks.push(block(
            &body[..end],
            helpers.is_some(),
            helpers.unwrap_or(0),
        )?);
        at += end + 2;
    }
    // Mais de um bloco só quando a mandante pede a executoras diferentes.
    let mut asked = Vec::new();
    for b in &blocks {
        match b {
            Block::Request { to, .. } if !asked.contains(to) => asked.push(*to),
            _ if blocks.len() == 1 => {}
            _ => return Err(Flaw::Malformed),
        }
    }
    Ok(blocks)
}

/// O que o registro da conversa mostra depois da última mensagem do app.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Heard {
    /// A mensagem com o código atual está no registro.
    pub delivered: bool,
    /// Há uma vez em andamento.
    pub open: bool,
    /// Última resposta completa e o que a distingue das outras.
    pub last: Option<(String, String)>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Phase {
    #[default]
    Free,
    Typed(u64),
    Sent(u64),
    Working,
    /// Não dá para saber se a mensagem chegou.
    Doubt,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Open,
    Request,
    Answer,
    Question,
    Remind,
    Lost,
    Person,
    Finish,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Card {
    pub id: u64,
    pub to: usize,
    pub from: usize,
    pub kind: Kind,
    pub edit: bool,
    pub title: String,
    pub text: String,
    /// Liberado pela pessoa ou pelo ritmo que ela escolheu.
    pub approved: bool,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Member {
    pub agent: String,
    /// Papel do mapa que dá modelo e esforço.
    pub role: Option<String>,
    /// Linha desta conversa na tarefa.
    pub link: Option<u64>,
    /// Cartão enviado que ainda não teve resposta.
    pub waiting: Option<u64>,
    #[serde(skip)]
    pub sid: Option<u64>,
    #[serde(skip)]
    pub native: Option<String>,
    #[serde(skip)]
    pub code: Option<String>,
    #[serde(skip)]
    pub phase: Phase,
    /// Há uma vez em andamento, pedida pelo app ou pela pessoa.
    #[serde(skip)]
    pub busy: bool,
    #[serde(skip)]
    heard: String,
    #[serde(skip)]
    reminded: bool,
}
impl Member {
    pub fn new(agent: &str, role: Option<String>) -> Self {
        Self {
            agent: agent.into(),
            role,
            ..Self::default()
        }
    }
    pub fn idle(&self) -> bool {
        self.phase == Phase::Free && !self.busy
    }
    fn state(&self) -> &'static str {
        match self.phase {
            Phase::Doubt => "doubt",
            Phase::Typed(_) | Phase::Sent(_) => "sending",
            Phase::Working => "working",
            Phase::Free if self.busy => "working",
            Phase::Free if self.sid.is_none() => "closed",
            Phase::Free => "free",
        }
    }
}
/// Só números e estados vão para o disco. Todo campo com texto leva `skip`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Round {
    pub id: u64,
    pub project: u64,
    /// Criação da tarefa, para não ligar a rodada a outra.
    pub task: u64,
    /// A mandante é a primeira.
    pub members: Vec<Member>,
    pub used: u32,
    next: u64,
    /// A mandante já deu a conclusão. Falta a pessoa aprovar.
    pub done: bool,
    /// Teto quando elas conversam sozinhas. Nunca volta ligado de um arquivo.
    #[serde(skip)]
    pub alone: Option<u32>,
    #[serde(skip)]
    pub paused: Option<String>,
    #[serde(skip)]
    pub reopened: bool,
    #[serde(skip)]
    pub asking: Option<String>,
    #[serde(skip)]
    pub conclusion: Option<String>,
    #[serde(skip)]
    pub queue: Vec<Card>,
    #[serde(skip)]
    log: Vec<Card>,
}
const FULL: &str = "O teto de envios foi alcançado. Confira antes de continuar.";
const GONE: &str = "Este cartão não vale mais. Confira o próximo.";
impl Round {
    pub fn begin(
        id: u64,
        project: u64,
        task: u64,
        members: Vec<Member>,
        goal: &str,
        alone: Option<u32>,
    ) -> Result<Self, String> {
        if !(2..=3).contains(&members.len()) {
            return Err("Escolha uma mandante e uma ou duas executoras.".into());
        }
        let mut round = Self {
            id,
            project,
            task,
            members,
            ..Self::default()
        };
        round.set_alone(alone)?;
        round.push(0, 0, Kind::Open, false, "Abertura", &fit(goal)?);
        round.queue[0].approved = true;
        Ok(round)
    }
    /// Volta parada e confirmando cada envio, sem texto nenhum e sem nada para enviar.
    pub fn reopen(mut self) -> Self {
        self.paused = (!self.done)
            .then(|| "O Órbita foi fechado no meio da rodada. Nada foi reenviado.".into());
        self.reopened = true;
        self
    }
    pub fn set_alone(&mut self, cap: Option<u32>) -> Result<(), String> {
        if cap.is_some_and(|n| !(1..=MOST).contains(&n)) {
            return Err(format!("Escolha de 1 a {MOST} envios."));
        }
        // A contagem recomeça: o teto vale para o que elas fizerem a partir desta escolha.
        self.alone = cap.map(|n| self.used + n);
        Ok(())
    }
    pub fn left(&self) -> Option<u32> {
        self.alone.map(|cap| cap.saturating_sub(self.used))
    }
    fn push(&mut self, from: usize, to: usize, kind: Kind, edit: bool, title: &str, text: &str) {
        self.next += 1;
        let card = Card {
            id: self.next,
            to,
            from,
            kind,
            edit,
            title: title.into(),
            text: text.into(),
            approved: false,
        };
        self.queue.push(card);
    }
    fn note(&mut self, card: Card) {
        self.log.push(card);
        let extra = self.log.len().saturating_sub(LOG);
        self.log.drain(..extra);
    }
    /// Toda parada desliga o ritmo sozinho. Quem quiser de novo escolhe de novo.
    pub fn pause(&mut self, why: impl Into<String>) {
        self.alone = None;
        for card in &mut self.queue {
            card.approved = false;
        }
        for m in &mut self.members {
            // O Enter não vai mais. O texto pode ter ficado no terminal.
            if matches!(m.phase, Phase::Typed(_)) {
                m.phase = Phase::Doubt;
            }
        }
        self.paused = Some(why.into());
    }
    /// Continua, sempre confirmando. O que ficou sem resposta não é reenviado: a mandante
    /// fica sabendo e decide.
    pub fn resume(&mut self) {
        if self.paused.take().is_none() {
            return;
        }
        let lost = |m: &Member| m.waiting.is_some() && (m.sid.is_none() || m.phase == Phase::Doubt);
        let mut names = Vec::new();
        let mut cleared = Vec::new();
        let mut lead = std::mem::take(&mut self.reopened);
        for (i, m) in self.members.iter_mut().enumerate() {
            if lost(m) || (m.sid.is_none() && m.phase != Phase::Free) {
                if i == 0 {
                    lead = true;
                } else if let Some(n) = m.waiting {
                    names.push(format!("pedido {n} para a executora {i}"));
                }
                m.waiting = None;
                m.code = None;
                m.phase = Phase::Free;
                cleared.push(i);
            }
        }
        self.queue
            .retain(|c| c.kind != Kind::Remind || !cleared.contains(&c.to));
        if self.done || self.asking.is_some() {
            return;
        }
        if lead || !names.is_empty() {
            self.queue
                .retain(|c| c.to != 0 || c.kind == Kind::Answer || c.kind == Kind::Question);
            let what = if names.is_empty() {
                "Nenhum pedido ficou sem resposta.".to_owned()
            } else {
                format!("Sem resposta confirmada: {}.", names.join(", "))
            };
            let text = format!("A rodada parou e voltou agora. {what} Confira o estado dos arquivos antes de repetir um pedido.");
            self.push(0, 0, Kind::Lost, false, "Retomada", &text);
        }
    }
    /// Primeiro cartão cuja destinatária está livre. `turn` diz se ela pode trabalhar no modo
    /// pedido agora; um cartão que espera a vez não segura os outros.
    pub fn pick(
        &self,
        turn: impl Fn(&Card) -> Result<(), String>,
    ) -> (Option<&Card>, Option<String>) {
        let mut wait = None;
        for card in &self.queue {
            if self.members[card.to].phase != Phase::Free {
                continue;
            }
            match turn(card) {
                Ok(()) => return (Some(card), None),
                Err(why) => wait = wait.or(Some((card, why))),
            }
        }
        match wait {
            Some((card, why)) => (Some(card), Some(why)),
            None => (None, None),
        }
    }
    pub fn stopped(&self) -> Result<(), String> {
        if self.paused.is_some() {
            return Err("A rodada está parada.".into());
        }
        if self.done {
            return Err("A mandante já concluiu esta rodada.".into());
        }
        Ok(())
    }
    /// `auto`: ninguém clicou, foi o ritmo escolhido.
    pub fn approve(&mut self, id: u64, text: &str, auto: bool) -> Result<(), String> {
        self.stopped()?;
        if auto && self.left().is_none() {
            return Err("Esta rodada pede a sua confirmação.".into());
        }
        if auto && self.left() == Some(0) {
            return Err(FULL.into());
        }
        let text = fit(text)?;
        let card = self.queue.iter_mut().find(|c| c.id == id).ok_or(GONE)?;
        card.text = text;
        card.approved = true;
        Ok(())
    }
    /// Marca o envio antes de ele acontecer e devolve o texto exato. Quem chama grava e só
    /// depois escreve no terminal: uma queda no meio nunca causa um segundo envio.
    pub fn write(&mut self, id: u64, code: &str, now: u64) -> Result<String, String> {
        self.stopped()?;
        let at = self.queue.iter().position(|c| c.id == id && c.approved);
        let at = at.ok_or(GONE)?;
        let to = self.queue[at].to;
        if self.members[to].phase != Phase::Free {
            return Err("A IA de destino ainda está ocupada.".into());
        }
        // O que a própria pessoa escreveu não gasta o teto das conversas entre elas.
        let own = matches!(self.queue[at].kind, Kind::Open | Kind::Person);
        if !own && self.left() == Some(0) {
            return Err(FULL.into());
        }
        let card = self.queue.remove(at);
        let text = self.message(&card, code);
        self.used += u32::from(!own);
        let m = &mut self.members[to];
        m.waiting = Some(card.id);
        m.code = Some(code.into());
        m.phase = Phase::Typed(now);
        self.note(card);
        Ok(text)
    }
    pub fn enter(&mut self, id: u64, now: u64) -> Result<usize, String> {
        self.stopped()?;
        let typed = |m: &Member| m.waiting == Some(id) && matches!(m.phase, Phase::Typed(_));
        let who = self.members.iter().position(typed).ok_or(GONE)?;
        self.members[who].phase = Phase::Sent(now);
        Ok(who)
    }
    /// Elas querem continuar e o teto acabou. Para e devolve a escolha à pessoa.
    pub fn capped(&mut self) -> bool {
        let own = |c: &Card| matches!(c.kind, Kind::Open | Kind::Person);
        let full = self.left() == Some(0) && self.queue.iter().any(|c| !own(c));
        if full && self.stopped().is_ok() {
            self.pause(FULL);
            return true;
        }
        false
    }
    /// Passou do prazo sem prova de entrega? Para e conta, sem tentar de novo.
    pub fn overdue(&mut self, now: u64) -> bool {
        let late = self.members.iter().position(|m| match m.phase {
            Phase::Typed(at) => now > at + TYPED,
            Phase::Sent(at) => now > at + UNSEEN,
            _ => false,
        });
        let Some(who) = late.filter(|_| self.paused.is_none()) else {
            return false;
        };
        let typed = matches!(self.members[who].phase, Phase::Typed(_));
        self.members[who].phase = Phase::Doubt;
        let name = self.name(who);
        self.pause(if typed {
            format!("O texto está no terminal de {name}, sem enviar. Confira o que há na tela.")
        } else {
            format!("Não deu para confirmar que a mensagem chegou a {name}. Confira o terminal. Nada foi repetido.")
        });
        true
    }
    /// O terminal de uma participante fechou.
    pub fn gone(&mut self, sid: u64, meant: bool) -> bool {
        let Some(who) = self.members.iter().position(|m| m.sid == Some(sid)) else {
            return false;
        };
        let name = self.name(who);
        let m = &mut self.members[who];
        let lost = !m.idle() || m.waiting.is_some();
        (m.sid, m.busy) = (None, false);
        if m.phase != Phase::Free {
            m.phase = Phase::Doubt;
        }
        if !self.done && self.paused.is_none() && !meant && (lost || who == 0) {
            self.pause(format!("O terminal de {name} fechou no meio da rodada."));
        }
        true
    }
    pub fn name(&self, who: usize) -> String {
        let agent = crate::policy::name(&self.members[who].agent).unwrap_or("IA");
        if who == 0 {
            format!("{agent}, a mandante")
        } else {
            format!("{agent}, executora {who}")
        }
    }
    /// Trata o que o registro mostrou. Diz se algo mudou.
    pub fn hear(&mut self, who: usize, h: &Heard) -> bool {
        let helpers = self.members.len() - 1;
        let done = self.done;
        let m = &mut self.members[who];
        let mut changed = m.busy != h.open;
        m.busy = h.open;
        if m.code.is_some() && h.delivered && !matches!(m.phase, Phase::Working | Phase::Free) {
            m.phase = Phase::Working;
            changed = true;
        }
        let Some((key, text)) = h.last.as_ref().filter(|_| !h.open) else {
            return changed;
        };
        if !matches!(m.phase, Phase::Working | Phase::Free) || m.heard == *key {
            return changed;
        }
        // Sem código pendente, é conversa da pessoa com a CLI. Não é assunto da rodada.
        let Some(code) = m.code.clone() else {
            return changed;
        };
        m.heard = key.clone();
        m.phase = Phase::Free;
        if done {
            m.code = None;
            m.waiting = None;
            return true;
        }
        let read = parse(text, &code, (who == 0).then_some(helpers));
        let full = |b: &Vec<Block>| self.queue.len() + b.len() > QUEUE;
        let read = match read {
            Ok(b) if full(&b) => Err(Flaw::Malformed),
            // Esperar quando ninguém trabalha deixaria a rodada parada para sempre.
            Ok(b) if b == [Block::Wait] && !self.pending() => Err(Flaw::Missing),
            other => other,
        };
        self.queue
            .retain(|c| !(c.kind == Kind::Remind && c.to == who));
        match read {
            Err(flaw) => self.remind(who, flaw),
            Ok(blocks) => {
                let m = &mut self.members[who];
                (m.code, m.waiting, m.reminded) = (None, None, false);
                for b in blocks {
                    self.take(who, b);
                }
            }
        }
        true
    }
    /// Alguma executora ainda deve resposta, ou há cartão a caminho?
    fn pending(&self) -> bool {
        !self.queue.is_empty() || self.members[1..].iter().any(|m| m.waiting.is_some())
    }
    fn remind(&mut self, who: usize, flaw: Flaw) {
        let again = std::mem::replace(&mut self.members[who].reminded, true);
        let text = format!("A última resposta não pôde ser entregue: {}. Envie de novo só o bloco, com o código novo.", flaw.say());
        self.push(
            who,
            who,
            Kind::Remind,
            self.mode_of(who),
            "Pedir o bloco de novo",
            &text,
        );
        if again && self.alone.is_some() {
            self.pause(format!(
                "{} respondeu duas vezes fora do combinado.",
                self.name(who)
            ));
        }
    }
    /// O lembrete vai para a mesma sessão, no modo em que ela está.
    fn mode_of(&self, who: usize) -> bool {
        let waiting = self.members[who].waiting;
        self.log.iter().any(|c| Some(c.id) == waiting && c.edit)
    }
    fn take(&mut self, who: usize, b: Block) {
        match b {
            Block::Request {
                to,
                edit,
                title,
                text,
            } => self.push(0, to, Kind::Request, edit, &title, &text),
            Block::Wait => {}
            Block::Ask(text) if who == 0 => self.asking = Some(text),
            Block::Ask(text) => self.push(who, 0, Kind::Question, false, "Pergunta", &text),
            Block::Answer(text) => self.push(who, 0, Kind::Answer, false, "Resposta", &text),
            Block::Finish(text) => {
                self.queue.clear();
                self.next += 1;
                self.note(Card {
                    id: self.next,
                    to: 0,
                    from: 0,
                    kind: Kind::Finish,
                    edit: false,
                    title: "Conclusão".into(),
                    text: text.clone(),
                    approved: false,
                });
                self.conclusion = Some(text);
                self.done = true;
                self.alone = None;
            }
        }
    }
    /// A pessoa respondeu à mandante ou pediu um ajuste depois da conclusão.
    pub fn person(&mut self, text: &str) -> Result<(), String> {
        let text = fit(text)?;
        if self.paused.is_some() {
            return Err("A rodada está parada.".into());
        }
        let title = if self.asking.take().is_some() {
            "Sua resposta"
        } else if self.done {
            "Seu ajuste"
        } else {
            return Err("A mandante não está esperando por você.".into());
        };
        self.done = false;
        self.conclusion = None;
        self.push(0, 0, Kind::Person, false, title, &text);
        let card = self.queue.last_mut().unwrap();
        card.approved = true;
        Ok(())
    }
    /// Texto exato que vai ao terminal, em uma linha. Termina sempre no código, para a tela
    /// conferir que ele está no lugar certo antes do Enter.
    pub fn message(&self, card: &Card, code: &str) -> String {
        let rules = "Escreva o bloco em texto simples, fora de cerca de código, com cada item em sua linha e nada depois. O sinal ⏎ indica quebra de linha.";
        let end = format!("[[/ORBITA {code}]]");
        if card.to > 0 {
            let again = card.kind == Kind::Remind;
            let mode = if card.edit {
                "edição, você pode alterar arquivos do projeto dentro deste pedido"
            } else {
                "revisão, só leia e não altere arquivos"
            };
            let what = if again {
                card.text.clone()
            } else {
                format!(
                    "Você é a executora {} de uma rodada no Órbita. A mandante é outra IA, {}. Pedido {}, {}: {} | Modo: {mode}. Faça só este pedido, não chame outra IA e não abra plano para aprovação.",
                    card.to, self.agent(0), card.id, card.title, card.text
                )
            };
            return format!(
                "{what} | Se travar, em vez de resposta use tipo: pergunta e texto: sua dúvida. {rules} Some até {ASKED} letras, sem segredos. | Termine assim: [[ORBITA {code}]] ⏎ tipo: resposta ⏎ feito: o que mudou ou o que encontrou ⏎ arquivos: quais ⏎ testes: como conferiu e o resultado ⏎ dúvida: o que falta decidir, ou nenhuma ⏎ {end}"
            );
        }
        let sample = format!("[[ORBITA {code}]] ⏎ tipo: pedido ⏎ para: executora 1 ⏎ modo: revisão ⏎ título: em poucas palavras ⏎ texto: o que fazer, em quais arquivos e como conferir ⏎ {end}");
        let forms = format!("Outros blocos, com o mesmo começo e fim: tipo: conclusão e texto: o resultado e como foi conferido, para encerrar; tipo: pergunta e texto: a dúvida, para falar com a pessoa; só tipo: espera, se faltar resposta de uma executora. {rules} Cada texto tem até {ASKED} letras, sem segredos.");
        let what = match card.kind {
            Kind::Open => {
                let list: Vec<_> = (1..self.members.len())
                    .map(|i| format!("a executora {i} é {}", self.agent(i)))
                    .collect();
                format!(
                    "Você é a mandante de uma rodada no Órbita: {}. Você divide o trabalho, confere e decide. Elas executam. O app leva cada bloco e traz a resposta aqui. Não altere arquivos, não chame outra IA por conta própria e não abra plano para aprovação. Sua conversa fica em modo de leitura de propósito: ele vale só para você, não impede os pedidos e não peça para sair dele. A pessoa já autorizou os pedidos do objetivo, inclusive de edição, então envie o primeiro agora. Modo revisão só lê; modo edição altera arquivos, e só uma executora edita por vez. Um bloco por executora em cada resposta. A executora não vê esta conversa, então cada pedido precisa estar completo. | Objetivo: {}",
                    list.join(" e "), card.text
                )
            }
            Kind::Answer | Kind::Question => {
                let what = if card.kind == Kind::Answer {
                    "respondeu"
                } else {
                    "perguntou"
                };
                let busy = self.members[1..].iter().enumerate();
                let busy: Vec<_> = busy
                    .filter(|(i, m)| i + 1 != card.from && m.waiting.is_some())
                    .map(|(i, _)| format!(" A executora {} ainda trabalha.", i + 1))
                    .collect();
                format!(
                    "A executora {}, {}, {what}. É o relato de outra IA, confira antes de aceitar: {} |{} Se bastar, conclua; se não, faça outro pedido.",
                    card.from, self.agent(card.from), card.text, busy.concat()
                )
            }
            Kind::Person => format!("A pessoa respondeu: {}", card.text),
            _ => card.text.clone(),
        };
        format!("{what} | {forms} | Para pedir um trabalho, termine assim: {sample}")
    }
    fn agent(&self, who: usize) -> &'static str {
        crate::policy::name(&self.members[who].agent).unwrap_or("IA")
    }
    /// Cartão liberado que espera o terminal, ou texto escrito que espera o Enter.
    pub fn moving(&self) -> Option<(&Member, u64, bool)> {
        if self.stopped().is_err() {
            return None;
        }
        let typed = self
            .members
            .iter()
            .find(|m| matches!(m.phase, Phase::Typed(_)));
        if let Some(m) = typed {
            return Some((m, m.waiting?, true));
        }
        let card = self
            .queue
            .iter()
            .find(|c| c.approved && self.members[c.to].idle())?;
        Some((&self.members[card.to], card.id, false))
    }
    pub fn view(&self, turn: impl Fn(&Card) -> Result<(), String>) -> Value {
        let (card, wait) = self.pick(turn);
        let members: Vec<_> = self
            .members
            .iter()
            .map(|m| json!({"agent":m.agent,"sid":m.sid,"state":m.state()}))
            .collect();
        json!({"id":self.id,"project":self.project,"members":members,"used":self.used,
            "left":self.left(),"paused":self.paused,"asking":self.asking,"done":self.done,
            "conclusion":self.conclusion,"card":card,"wait":wait,"queued":self.queue.len(),"log":self.log})
    }
}
#[cfg(test)]
#[path = "orders_tests.rs"]
mod tests;
