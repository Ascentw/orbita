use super::*;
const C: &str = "AB12CD34EF56";
fn wrap(code: &str, body: &str) -> String {
    format!("Pensei nisto.\n\n[[ORBITA {code}]]\n{body}\n[[/ORBITA {code}]]\n")
}
fn ask(n: usize, mode: &str) -> String {
    format!("tipo: pedido\npara: executora {n}\nmodo: {mode}\ntítulo: Filtro {n}\ntexto: Ver o filtro.\nFeito: não é campo")
}
const DONE: &str = "tipo: resposta\nfeito: filtro pronto\narquivos: web/filtro.js\ntestes: 12 passaram\ndúvida: nenhuma";
#[test]
fn a_block_is_read_only_when_it_is_exact_and_last() {
    let lead = |t: &str| parse(t, C, Some(2));
    let good = lead(&wrap(C, &ask(1, "revisão"))).unwrap();
    assert_eq!(
        good,
        [Block::Request {
            to: 1,
            edit: false,
            title: "Filtro 1".into(),
            text: "Ver o filtro. Feito: não é campo".into()
        }]
    );
    let two =
        wrap(C, &ask(1, "revisão")) + &wrap(C, &ask(2, "edição")).replace("Pensei nisto.", "");
    assert_eq!(lead(&two).unwrap().len(), 2);
    for (text, flaw) in [
        ("Tudo certo.".to_owned(), Flaw::Missing),
        (wrap("000000000000", &ask(1, "revisão")), Flaw::WrongCode),
        (
            wrap(C, &ask(1, "revisão")).replace("[[/ORBITA", "[[/"),
            Flaw::Cut,
        ),
        (wrap(C, &ask(1, "revisão")) + "Aguardo.", Flaw::NotLast),
        (
            wrap(C, &ask(1, "revisão")).replace("[[", "> [["),
            Flaw::Missing,
        ),
        (wrap(C, &ask(3, "revisão")), Flaw::Malformed),
        (wrap(C, &ask(0, "revisão")), Flaw::Malformed),
        (wrap(C, &ask(1, "tudo")), Flaw::Malformed),
        (wrap(C, DONE), Flaw::Malformed),
        (wrap(C, "tipo: comando\ntexto: rm"), Flaw::Malformed),
        (wrap(C, "tipo: conclusão"), Flaw::Malformed),
        (wrap(C, "tipo: espera\ntexto: x"), Flaw::Malformed),
        (
            wrap(C, "tipo: conclusão\ntexto: a\npara: executora 1").replace("texto: a\n", ""),
            Flaw::Malformed,
        ),
        (
            wrap(
                C,
                &format!("tipo: conclusão\ntexto: {}", "a".repeat(LIMIT + 1)),
            ),
            Flaw::TooBig,
        ),
        ("a".repeat(REPLY + 1), Flaw::TooBig),
        // A mesma executora duas vezes, ou conclusão junto de pedido.
        (
            wrap(C, &ask(1, "revisão")) + &wrap(C, &ask(1, "revisão")).replace("Pensei nisto.", ""),
            Flaw::Malformed,
        ),
        (
            wrap(C, &ask(1, "revisão"))
                + &wrap(C, "tipo: conclusão\ntexto: fim").replace("Pensei nisto.", ""),
            Flaw::Malformed,
        ),
        // Bloco de outro código escondido dentro do certo.
        (
            wrap(
                C,
                &format!("tipo: conclusão\ntexto: x\n[[ORBITA {}]]", "0".repeat(12)),
            ),
            Flaw::Cut,
        ),
    ] {
        assert_eq!(lead(&text), Err(flaw), "{}", &text[..text.len().min(200)]);
    }
    // Um bloco antigo citado no meio do texto não atrapalha o de agora.
    let quoted = wrap("000000000000", &ask(2, "edição")) + &wrap(C, "tipo: conclusão\ntexto: fim");
    assert_eq!(lead(&quoted).unwrap(), [Block::Finish("fim".into())]);
    let helper = |t: &str| parse(t, C, None);
    assert_eq!(
        helper(&wrap(C, DONE)).unwrap(),
        [Block::Answer("Feito: filtro pronto | Arquivos: web/filtro.js | Testes: 12 passaram | Dúvida: nenhuma".into())]
    );
    assert_eq!(helper(&wrap(C, &ask(1, "revisão"))), Err(Flaw::Malformed));
    assert_eq!(
        helper(&wrap(C, "tipo: conclusão\ntexto: fim")),
        Err(Flaw::Malformed)
    );
    // Controle e marca invisível viram espaço. HTML e barra continuam sendo só texto.
    let odd = helper(&wrap(
        C,
        "tipo: resposta\nfeito: a\u{1b}[31m\u{202e}b <img src=x> /exit",
    ))
    .unwrap();
    assert_eq!(
        odd,
        [Block::Answer("Feito: a [31m b <img src=x> /exit".into())]
    );
}
/// Faz o papel do app e das CLIs, sem processo nenhum.
struct World {
    r: Round,
    now: u64,
    turns: u64,
    sent: Vec<(usize, String)>,
}
impl World {
    fn new(agents: &[&str], alone: Option<u32>) -> Self {
        let members = agents.iter().map(|a| Member::new(a, None)).collect();
        let mut r = Round::begin(7, 1, 9, members, "Criar um filtro", alone).unwrap();
        for (i, m) in r.members.iter_mut().enumerate() {
            m.sid = Some(10 + i as u64);
        }
        World {
            r,
            now: 1000,
            turns: 0,
            sent: vec![],
        }
    }
    fn code(&self) -> String {
        format!("{:012X}", self.sent.len() + 1)
    }
    /// Entrega o cartão liberado, com o registro da CLI confirmando.
    fn deliver(&mut self) -> usize {
        let (_, id, typed) = self.r.moving().expect("nada para enviar");
        assert!(!typed);
        let code = self.code();
        let text = self.r.write(id, &code, self.now).unwrap();
        let who = self.r.enter(id, self.now).unwrap();
        assert!(text.contains(&code) && text.ends_with(&format!("[[/ORBITA {code}]]")));
        assert!(!text.chars().any(forbidden));
        self.sent.push((who, text));
        let h = Heard {
            delivered: true,
            open: true,
            last: None,
        };
        assert!(self.r.hear(who, &h));
        who
    }
    fn next(&self) -> Card {
        self.r.pick(|_| Ok(())).0.expect("sem cartão").clone()
    }
    fn send(&mut self, auto: bool) -> usize {
        let card = self.next();
        self.r.approve(card.id, &card.text, auto).unwrap();
        self.deliver()
    }
    fn raw(&mut self, who: usize, text: &str) -> bool {
        self.turns += 1;
        let last = Some((format!("t{}", self.turns), text.to_owned()));
        self.r.hear(
            who,
            &Heard {
                delivered: true,
                open: false,
                last,
            },
        )
    }
    fn reply(&mut self, who: usize, body: &str) {
        let code = self.r.members[who].code.clone().unwrap();
        assert!(self.raw(who, &wrap(&code, body)));
    }
}
#[test]
fn a_whole_round_in_each_role_for_the_three_ais() {
    let ids = ["claude", "codex", "agy"];
    for turn in 0..3 {
        let agents = [ids[turn], ids[(turn + 1) % 3], ids[(turn + 2) % 3]];
        let mut w = World::new(&agents, None);
        assert_eq!(w.deliver(), 0);
        assert_eq!(w.r.used, 0);
        let both = |code: &str| {
            wrap(code, &ask(1, "edição"))
                + &wrap(code, &ask(2, "revisão")).replace("Pensei nisto.", "")
        };
        w.raw(0, &both(&w.code_of(0)));
        // As duas trabalham ao mesmo tempo.
        assert_eq!((w.send(false), w.send(false)), (1, 2));
        assert_eq!(w.r.members[1].state(), "working");
        assert_eq!(w.r.members[2].state(), "working");
        w.reply(2, "tipo: pergunta\ntexto: Qual fuso?");
        assert_eq!(w.next().kind, Kind::Question);
        assert_eq!(w.send(false), 0);
        assert!(w
            .sent
            .last()
            .unwrap()
            .1
            .contains("A executora 1 ainda trabalha."));
        // A resposta da outra espera a mandante terminar.
        w.reply(1, DONE);
        assert!(w.r.pick(|_| Ok(())).0.is_none());
        w.reply(0, "tipo: pedido\npara: executora 2\nmodo: revisão\ntítulo: Fuso\ntexto: Use a data local.");
        assert_eq!(w.send(false), 0, "a resposta que já esperava vai antes");
        assert_eq!(w.send(false), 2);
        w.reply(0, "tipo: espera");
        w.reply(2, DONE);
        assert_eq!(w.send(false), 0);
        w.reply(0, "tipo: conclusão\ntexto: Filtro pronto e testado.");
        assert!(w.r.done);
        assert_eq!(w.r.conclusion.as_deref(), Some("Filtro pronto e testado."));
        assert_eq!(w.r.used, 6);
        assert!(w.r.approve(1, "x", false).is_err());
    }
}
impl World {
    fn code_of(&self, who: usize) -> String {
        self.r.members[who].code.clone().unwrap()
    }
}
#[test]
fn a_repeated_or_borrowed_block_does_nothing() {
    let mut w = World::new(&["claude", "codex"], None);
    w.deliver();
    let first = wrap(&w.code_of(0), &ask(1, "revisão"));
    w.raw(0, &first);
    assert_eq!(w.r.queue.len(), 1);
    // A mesma resposta, e depois a mesma mensagem em outra vez.
    let again = Heard {
        delivered: true,
        open: false,
        last: Some(("t1".into(), first.clone())),
    };
    assert!(!w.r.hear(0, &again));
    w.raw(0, &first);
    assert_eq!(w.r.queue.len(), 1);
    w.send(false);
    // A executora devolve o bloco da mandante, com o código da mandante.
    w.raw(1, &first);
    assert_eq!(w.next().kind, Kind::Remind);
    assert_eq!(w.next().to, 1);
}
#[test]
fn a_bad_answer_asks_again_once_and_then_stops_alone() {
    let mut w = World::new(&["claude", "agy"], Some(6));
    w.deliver();
    w.raw(0, "Vou pensar.");
    let card = w.next();
    assert_eq!((card.kind, card.to), (Kind::Remind, 0));
    assert!(card.text.contains("terminou sem o bloco"));
    // A pessoa conversou no terminal e a resposta certa veio antes do lembrete.
    w.reply(0, &ask(1, "revisão"));
    assert_eq!(w.next().kind, Kind::Request);
    w.send(true);
    w.raw(1, "Feito.");
    w.send(true);
    assert!(w.sent.last().unwrap().1.contains("tipo: resposta"));
    w.raw(1, "Feito mesmo.");
    assert!(w.r.paused.as_deref().unwrap().contains("duas vezes"));
    assert_eq!(w.r.alone, None);
}
#[test]
fn waiting_for_nobody_is_not_accepted() {
    let mut w = World::new(&["claude", "agy"], None);
    w.deliver();
    w.reply(0, "tipo: espera");
    assert_eq!(w.next().kind, Kind::Remind);
}
#[test]
fn the_cap_stops_and_only_the_person_starts_again() {
    let mut w = World::new(&["claude", "codex"], Some(2));
    w.deliver();
    assert_eq!(w.r.left(), Some(2));
    w.reply(0, &ask(1, "revisão"));
    w.send(true);
    w.reply(1, DONE);
    w.send(true);
    w.reply(0, &ask(1, "revisão"));
    let card = w.next();
    assert_eq!(w.r.approve(card.id, &card.text, true), Err(FULL.into()));
    assert!(w.r.capped());
    assert_eq!((w.r.paused.as_deref(), w.r.alone), (Some(FULL), None));
    w.r.resume();
    assert!(
        w.r.approve(card.id, &card.text, true).is_err(),
        "sozinha não volta"
    );
    w.send(false);
    assert_eq!(w.r.used, 3);
    for bad in [0, MOST + 1] {
        assert!(w.r.set_alone(Some(bad)).is_err());
    }
    w.r.set_alone(Some(MOST)).unwrap();
    assert_eq!(w.r.left(), Some(MOST));
}
#[test]
fn two_approved_cards_never_pass_the_cap() {
    let mut w = World::new(&["claude", "codex", "agy"], Some(1));
    w.deliver();
    let code = w.code_of(0);
    w.raw(
        0,
        &(wrap(&code, &ask(1, "revisão"))
            + &wrap(&code, &ask(2, "revisão")).replace("Pensei nisto.", "")),
    );
    for c in w.r.queue.clone() {
        w.r.approve(c.id, &c.text, true).unwrap();
    }
    w.deliver();
    let id = w.r.moving().unwrap().1;
    assert!(w.r.write(id, "X", 1).is_err());
    assert_eq!(w.r.used, 1);
}
#[test]
fn stop_holds_every_send_and_keeps_the_answers() {
    let mut w = World::new(&["claude", "codex"], Some(6));
    w.deliver();
    w.reply(0, &ask(1, "revisão"));
    let card = w.next();
    w.r.approve(card.id, &card.text, true).unwrap();
    w.r.pause("Você parou a rodada.");
    assert!(w.r.moving().is_none());
    assert!(w.r.write(card.id, "X", 1).is_err());
    assert!(w.r.approve(card.id, &card.text, false).is_err());
    w.r.resume();
    assert!(w.r.moving().is_none(), "a liberação antiga não vale mais");
    w.send(false);
    // Parada depois do envio: a resposta ainda chega, e nada sai.
    w.r.pause("Você parou a rodada.");
    w.reply(1, DONE);
    assert_eq!(w.next().kind, Kind::Answer);
    assert!(w.r.moving().is_none());
}
#[test]
fn stopping_between_text_and_enter_never_presses_enter() {
    let mut w = World::new(&["claude", "codex"], None);
    let id = w.r.moving().unwrap().1;
    w.r.write(id, C, 1).unwrap();
    assert!(w.r.moving().unwrap().2);
    w.r.pause("Você parou a rodada.");
    assert!(w.r.enter(id, 2).is_err());
    assert_eq!(w.r.members[0].phase, Phase::Doubt);
    w.r.resume();
    assert!(w.r.enter(id, 3).is_err());
    assert_eq!(w.next().kind, Kind::Lost);
}
#[test]
fn unproven_delivery_stops_without_a_second_send() {
    for enter in [false, true] {
        let mut w = World::new(&["claude", "codex"], None);
        w.deliver();
        w.reply(0, &ask(1, "revisão"));
        let card = w.next();
        w.r.approve(card.id, &card.text, false).unwrap();
        w.r.write(card.id, C, 1000).unwrap();
        if enter {
            w.r.enter(card.id, 1000).unwrap();
        }
        assert!(!w.r.overdue(1000 + TYPED));
        assert!(w.r.overdue(1001 + UNSEEN));
        assert!(w.r.paused.is_some());
        // Chegou depois: vale, sem novo envio.
        let mut late = w.r.clone();
        late.hear(
            1,
            &Heard {
                delivered: true,
                open: true,
                last: None,
            },
        );
        late.resume();
        assert_eq!(late.members[1].phase, Phase::Working);
        assert!(late.queue.is_empty());
        // Não chegou: quem decide é a mandante.
        w.r.resume();
        assert_eq!((w.next().kind, w.next().to), (Kind::Lost, 0));
        assert!(w.next().text.contains("pedido 2 para a executora 1"));
        assert!(w.r.moving().is_none());
    }
}
#[test]
fn a_crash_brings_the_round_back_stopped_and_without_text() {
    let mut w = World::new(&["claude", "codex"], Some(6));
    w.deliver();
    w.reply(0, &ask(1, "revisão"));
    w.send(true);
    let saved = serde_json::to_string(&w.r).unwrap();
    for secret in ["filtro", "Filtro", "Ver", "ORBITA", &w.code_of(1)] {
        assert!(!saved.contains(secret), "{secret}: {saved}");
    }
    let mut r = serde_json::from_str::<Round>(&saved).unwrap().reopen();
    assert!(r.paused.is_some() && r.alone.is_none() && r.queue.is_empty());
    assert!(r.moving().is_none());
    assert_eq!(r.members[1].waiting, Some(2));
    r.resume();
    let (card, _) = r.pick(|_| Ok(()));
    let card = card.unwrap().clone();
    assert_eq!((card.kind, card.to, r.queue.len()), (Kind::Lost, 0, 1));
    assert!(card.text.contains("pedido 2"));
    assert!(r.moving().is_none(), "espera a pessoa");
    r.approve(card.id, &card.text, false).unwrap();
    assert!(r.moving().is_some());
}
#[test]
fn a_finished_round_comes_back_only_to_be_approved() {
    let mut w = World::new(&["claude", "codex"], None);
    w.deliver();
    w.reply(0, "tipo: conclusão\ntexto: Pronto.");
    let saved = serde_json::to_string(&w.r).unwrap();
    assert!(!saved.contains("Pronto"));
    let mut r = serde_json::from_str::<Round>(&saved).unwrap().reopen();
    assert!(r.done && r.paused.is_none() && r.moving().is_none());
    r.person("Troque o título.").unwrap();
    assert!(!r.done && r.moving().is_some());
}
#[test]
fn the_lead_can_ask_the_person_and_take_an_adjustment() {
    let mut w = World::new(&["claude", "codex"], Some(1));
    w.deliver();
    assert!(w.r.person("oi").is_err());
    w.reply(0, "tipo: pergunta\ntexto: Azul ou verde?");
    assert_eq!(w.r.asking.as_deref(), Some("Azul ou verde?"));
    w.r.person("Verde").unwrap();
    w.deliver();
    assert!(w
        .sent
        .last()
        .unwrap()
        .1
        .starts_with("A pessoa respondeu: Verde |"));
    assert_eq!(w.r.used, 0, "o que a pessoa escreve não gasta o teto");
}
#[test]
fn an_edit_waits_its_turn_without_holding_the_others() {
    let mut w = World::new(&["claude", "codex", "agy"], None);
    w.deliver();
    let code = w.code_of(0);
    w.raw(
        0,
        &(wrap(&code, &ask(1, "edição"))
            + &wrap(&code, &ask(2, "revisão")).replace("Pensei nisto.", "")),
    );
    let turn = |c: &Card| {
        if c.edit {
            Err("Espera a vez.".to_string())
        } else {
            Ok(())
        }
    };
    let (card, wait) = w.r.pick(turn);
    assert_eq!((card.unwrap().to, wait), (2, None));
    w.r.queue.retain(|c| c.edit);
    let (card, wait) = w.r.pick(turn);
    assert_eq!(
        (card.unwrap().to, wait.as_deref()),
        (1, Some("Espera a vez."))
    );
}
#[test]
fn a_closed_terminal_stops_the_round_only_when_it_matters() {
    let mut w = World::new(&["claude", "codex"], None);
    w.deliver();
    let mut idle = w.r.clone();
    assert!(idle.gone(11, false) && idle.paused.is_none());
    assert!(!idle.gone(99, false));
    assert!(idle.gone(10, false) && idle.paused.unwrap().contains("Claude Code, a mandante"));
    w.reply(0, &ask(1, "revisão"));
    w.send(false);
    w.r.gone(11, false);
    assert!(w.r.paused.is_some());
    w.r.resume();
    assert_eq!(w.next().kind, Kind::Lost);
}
#[test]
fn the_person_chatting_in_the_terminal_is_not_the_round() {
    let mut w = World::new(&["claude", "codex"], None);
    w.deliver();
    w.reply(0, &ask(1, "revisão"));
    w.r.hear(
        0,
        &Heard {
            delivered: false,
            open: true,
            last: None,
        },
    );
    assert!(!w.r.members[0].idle());
    w.raw(0, "Conversa livre.");
    assert!(w.r.members[0].idle());
    assert_eq!(w.r.queue.len(), 1);
}
#[test]
fn reviewed_text_is_checked_again() {
    let mut w = World::new(&["claude", "codex"], None);
    w.deliver();
    w.reply(0, &ask(1, "revisão"));
    let id = w.next().id;
    for bad in ["", "  ", "a\nb", "a\u{1b}[A", &"a".repeat(LIMIT + 1)] {
        assert!(w.r.approve(id, bad, false).is_err());
    }
    assert!(w.r.approve(id + 9, "ok", false).is_err());
    w.r.approve(id, "Outro texto", false).unwrap();
    w.deliver();
    assert!(w.sent.last().unwrap().1.contains("Outro texto"));
}
/// Os textos exatos que as IAs recebem. Rode com `--nocapture` para ver todos.
#[test]
fn the_exact_words_sent_to_each_ai() {
    let mut w = World::new(&["claude", "codex", "agy"], None);
    w.deliver();
    let code = w.code_of(0);
    w.raw(
        0,
        &(wrap(&code, &ask(1, "edição"))
            + &wrap(&code, &ask(2, "revisão")).replace("Pensei nisto.", "")),
    );
    w.send(false);
    w.send(false);
    w.reply(1, DONE);
    w.send(false);
    w.raw(0, "sem bloco");
    w.send(false);
    w.raw(2, "sem bloco");
    w.send(false);
    for (who, text) in &w.sent {
        println!("\n--- para {who} · {} caracteres\n{text}", size(text));
        assert!(size(text) < 4000);
    }
    assert!(w.sent[0]
        .1
        .contains("a executora 1 é Codex e a executora 2 é Antigravity"));
    assert!(w.sent[1].1.contains("Modo: edição"));
    assert!(w.sent[2].1.contains("Modo: revisão, só leia"));
}
#[test]
fn the_lead_is_told_that_reading_only_is_on_purpose() {
    // Uma mandante de verdade pediu à pessoa que desligasse o modo plano antes de começar.
    let mut w = World::new(&["claude", "codex"], None);
    w.deliver();
    let text = &w.sent[0].1;
    for part in ["não peça para sair", "vale só para você", "A pessoa já autorizou"] {
        assert!(text.contains(part), "{part}");
    }
}
