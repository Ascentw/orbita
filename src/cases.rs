//! Dez casos de referência por IA, em arquivos inventados no formato real de cada CLI.
//! Cada número esperado foi somado à mão. Sem evidência, a resposta certa é nenhuma.
use crate::{
    counts::{day, resumable, Counts, Evidence, Probe},
    runs,
    tests::Scratch,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

const AGENTS: [&str; 3] = ["claude", "codex", "agy"];

struct Lab {
    agent: &'static str,
    probe: Probe,
    id: String,
    file: PathBuf,
    text: String,
    steps: u64,
    /// O contador do Codex é acumulado: entrada, cache e saída.
    sum: [u64; 3],
}
fn uuid(seed: u64, version: char) -> String {
    let stamp = format!("{:012x}", runs::now());
    let (a, b) = stamp.split_at(8);
    format!("{a}-{b}-{version}{:03x}-8{:03x}-{:012x}", seed, seed, seed)
}
impl Lab {
    fn new(root: &Scratch, agent: &'static str, seed: u64) -> Self {
        let project = root.dir("Loja");
        let mut lab = Self::silent(root, agent);
        let id = match agent {
            "claude" => lab.probe.identity.get().unwrap(),
            "codex" => uuid(seed, '7'),
            _ => uuid(seed, '4'),
        };
        lab.probe.identity.pretend(&id);
        let dir = match agent {
            "claude" => {
                let name = project.to_string_lossy().into_owned();
                let name = name.replace(|c: char| !c.is_ascii_alphanumeric(), "-");
                root.dir(&format!(r".claude\projects\{name}"))
            }
            "codex" => root.dir(&format!(
                r".codex\sessions\{}",
                day(runs::now()).unwrap().display()
            )),
            _ => root.dir(&format!(
                r".gemini\antigravity-cli\brain\{id}\.system_generated\logs"
            )),
        };
        lab.file = dir.join(match agent {
            "claude" => format!("{id}.jsonl"),
            "codex" => format!("rollout-2026-01-01T00-00-00-{id}.jsonl"),
            _ => "transcript.jsonl".into(),
        });
        lab.id = id;
        if agent == "codex" {
            let cwd = lab.probe_project();
            lab.push(json!({"type":"session_meta","payload":{"id":lab.id,"cwd":cwd,"cli_version":"0.150.2"}}));
        }
        lab
    }
    /// Sessão que nunca mostrou qual conversa abriu, como num terminal estreito demais.
    fn silent(root: &Scratch, agent: &'static str) -> Self {
        Self {
            agent,
            probe: Probe::lab(agent, root.dir("Loja"), root.0.clone()),
            id: String::new(),
            file: PathBuf::new(),
            text: String::new(),
            steps: 0,
            sum: [0; 3],
        }
    }
    fn probe_project(&self) -> PathBuf {
        self.probe.project.clone()
    }
    fn push(&mut self, row: Value) {
        self.text += &format!("{row}\n");
        self.save();
    }
    fn save(&self) {
        fs::write(&self.file, &self.text).unwrap();
    }
    fn turn(&mut self, model: &str, fresh: u64, cached: u64, output: u64) {
        self.steps += 1;
        let n = self.steps;
        match self.agent {
            "claude" => self.push(
                json!({"type":"assistant","sessionId":self.id,"version":"2.1.99",
                "message":{"id":format!("m{n}"),"model":model,"content":"ISCA","usage":{
                "input_tokens":fresh - 1,"cache_creation_input_tokens":1,
                "cache_read_input_tokens":cached,"output_tokens":output}}}),
            ),
            "codex" => {
                self.push(
                    json!({"type":"turn_context","payload":{"model":model,"cwd":"C:\\Outra"}}),
                );
                self.sum = [
                    self.sum[0] + fresh + cached,
                    self.sum[1] + cached,
                    self.sum[2] + output,
                ];
                self.meter();
            }
            _ => self.push(
                json!({"type":"PLANNER_RESPONSE","source":"MODEL","status":"DONE",
                "step_index":n,"model":model,"content":"ISCA","input_tokens":fresh,
                "cache_read_tokens":cached,"output_tokens":output}),
            ),
        }
    }
    fn meter(&mut self) {
        let [input, cached, output] = self.sum;
        self.push(json!({"type":"event_msg","payload":{"type":"token_count","info":{
            "total_token_usage":{"input_tokens":input,"cached_input_tokens":cached,
            "output_tokens":output,"reasoning_output_tokens":output,"total_tokens":input + output}}}}));
    }
}
fn counts(input: u64, cached: u64, output: u64) -> Counts {
    Counts {
        input,
        output,
        cached,
    }
}
fn each(run: impl Fn(&Scratch, Lab)) {
    for agent in AGENTS {
        let root = Scratch::new();
        println!("{agent}");
        let lab = Lab::new(&root, agent, 1);
        run(&root, lab);
    }
}

#[test]
fn case_01_new_session() {
    each(|_, mut lab| {
        let step = lab.probe.bind(true).unwrap();
        lab.turn("modelo-a", 100, 50, 20);
        lab.turn("modelo-a", 30, 150, 7);
        let (total, evidence) = step.read().unwrap();
        assert_eq!(total, counts(330, 200, 27));
        assert_eq!(
            evidence,
            Evidence {
                cli: match lab.agent {
                    "claude" => Some("2.1.99".into()),
                    "codex" => Some("0.150.2".into()),
                    _ => None,
                },
                format: format!("{}-1", lab.agent),
                responses: 2,
                models: vec!["modelo-a".into()],
                subagents: 0,
                partial: false,
            }
        );
        assert!(!serde_json::to_string(&evidence).unwrap().contains("ISCA"));
    });
}
#[test]
fn case_02_reused_session_counts_only_the_new_part() {
    each(|_, mut lab| {
        lab.turn("modelo-a", 100, 50, 20);
        let step = lab.probe.bind(false).unwrap();
        lab.turn("modelo-a", 30, 150, 7);
        let (total, evidence) = step.read().unwrap();
        assert_eq!((total, evidence.responses), (counts(180, 150, 7), 1));
        // Uma conversa anterior à abertura não tem ponto de partida conhecido.
        lab.probe.opened = runs::now() + 60_000;
        assert!(lab.probe.bind(true).unwrap().read().is_none());
    });
}
#[test]
fn case_03_compaction_neither_resets_nor_repeats() {
    each(|_, mut lab| {
        let step = lab.probe.bind(true).unwrap();
        lab.turn("modelo-a", 100, 50, 20);
        match lab.agent {
            "claude" => {
                lab.push(json!({"type":"system","subtype":"compact_boundary","sessionId":lab.id,"compactMetadata":{"preTokens":9000}}));
                lab.push(json!({"type":"user","isCompactSummary":true,"sessionId":lab.id,"message":{"content":"ISCA"}}));
            }
            "codex" => lab.push(
                json!({"type":"compacted","payload":{"message":"ISCA","replacement_history":[]}}),
            ),
            _ => lab.push(
                json!({"type":"CHECKPOINT","source":"SYSTEM","status":"DONE","step_index":90}),
            ),
        }
        lab.turn("modelo-a", 10, 5, 2);
        assert_eq!(step.read().unwrap().0, counts(165, 55, 22));
    });
}
#[test]
fn case_04_provider_error_is_not_a_response() {
    each(|_, mut lab| {
        let step = lab.probe.bind(true).unwrap();
        match lab.agent {
            "claude" => lab.push(json!({"type":"assistant","sessionId":lab.id,"isApiErrorMessage":true,"message":{"id":"e","model":"<synthetic>","usage":{"input_tokens":0,"output_tokens":0}}})),
            "codex" => {
                lab.push(json!({"type":"event_msg","payload":{"type":"error","message":"ISCA"}}));
                lab.push(json!({"type":"event_msg","payload":{"type":"token_count","info":null}}));
            }
            _ => lab.push(json!({"type":"PLANNER_RESPONSE","source":"MODEL","status":"ERROR","step_index":80})),
        }
        assert!(step.read().is_none());
        lab.turn("modelo-a", 10, 5, 2);
        let (total, evidence) = step.read().unwrap();
        assert_eq!((total, evidence.responses), (counts(15, 5, 2), 1));
    });
}
#[test]
fn case_05_waiting_for_an_answer_has_no_measure() {
    each(|_, mut lab| {
        lab.turn("modelo-a", 100, 50, 20);
        let step = lab.probe.bind(false).unwrap();
        assert!(step.read().is_none());
        lab.push(
            json!({"type":"user","sessionId":lab.id,"payload":{},"message":{"content":"ISCA"}}),
        );
        assert!(step.read().is_none());
    });
}
#[test]
fn case_06_model_change_is_summed_and_visible() {
    each(|_, mut lab| {
        lab.turn("modelo-antigo", 1, 0, 1);
        let step = lab.probe.bind(false).unwrap();
        lab.turn("modelo-a", 100, 50, 20);
        lab.turn("modelo-b", 10, 5, 2);
        lab.turn("modelo-a", 10, 5, 2);
        let (total, evidence) = step.read().unwrap();
        assert_eq!(total, counts(180, 60, 24));
        assert_eq!(evidence.models, ["modelo-a", "modelo-b"]);
    });
}
#[test]
fn case_07_truncated_log_has_no_measure() {
    each(|_, mut lab| {
        lab.turn("modelo-a", 100, 50, 20);
        let step = lab.probe.bind(false).unwrap();
        lab.turn("modelo-a", 10, 5, 2);
        let whole = lab.text.clone();
        lab.text.truncate(whole.len() - 9);
        lab.save();
        assert!(step.read().is_none(), "linha pela metade");
        lab.text = whole[..whole.len() / 3].into();
        lab.save();
        assert!(step.read().is_none(), "arquivo encolheu");
        lab.text = whole;
        lab.save();
        assert_eq!(step.read().unwrap().0, counts(15, 5, 2));
    });
}
#[test]
fn case_08_unidentified_session_never_borrows_another_log() {
    each(|root, mut lab| {
        lab.turn("modelo-a", 100, 50, 20);
        let silent = Lab::silent(root, lab.agent);
        assert!(silent.probe.bind(true).unwrap().read().is_none());
        assert!(silent.probe.bind(false).is_none());
    });
}
#[test]
fn case_09_sessions_side_by_side_in_the_same_folder() {
    each(|root, mut one| {
        let mut two = Lab::new(root, one.agent, 2);
        let (a, b) = (one.probe.bind(true).unwrap(), two.probe.bind(true).unwrap());
        one.turn("modelo-a", 100, 50, 20);
        two.turn("modelo-b", 7, 3, 1);
        one.turn("modelo-a", 10, 5, 2);
        assert_eq!(a.read().unwrap().0, counts(165, 55, 22));
        let (total, evidence) = b.read().unwrap();
        assert_eq!(
            (total, evidence.models),
            (counts(10, 3, 1), vec!["modelo-b".into()])
        );
        // O conteúdo de outra conversa no arquivo desta não vira número.
        if one.agent != "agy" {
            fs::write(&two.file, &one.text).unwrap();
            assert!(b.read().is_none());
        }
    });
}
#[test]
fn case_10_repeated_rows_and_reads_count_once() {
    each(|_, mut lab| {
        let step = lab.probe.bind(true).unwrap();
        lab.turn("modelo-a", 100, 900, 20);
        if lab.agent == "codex" {
            lab.meter();
        } else {
            let last = lab.text.lines().last().unwrap().to_owned();
            lab.text += &format!("{last}\n{last}\n");
            lab.save();
        }
        let first = step.read().unwrap();
        assert_eq!((first.0, first.1.responses), (counts(1000, 900, 20), 1));
        assert_eq!(step.read().unwrap(), first);
    });
}
/// Um subagente grava em arquivo próprio, com a sessão do pai e o próprio nome.
fn helper(lab: &Lab, name: &str, turns: &[(u64, u64, u64)]) -> (PathBuf, String) {
    let dir = lab.file.with_extension("").join("subagents");
    fs::create_dir_all(dir.join("model-calls")).unwrap();
    let rows = turns.iter().enumerate().map(|(n, (fresh, cached, output))| {
        format!(
            "{}\n",
            json!({"type":"assistant","sessionId":lab.id,"agentId":name,"isSidechain":true,
                "message":{"id":format!("{name}-{n}"),"model":"modelo-menor","content":"ISCA","usage":{
                "input_tokens":fresh,"cache_read_input_tokens":cached,"output_tokens":output}}})
        )
    });
    let text: String = rows.collect();
    let file = dir.join(format!("agent-{name}.jsonl"));
    fs::write(&file, &text).unwrap();
    (file, text)
}
#[test]
fn claude_subagents_enter_the_total_once() {
    let root = Scratch::new();
    let mut lab = Lab::new(&root, "claude", 1);
    let step = lab.probe.bind(true).unwrap();
    lab.turn("modelo-a", 100, 50, 20);
    let (one, text) = helper(&lab, "aaa1", &[(10, 5, 1), (20, 0, 2)]);
    helper(&lab, "bbb2", &[(1000, 0, 100)]);
    // A mesma resposta aparece em várias linhas, como na conversa principal.
    fs::write(&one, text.clone() + &text).unwrap();
    let (total, evidence) = step.read().unwrap();
    assert_eq!(total, counts(1185, 55, 123));
    assert_eq!(
        (evidence.subagents, evidence.partial, evidence.responses),
        (2, false, 1)
    );
    assert_eq!(evidence.models, ["modelo-a"], "o modelo da etapa não mudou");

    // Na etapa seguinte, só o que veio depois.
    let next = lab.probe.bind(false).unwrap();
    lab.turn("modelo-a", 10, 5, 2);
    let (total, evidence) = next.read().unwrap();
    assert_eq!((total, evidence.subagents), (counts(15, 5, 2), 0));
    helper(&lab, "aaa1", &[(10, 5, 1), (20, 0, 2), (7, 0, 3)]);
    // O arquivo foi reescrito com menos linhas que antes, então não há de onde partir.
    assert!(next.read().unwrap().1.partial);
    let (_, grown) = helper(&lab, "bbb2", &[(1000, 0, 100), (4, 1, 1)]);
    assert!(grown.len() > 200);
    fs::write(&one, text.clone() + &text).unwrap();
    let (total, evidence) = next.read().unwrap();
    assert_eq!(total, counts(20, 6, 3));
    assert_eq!((evidence.subagents, evidence.partial), (1, false));
}
#[test]
fn missing_subagent_after_bind_is_partial() {
    let root = Scratch::new();
    let mut lab = Lab::new(&root, "claude", 1);
    lab.turn("modelo-a", 100, 50, 20);
    let (file, _) = helper(&lab, "aaa1", &[(10, 5, 1)]);
    let next = lab.probe.bind(false).unwrap();
    fs::remove_file(file).unwrap();
    lab.turn("modelo-a", 10, 5, 2);
    let (total, evidence) = next.read().unwrap();
    assert_eq!(total, counts(15, 5, 2));
    assert!(evidence.partial);
}

#[test]
fn ambiguous_subagent_baseline_never_charges_old_work() {
    let root = Scratch::new();
    let mut lab = Lab::new(&root, "claude", 1);
    let first = lab.probe.bind(true).unwrap();
    lab.turn("modelo-a", 100, 50, 20);
    assert!(!first.read().unwrap().1.partial);
    let (file, _) = helper(&lab, "aaa1", &[(1000, 5, 1)]);
    let dir = file.parent().unwrap();
    let hidden = dir.with_file_name("hidden");
    fs::rename(dir, &hidden).unwrap();
    fs::write(dir, "x").unwrap();
    assert!(first.read().unwrap().1.partial);
    let next = lab.probe.bind(false);
    fs::remove_file(dir).unwrap();
    fs::rename(hidden, dir).unwrap();
    lab.turn("modelo-a", 10, 5, 2);
    assert!(next.and_then(|step| step.read()).is_none());
}

#[test]
fn subagent_junctions_and_depth_limit_are_partial() {
    let root = Scratch::new();
    let mut lab = Lab::new(&root, "claude", 1);
    let step = lab.probe.bind(true).unwrap();
    lab.turn("modelo-a", 100, 50, 20);
    let dir = lab.file.with_extension("").join("subagents");
    fs::create_dir_all(&dir).unwrap();
    let target = root.dir("empty");
    for link in [dir.join("group"), dir.clone()] {
        if link == dir {
            fs::remove_dir(&dir).unwrap();
        }
        let made = std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/J"])
            .args([&link, &target])
            .output()
            .unwrap();
        assert!(made.status.success());
        let partial = step.read().unwrap().1.partial;
        fs::remove_dir(link).unwrap();
        assert!(partial);
    }
    fs::create_dir_all(dir.join("a/b/c/d/e")).unwrap();
    assert!(step.read().unwrap().1.partial);
}

#[test]
fn doubtful_subagent_logs_are_declared_and_never_added() {
    let root = Scratch::new();
    let mut lab = Lab::new(&root, "claude", 1);
    let step = lab.probe.bind(true).unwrap();
    lab.turn("modelo-a", 100, 50, 20);
    let (file, text) = helper(&lab, "aaa1", &[(10, 5, 1)]);
    for bad in [
        text.replace(&lab.id, "outra"),
        text.replace("\"aaa1\"", "\"zzz9\""),
        text.replace("true", "false"),
        text.replace("input_tokens", "outro"),
        text[..text.len() - 1].to_owned(),
        "{}\n".into(),
    ] {
        fs::write(&file, bad).unwrap();
        let (total, evidence) = step.read().unwrap();
        assert!(evidence.partial && evidence.subagents == 0);
        assert_eq!(total, counts(150, 50, 20));
    }
    // Só iniciou, ainda sem resposta: nada a somar e nada faltando.
    fs::write(&file, "{\"type\":\"user\"}\n").unwrap();
    let evidence = step.read().unwrap().1;
    assert_eq!((evidence.subagents, evidence.partial), (0, false));
    // Grupos de trabalho usam outra pasta, que este app ainda não soma.
    fs::remove_file(&file).unwrap();
    let group = file.with_file_name("workflows").join("w1");
    fs::create_dir_all(&group).unwrap();
    assert!(!step.read().unwrap().1.partial);
    fs::write(group.join("agent-ccc3.jsonl"), &text).unwrap();
    assert!(step.read().unwrap().1.partial);
}
#[test]
fn odd_labels_never_invalidate_or_leak_into_the_evidence() {
    each(|_, mut lab| {
        let step = lab.probe.bind(true).unwrap();
        lab.turn("nome com espaço <b>", 100, 50, 20);
        let (total, evidence) = step.read().unwrap();
        assert_eq!(total, counts(150, 50, 20));
        assert!(evidence.models.is_empty());
    });
}

#[test]
fn resumes_only_what_exists_and_belongs_to_that_folder() {
    each(|root, mut lab| {
        let here = lab.probe_project();
        let other = root.dir("Agenda");
        let ok = |lab: &Lab, dir: &Path, id: &str| resumable(lab.agent, &root.0, dir, id);
        lab.turn("modelo", 10, 0, 5);
        assert!(ok(&lab, &here, &lab.id));
        for bad in [uuid(77, '7').as_str(), "", "--last", r"..\..\x"] {
            assert!(!ok(&lab, &here, bad), "{bad}");
        }
        if lab.agent == "codex" {
            let row = json!({"type":"event_msg", "payload":{"id":lab.id, "cwd":here}});
            fs::write(&lab.file, row.to_string()).unwrap();
            assert!(!ok(&lab, &here, &lab.id));
        }
        // O registro do Antigravity não diz a pasta. O vínculo é a única garantia.
        assert_eq!(ok(&lab, &other, &lab.id), lab.agent == "agy");
        fs::write(&lab.file, "").unwrap();
        assert!(!ok(&lab, &here, &lab.id));
        fs::remove_file(&lab.file).unwrap();
        assert!(!ok(&lab, &here, &lab.id));
    });
}
