//! Local assisted runs. Only structured measurements are persisted. No prompt,
//! CLI output, filenames, transcript, task title or credentials enter this log.
use crate::{
    models::Tuning,
    store::Project,
    team::{Plan, Stage, Team},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};
const LIMIT: usize = 30;
/// Quantas tentativas cada liberação acrescenta.
const MORE: u64 = 2;
const INVALID: &str = "A etapa mudou. Confira o mapa antes de continuar.";
pub fn now() -> u64 {
    stamp(SystemTime::now())
}
pub fn stamp(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Small,
    Feature,
    Investigate,
    Critical,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Attempt {
    pub role: Stage,
    pub agent: String,
    pub choice: Tuning,
    pub start: u64,
    pub end: u64,
    pub blocked: bool,
    #[serde(default)]
    pub interrupted: bool,
    pub tokens: Option<u64>,
    #[serde(default)]
    pub measured: Option<crate::counts::Counts>,
    #[serde(default)]
    pub evidence: Option<crate::counts::Evidence>,
}
/// Início da tarefa e hora do teste.
pub type Tested = (u64, u64);
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Check {
    pub passed: u64,
    pub failed: u64,
    pub approved: bool,
    pub at: u64,
    /// Impressão da pasta logo após o registro. Ausente quando não deu para conferir.
    #[serde(default)]
    pub version: Option<String>,
    /// Resultado que apareceu no terminal. Ausente quando só houve o informado.
    #[serde(default)]
    pub seen: Option<Seen>,
}
/// Só os números e de quem era o terminal. A linha em si não é guardada.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Seen {
    pub agent: String,
    pub passed: u64,
    pub failed: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Run {
    pub kind: Kind,
    pub start: u64,
    pub end: Option<u64>,
    pub approved: bool,
    pub steps: Vec<Attempt>,
    pub checks: Vec<Check>,
    pub live: Option<u64>,
    #[serde(default)]
    pub legacy_opus: bool,
    /// Tentativas até o app parar e perguntar. Ausente em tarefas sem teto.
    #[serde(default)]
    pub cap: Option<u64>,
    /// O que aconteceu com a entrega. Só a pessoa diz, e pode mudar de ideia.
    #[serde(default)]
    pub useful: Option<Useful>,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Useful {
    Used,
    Partial,
    Discarded,
}
fn role(stage: Stage) -> Result<&'static str, String> {
    match stage {
        Stage::Lead => Ok("lead"),
        Stage::Advisor => Ok("advisor"),
        Stage::Build => Ok("build"),
        Stage::Review => Ok("review"),
        _ => Err(INVALID.into()),
    }
}
fn provider(plan: &Plan, stage: Stage) -> Result<&str, String> {
    match stage {
        Stage::Lead => Ok(&plan.lead),
        Stage::Advisor => Ok(&plan.advisor),
        Stage::Build => Ok(&plan.build),
        Stage::Review => Ok(&plan.review),
        _ => Err(INVALID.into()),
    }
}
impl Run {
    /// Chegou ao teto combinado. Só a pessoa libera outra tentativa.
    pub fn held(&self) -> bool {
        self.cap.is_some_and(|cap| self.steps.len() as u64 >= cap)
    }
    pub fn check_cap(&self) -> Result<(), String> {
        match self.cap.filter(|_| self.held()) {
            Some(cap) => Err(format!(
                "A tarefa chegou ao teto de {cap} tentativas. Confira o resultado e libere mais no mapa, ou encerre."
            )),
            None => Ok(()),
        }
    }
}
impl Project {
    pub fn cap_run(&mut self, cap: &Value) -> Result<(), String> {
        let cap = match cap {
            Value::Null => None,
            v => Some(
                v.as_u64()
                    .filter(|n| (1..=50).contains(n))
                    .ok_or("Teto de tentativas inválido.")?,
            ),
        };
        self.runs.last_mut().ok_or(INVALID)?.cap = cap;
        Ok(())
    }
    pub fn last_check(&self) -> Option<Tested> {
        let run = self.runs.last()?;
        Some((run.start, run.checks.last()?.at))
    }
    /// Liga o teste à versão da pasta. Só vale para o teste que pediu, e uma vez.
    pub fn seal_check(&mut self, (run, at): Tested, value: String) -> bool {
        let run = self.runs.iter_mut().find(|r| r.start == run);
        let check = run.and_then(|r| r.checks.iter_mut().find(|c| c.at == at));
        match check {
            Some(check) if check.version.is_none() => {
                check.version = Some(value);
                true
            }
            _ => false,
        }
    }
    pub fn mark_useful(&mut self, run: &Value, useful: &Value) -> Result<(), String> {
        let useful = serde_json::from_value(useful.clone()).map_err(|_| INVALID)?;
        let run = run.as_u64().ok_or(INVALID)?;
        let mut ended = self.runs.iter_mut().filter(|r| r.end.is_some());
        ended.find(|r| r.start == run).ok_or(INVALID)?.useful = useful;
        Ok(())
    }
    pub fn active_run(&self) -> Option<&Run> {
        self.runs.last().filter(|r| r.end.is_none())
    }
    pub fn favorite_snapshot(&self) -> Plan {
        let mut plan = self.team.plan.clone();
        if self.active_run().is_some_and(|r| r.legacy_opus) {
            plan.upgrade_opus(None);
        }
        plan
    }
    pub fn configure_team(&mut self, plan: Plan) -> Result<(), String> {
        if let Some(r) = self.active_run() {
            for stage in [Stage::Lead, Stage::Advisor, Stage::Build, Stage::Review] {
                let was = provider(&self.team.plan, stage)?;
                let next = provider(&plan, stage)?;
                if was.is_empty() != next.is_empty() {
                    return Err("As etapas ficam fixas durante uma tarefa assistida.".into());
                }
                if r.live.is_some()
                    && self.team.stage == stage
                    && (was != next
                        || self.team.plan.tuning.get(role(stage)?) != plan.tuning.get(role(stage)?))
                {
                    return Err("Registre a tentativa em curso antes de trocar o modelo.".into());
                }
            }
        }
        self.team.configure(plan)
    }
    pub fn begin_run(&mut self, plan: Plan, kind: Kind, at: u64) -> Result<(), String> {
        if self.active_run().is_some() {
            return Err("Já há uma tarefa em andamento neste projeto.".into());
        }
        let mut team = Team::default();
        team.configure(plan)?;
        team.change("restart", "")?;
        self.team = team;
        let start = at.max(self.runs.last().map(|r| r.start + 1).unwrap_or(0));
        self.runs.push(Run {
            kind,
            start,
            end: None,
            approved: false,
            steps: vec![],
            checks: vec![],
            live: None,
            legacy_opus: false,
            cap: None,
            useful: None,
        });
        if self.runs.len() > LIMIT {
            self.runs.remove(0);
        }
        Ok(())
    }
    pub fn track_terminal(
        &mut self,
        id: u64,
        agent: &str,
        tuning: &Tuning,
        edit: bool,
        stage: &str,
        at: u64,
    ) -> Result<(), String> {
        let expected = role(self.team.stage)?;
        if expected != stage || self.team.plan.requested(expected, agent, edit)? != *tuning {
            return Err(INVALID.into());
        }
        let r = self
            .runs
            .last_mut()
            .filter(|r| r.end.is_none() && r.start == id)
            .ok_or(INVALID)?;
        if r.live.is_some() {
            return Err(INVALID.into());
        }
        r.check_cap()?;
        r.live = Some(at.max(r.start));
        Ok(())
    }
    fn log_attempt(&mut self, at: u64, tokens: Option<u64>, blocked: bool) -> Result<(), String> {
        let stage = self.team.stage;
        let agent = provider(&self.team.plan, stage)?.to_owned();
        let choice = self.team.plan.requested(role(stage)?, &agent, false)?;
        let r = self.runs.last_mut().ok_or(INVALID)?;
        let start = r
            .live
            .take()
            .ok_or("Abra ou vincule a sessão desta etapa primeiro.")?;
        r.steps.push(Attempt {
            role: stage,
            agent,
            choice,
            start,
            end: at.max(start),
            blocked,
            interrupted: false,
            tokens,
            measured: None,
            evidence: None,
        });
        if r.legacy_opus {
            self.team.plan.upgrade_opus(None);
            r.legacy_opus = false;
        }
        Ok(())
    }
    pub fn progress_run(&mut self, action: &str, cmd: &Value, at: u64) -> Result<(), String> {
        let r = self.active_run().ok_or(INVALID)?;
        if cmd["run"].as_u64() != Some(r.start)
            || cmd["index"].as_u64() != Some((r.steps.len() + r.checks.len()) as u64)
        {
            return Err(INVALID.into());
        }
        let count = |key: &str| {
            cmd[key]
                .as_u64()
                .filter(|v| *v <= 1_000_000)
                .ok_or("Informe uma contagem de testes válida.")
        };
        if action != "abandon" && r.steps.len() >= 256 {
            return Err("Limite de tentativas. Encerre a tarefa e inicie outra.".into());
        }
        match action {
            "interrupt" => {
                self.log_attempt(at, None, true)?;
                let s = self
                    .runs
                    .last_mut()
                    .and_then(|run| run.steps.last_mut())
                    .ok_or(INVALID)?;
                s.interrupted = true;
            }
            "record" | "blocked" => {
                let tokens = if cmd["tokens"].is_null() {
                    None
                } else {
                    Some(
                        cmd["tokens"]
                            .as_u64()
                            .filter(|v| *v <= 1_000_000_000)
                            .ok_or("Número de tokens inválido.")?,
                    )
                };
                self.log_attempt(at, tokens, action == "blocked")?;
                if action == "record" {
                    self.team.change("advance", "")?
                }
            }
            "verdict" => {
                if self.team.stage != Stage::Decision {
                    return Err(INVALID.into());
                }
                let passed = count("passed")?;
                let failed = count("failed")?;
                let approved = cmd["approved"].as_bool().ok_or(INVALID)?;
                if approved && (failed != 0 || passed == 0 || cmd["confirmed"] != true) {
                    return Err(
                        "A aprovação exige teste confirmado, com sucesso e sem falhas.".into(),
                    );
                }
                let seen: Option<Seen> = match cmd.get("seen") {
                    Some(v) => serde_json::from_value(v.clone()).map_err(|_| INVALID)?,
                    None => None,
                };
                if let Some(seen) = &seen {
                    crate::policy::name(&seen.agent).ok_or(INVALID)?;
                    if seen.passed == 0 && seen.failed == 0 {
                        return Err(INVALID.into());
                    }
                    if approved && seen.failed != 0 {
                        return Err("O resultado visto no terminal tem falhas. Teste de novo antes de aprovar.".into());
                    }
                }
                self.team
                    .change(if approved { "approve" } else { "adjust" }, "")?;
                let r = self.runs.last_mut().ok_or(INVALID)?;
                r.checks.push(Check {
                    passed,
                    failed,
                    approved,
                    at,
                    version: None,
                    seen,
                });
                if approved {
                    r.approved = true;
                    r.end = Some(at.max(r.start));
                }
            }
            // O teto visto na tela evita que um clique repetido libere em dobro.
            "extend" => {
                if !r.held() || cmd["cap"].as_u64() != r.cap {
                    return Err(INVALID.into());
                }
                let r = self.runs.last_mut().ok_or(INVALID)?;
                r.cap = r.cap.map(|cap| cap + MORE);
            }
            "abandon" => {
                if r.live.is_some() {
                    self.log_attempt(at, None, true)?;
                }
                let r = self.runs.last_mut().ok_or(INVALID)?;
                r.end = Some(at.max(r.start));
                self.team.change("restart", "")?;
            }
            _ => return Err(INVALID.into()),
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn demo() -> Project {
        let mut p = Project::new(1, "fixture".into(), 0);
        let plan = Plan {
            lead: String::new(),
            review: String::new(),
            ..Default::default()
        };
        p.begin_run(plan, Kind::Small, 10).unwrap();
        p
    }
    fn link_build(p: &mut Project, id: u64, at: u64) -> Result<(), String> {
        p.track_terminal(id, "codex", &Tuning::default(), true, "build", at)
    }
    fn interrupt_at(p: &mut Project, index: u64, at: u64) -> Result<(), String> {
        p.progress_run(
            "interrupt",
            &serde_json::json!({"run": 10, "index": index}),
            at,
        )
    }
    fn run_state(p: &Project) -> (Option<u64>, usize, usize) {
        let run = p.active_run().expect("run ativo");
        let stopped = run
            .steps
            .iter()
            .filter(|s| s.interrupted || s.blocked)
            .count();
        (run.live, run.steps.len(), stopped)
    }

    #[test]
    fn only_finished_tasks_get_a_result_and_it_can_be_undone() {
        let run = |start: u64, end: Option<u64>| -> Run {
            // Sem o campo novo, como num cadastro da versão anterior.
            serde_json::from_value(json!({"kind":"feature","start":start,"end":end,
                "approved":true,"steps":[],"checks":[],"live":null}))
            .unwrap()
        };
        let mut p = Project::new(1, r"C:\Loja".into(), 0);
        p.runs = vec![run(10, Some(20)), run(30, None)];
        assert_eq!(p.runs[0].useful, None);
        p.mark_useful(&json!(10), &json!("discarded")).unwrap();
        assert_eq!(p.runs[0].useful, Some(Useful::Discarded));
        p.mark_useful(&json!(10), &json!("partial")).unwrap();
        for (run, value) in [
            (json!(10), json!("ótimo")),
            (json!(10), json!(1)),
            (json!(11), json!("used")),
            (json!(30), json!("used")),
            (json!(null), json!("used")),
        ] {
            assert!(p.mark_useful(&run, &value).is_err());
        }
        assert_eq!(p.runs[0].useful, Some(Useful::Partial));
        let saved: Run = serde_json::from_value(serde_json::to_value(&p.runs[0]).unwrap()).unwrap();
        assert_eq!(saved.useful, Some(Useful::Partial));
        assert!(saved.approved);
        p.mark_useful(&json!(10), &Value::Null).unwrap();
        assert_eq!(p.runs[0].useful, None);
    }
    #[test]
    fn a_result_seen_in_the_terminal_is_kept_apart_from_the_declared_one() {
        let ready = || {
            let mut p = demo();
            p.team.stage = Stage::Decision;
            p
        };
        let verdict = |p: &mut Project, approved: bool, seen: Value| {
            let run = p.active_run().unwrap();
            let c = json!({"run":run.start,"index":run.steps.len()+run.checks.len(),
                "passed":8,"failed":0,"approved":approved,"confirmed":true,"seen":seen});
            p.progress_run("verdict", &c, 30)
        };
        let codex = json!({"agent":"codex","passed":7,"failed":0});
        let mut p = ready();
        verdict(&mut p, true, codex.clone()).unwrap();
        let check = &p.runs[0].checks[0];
        assert_eq!((check.passed, check.failed), (8, 0));
        let seen = check.seen.clone().unwrap();
        assert_eq!(
            (seen.agent.as_str(), seen.passed, seen.failed),
            ("codex", 7, 0)
        );
        // Sem nada visto, continua valendo, e o relatório diz isso.
        let mut p = ready();
        verdict(&mut p, true, Value::Null).unwrap();
        assert!(p.runs[0].checks[0].seen.is_none());
        // Falha vista não combina com aprovação, mas pode acompanhar um pedido de ajuste.
        let red = json!({"agent":"claude","passed":7,"failed":1});
        assert!(verdict(&mut ready(), true, red.clone()).is_err());
        verdict(&mut ready(), false, red).unwrap();
        for bad in [
            json!({"agent":"outra","passed":1,"failed":0}),
            json!({"agent":"codex","passed":-1,"failed":0}),
            json!({"agent":"codex","passed":0,"failed":0}),
            json!({"agent":"codex","passed":1}),
            json!({"agent":"codex","passed":1,"failed":0,"line":"texto do terminal"}),
            json!("codex"),
        ] {
            let mut p = ready();
            assert!(verdict(&mut p, false, bad.clone()).is_err(), "{bad}");
            assert!(p.runs[0].checks.is_empty());
        }
        // Cadastro gravado antes do campo existir.
        let old = json!({"passed":1,"failed":0,"approved":true,"at":9});
        assert!(serde_json::from_value::<Check>(old).unwrap().seen.is_none());
    }
    #[test]
    fn attempts_stop_at_the_cap_until_the_person_allows_more() {
        let attempt = |p: &mut Project, at: u64| {
            p.team.stage = Stage::Build;
            let run = p.active_run().unwrap().start;
            p.track_terminal(run, "codex", &Tuning::default(), true, "build", at)?;
            let index = p.active_run().unwrap().steps.len();
            p.progress_run("blocked", &json!({"run":run,"index":index}), at + 1)
        };
        let mut p = demo();
        p.cap_run(&json!(2)).unwrap();
        attempt(&mut p, 20).unwrap();
        assert!(!p.active_run().unwrap().held());
        attempt(&mut p, 30).unwrap();
        assert!(p.active_run().unwrap().held());
        let stop = attempt(&mut p, 40).unwrap_err();
        assert!(stop.contains("teto de 2"), "{stop}");
        assert_eq!(p.active_run().unwrap().steps.len(), 2);
        assert!(p.active_run().unwrap().live.is_none());
        // Só com a posição atual da tarefa. Um clique repetido não libera em dobro.
        let run = p.active_run().unwrap().start;
        let more = json!({"run":run,"index":2,"cap":2});
        assert!(p
            .progress_run("extend", &json!({"run":run,"index":1,"cap":2}), 41)
            .is_err());
        p.progress_run("extend", &more, 41).unwrap();
        assert_eq!(p.active_run().unwrap().cap, Some(4));
        assert!(p.progress_run("extend", &more, 42).is_err());
        assert_eq!(p.active_run().unwrap().cap, Some(4));
        attempt(&mut p, 50).unwrap();
        // O teto segura novas tentativas. Registrar o teste e encerrar continuam livres.
        attempt(&mut p, 60).unwrap();
        assert!(p.active_run().unwrap().held());
        p.progress_run("abandon", &json!({"run":run,"index":4}), 70)
            .unwrap();
    }
    #[test]
    fn a_task_without_cap_keeps_working_and_bad_caps_are_refused() {
        let mut p = demo();
        p.cap_run(&Value::Null).unwrap();
        assert_eq!(p.active_run().unwrap().cap, None);
        assert!(!p.active_run().unwrap().held());
        for bad in [json!(0), json!(51), json!(-1), json!("8"), json!(2.5)] {
            assert!(p.cap_run(&bad).is_err(), "{bad}");
        }
        let run = p.active_run().unwrap().start;
        let more = json!({"run":run,"index":0,"cap":0});
        assert!(p.progress_run("extend", &more, 20).is_err());
        let mut old = serde_json::to_value(p.active_run().unwrap()).unwrap();
        old.as_object_mut().unwrap().remove("cap");
        assert_eq!(serde_json::from_value::<Run>(old).unwrap().cap, None);
    }
    #[test]
    fn version_belongs_to_the_check_that_asked_and_is_written_once() {
        let check = |at| json!({"passed":1,"failed":0,"approved":true,"at":at});
        let run: Run = serde_json::from_value(json!({"kind":"feature","start":10,"end":40,
            "approved":true,"steps":[],"checks":[check(20), check(30)],"live":null}))
        .unwrap();
        let mut p = Project::new(1, r"C:\Loja".into(), 0);
        assert!(p.last_check().is_none());
        p.runs = vec![run];
        assert_eq!(p.last_check(), Some((10, 30)));
        assert!(!p.seal_check((11, 30), "x".into()) && !p.seal_check((10, 31), "x".into()));
        assert!(p.seal_check((10, 30), "a1".into()));
        assert!(!p.seal_check((10, 30), "b2".into()));
        let seen: Vec<_> = p.runs[0]
            .checks
            .iter()
            .map(|c| c.version.as_deref())
            .collect();
        assert_eq!(seen, [None, Some("a1")]);
    }
    #[test]
    fn interrupt_closes_attempt_keeps_stage_and_allows_relink() {
        let mut p = demo();
        link_build(&mut p, 10, 11).unwrap();
        assert!(run_state(&p).0.is_some());
        interrupt_at(&mut p, 0, 12).unwrap();
        let run = p.active_run().expect("run continua ativo");
        let step = run.steps.last().expect("tentativa registrada");
        assert!(step.interrupted && step.blocked);
        assert_eq!((step.tokens, run.live), (None, None));
        assert!(matches!(p.team.stage, Stage::Build));
        link_build(&mut p, 10, 13).unwrap();
        assert!(run_state(&p).0.is_some());
        assert!(matches!(p.team.stage, Stage::Build));
    }

    #[test]
    fn invalid_or_repeated_events_do_not_change_state() {
        let mut p = demo();
        assert!(interrupt_at(&mut p, 0, 11).is_err()); // sem vínculo
        let unlinked = run_state(&p);
        assert_eq!((unlinked.0, unlinked.2), (None, 0));
        link_build(&mut p, 10, 11).unwrap();
        let linked = run_state(&p);
        assert!(link_build(&mut p, 10, 11).is_err()); // vínculo repetido
        assert_eq!(run_state(&p), linked);
        assert!(interrupt_at(&mut p, 99, 12).is_err()); // index incorreto
        assert_eq!(run_state(&p), linked);
        interrupt_at(&mut p, 0, 12).unwrap();
        let closed = run_state(&p);
        assert!(interrupt_at(&mut p, 0, 13).is_err()); // interrupção repetida
        assert_eq!(run_state(&p), closed);
    }
    #[test]
    fn terminal_identity_and_stage_are_required() {
        let mut p = demo();
        let cmd = json!({"run":10,"index":0,"tokens":240});
        assert!(p.progress_run("record", &cmd, 11).is_err());
        assert!(p
            .track_terminal(10, "claude", &Tuning::default(), false, "build", 12)
            .is_err());
        assert!(p
            .track_terminal(10, "codex", &Tuning::default(), false, "lead", 12)
            .is_err());
        p.track_terminal(10, "codex", &Tuning::default(), false, "build", 12)
            .unwrap();
        let mut swap = p.team.plan.clone();
        swap.build = "agy".into();
        assert!(p.configure_team(swap.clone()).is_err());
        p.progress_run("blocked", &cmd, 15).unwrap();
        assert!(p.progress_run("blocked", &cmd, 16).is_err());
        p.configure_team(swap).unwrap();
        p.track_terminal(10, "agy", &Tuning::default(), true, "build", 20)
            .unwrap();
        p.progress_run("record", &json!({"run":10,"index":1}), 24)
            .unwrap();
        let r = p.active_run().unwrap();
        assert_eq!(r.steps[0].agent, "codex");
        assert_eq!(r.steps[0].tokens, Some(240));
        assert_eq!(r.steps[1].agent, "agy");
        assert!(r.steps[1].tokens.is_none());
    }
    #[test]
    fn failures_prevent_approval_and_survive_rework() {
        let mut p = demo();
        p.track_terminal(10, "codex", &Tuning::default(), false, "build", 14)
            .unwrap();
        p.progress_run("record", &json!({"run":10,"index":0}), 15)
            .unwrap();
        let mut c =
            json!({"run":10,"index":1,"approved":true,"confirmed":true,"passed":0,"failed":0});
        assert!(p.progress_run("verdict", &c, 17).is_err());
        c["passed"] = json!(4);
        c["confirmed"] = json!(false);
        assert!(p.progress_run("verdict", &c, 17).is_err());
        c["confirmed"] = json!(true);
        c["failed"] = json!(1);
        assert!(p.progress_run("verdict", &c, 17).is_err());
        c["approved"] = json!(false);
        p.progress_run("verdict", &c, 18).unwrap();
        assert_eq!(p.team.stage, Stage::Build);
        p.track_terminal(10, "codex", &Tuning::default(), true, "build", 19)
            .unwrap();
        p.progress_run("record", &json!({"run":10,"index":2}), 20)
            .unwrap();
        c["index"] = json!(3);
        c["approved"] = json!(true);
        c["failed"] = json!(0);
        p.progress_run("verdict", &c, 22).unwrap();
        assert!(p.active_run().is_none());
        assert!(p.runs[0].approved);
        assert_eq!(p.runs[0].checks[0].failed, 1);
        assert_eq!(p.runs[0].checks.len(), 2);
    }
    #[test]
    fn bounded_local_history_cannot_restart_an_active_run() {
        let mut p = demo();
        assert!(p.begin_run(Plan::default(), Kind::Feature, 15).is_err());
        for i in 0..40 {
            let start = p.active_run().unwrap().start;
            p.progress_run("abandon", &json!({"run":start,"index":0}), i + 20)
                .unwrap();
            p.begin_run(Plan::default(), Kind::Investigate, i + 21)
                .unwrap();
        }
        assert_eq!(p.runs.len(), 30);
        assert!(p.runs.iter().all(|r| !r.approved));
    }
}
