//! Lê, no registro da própria CLI, a última resposta completa de uma conversa da rodada.
//! Só o fim do arquivo, só fala da pessoa e da IA. Ferramenta, raciocínio e subagente ficam fora.
//! Linha que não dá para entender é ignorada: na dúvida, nada foi dito.
use crate::{counts, orders::Heard};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const TAIL: u64 = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeRow {
    session_id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    uuid: String,
    #[serde(default)]
    is_meta: bool,
    #[serde(default)]
    is_sidechain: bool,
    #[serde(default)]
    is_compact_summary: bool,
    message: ClaudeMessage,
}
#[derive(Deserialize)]
struct ClaudeMessage {
    #[serde(default)]
    id: String,
    role: String,
    content: Value,
    #[serde(default)]
    stop_reason: Option<String>,
}
/// Texto visível e se havia alguma coisa além dele.
fn visible(content: &Value) -> (String, bool) {
    if let Some(s) = content.as_str() {
        return (s.into(), false);
    }
    let parts = content.as_array().map(Vec::as_slice).unwrap_or_default();
    let is_text = |p: &&Value| matches!(p["type"].as_str(), Some("text" | "input_text"));
    let text = parts
        .iter()
        .filter(is_text)
        .filter_map(|p| p["text"].as_str());
    let text = text.collect::<Vec<_>>().join("\n");
    (text, parts.iter().any(|p| !is_text(&p)))
}
impl Heard {
    fn asked(&mut self, text: &str, code: &str) {
        self.delivered |= !code.is_empty() && text.contains(code);
        self.open = true;
        self.last = None;
    }
    fn answered(&mut self, key: &str, text: String) {
        self.open = false;
        // Uma resposta pode chegar em partes. O tamanho separa a completa da anterior.
        self.last = Some((format!("{key}:{}", text.len()), text));
    }
}
fn claude(data: &[u8], id: &str, code: &str) -> Heard {
    let mut heard = Heard::default();
    let (mut message, mut said) = (String::new(), String::new());
    for row in data.split(|b| *b == b'\n') {
        let Ok(r) = serde_json::from_slice::<ClaudeRow>(row) else {
            continue;
        };
        if r.session_id != id
            || r.kind != r.message.role
            || r.is_meta
            || r.is_sidechain
            || r.is_compact_summary
        {
            continue;
        }
        let (text, other) = visible(&r.message.content);
        match r.kind.as_str() {
            "user" if text.starts_with("[Request interrupted") => {
                heard.answered(&r.uuid, String::new())
            }
            // Comando local, como /model, não abre uma vez da IA.
            "user" if text.trim_start().starts_with('<') && !text.contains(code) => {}
            "user" if text.is_empty() && other => heard.open = true,
            "user" => heard.asked(&text, code),
            "assistant" => {
                if message != r.message.id {
                    message = r.message.id;
                    said.clear();
                }
                if !text.is_empty() {
                    if !said.is_empty() {
                        said.push('\n');
                    }
                    said.push_str(&text);
                }
                match r.message.stop_reason.as_deref() {
                    None | Some("tool_use" | "pause_turn") => heard.open = true,
                    Some(_) => heard.answered(&message, said.clone()),
                }
            }
            _ => {}
        }
    }
    heard
}
fn codex(data: &[u8], code: &str) -> Heard {
    let mut heard = Heard::default();
    for (n, row) in data.split(|b| *b == b'\n').enumerate() {
        let Ok(r) = serde_json::from_slice::<Value>(row) else {
            continue;
        };
        let p = &r["payload"];
        let turn = p["turn_id"]
            .as_str()
            .map_or(format!("linha {n}"), Into::into);
        match (r["type"].as_str(), p["type"].as_str()) {
            (Some("event_msg"), Some("task_started")) => heard.open = true,
            (Some("event_msg"), Some("user_message")) => {
                heard.asked(p["message"].as_str().unwrap_or(""), code)
            }
            (Some("response_item"), Some("message")) if p["role"] == "user" => {
                let (text, _) = visible(&p["content"]);
                // As instruções que a CLI injeta também têm este papel. Só a nossa interessa.
                if !code.is_empty() && text.contains(code) {
                    heard.asked(&text, code);
                }
            }
            (Some("event_msg"), Some("task_complete")) => {
                let text = p["last_agent_message"].as_str().unwrap_or("");
                heard.answered(&turn, text.into());
            }
            (Some("event_msg"), Some("turn_aborted")) => heard.answered(&turn, String::new()),
            _ => {}
        }
    }
    heard
}
fn agy(data: &[u8], code: &str) -> Heard {
    let mut heard = Heard::default();
    for row in data.split(|b| *b == b'\n') {
        let Ok(r) = serde_json::from_slice::<Value>(row) else {
            continue;
        };
        let text = r["content"].as_str().unwrap_or("");
        match r["type"].as_str() {
            Some("USER_INPUT") => heard.asked(text, code),
            Some("PLANNER_RESPONSE") => {
                let calls = r["tool_calls"].as_array().is_some_and(|c| !c.is_empty());
                if r["status"] == "DONE" && !calls && !text.trim().is_empty() {
                    heard.answered(&r["step_index"].to_string(), text.into());
                } else {
                    heard.open = true;
                }
            }
            Some(_) if r["source"] == "MODEL" => heard.open = true,
            _ => {}
        }
    }
    heard
}
pub fn scan(agent: &str, data: &[u8], id: &str, code: &str) -> Heard {
    // A última linha pode estar pela metade.
    let end = data.iter().rposition(|b| *b == b'\n').map_or(0, |n| n + 1);
    let data = &data[..end];
    match agent {
        "claude" => claude(data, id, code),
        "codex" => codex(data, code),
        "agy" => agy(data, code),
        _ => Heard::default(),
    }
}
/// Uma conversa da rodada que está sendo ouvida.
#[derive(Clone, Debug, PartialEq)]
pub struct Ear {
    pub sid: u64,
    pub agent: String,
    pub profile: PathBuf,
    pub project: PathBuf,
    pub native: String,
    pub code: String,
}
/// Não relê o que não mudou.
#[derive(Default)]
pub struct Memory {
    ear: Option<Ear>,
    file: Option<PathBuf>,
    size: u64,
}
impl Ear {
    pub fn listen(&self, seen: &mut Memory) -> Option<Heard> {
        if seen.ear.as_ref() != Some(self) {
            *seen = Memory {
                ear: Some(self.clone()),
                ..Memory::default()
            };
        }
        if seen.file.is_none() {
            seen.file = counts::record(&self.agent, &self.profile, &self.project, &self.native);
        }
        let path = seen.file.as_ref()?;
        let size = path.metadata().ok()?.len();
        if size == seen.size {
            return None;
        }
        let heard = tail(path, size).map(|d| scan(&self.agent, &d, &self.native, &self.code))?;
        seen.size = size;
        Some(heard)
    }
}
fn tail(path: &Path, size: u64) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    let start = size.saturating_sub(TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut data = Vec::new();
    file.take(size - start).read_to_end(&mut data).ok()?;
    if start > 0 {
        let cut = data.iter().position(|b| *b == b'\n')? + 1;
        data.drain(..cut);
    }
    Some(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const ID: &str = "0198a000-0000-4000-8000-00000000000a";
    fn log(rows: &[Value]) -> Vec<u8> {
        rows.iter()
            .map(|r| format!("{r}\n"))
            .collect::<String>()
            .into()
    }
    fn say(agent: &str, rows: &[Value]) -> Heard {
        scan(agent, &log(rows), ID, "AB12")
    }
    fn text(h: &Heard) -> Option<&str> {
        h.last.as_ref().map(|(_, t)| t.as_str())
    }
    fn user(text: Value) -> Value {
        json!({"type":"user","sessionId":ID,"uuid":"u","message":{"role":"user","content":text}})
    }
    fn reply(id: &str, part: Value, stop: Value) -> Value {
        json!({"type":"assistant","sessionId":ID,"message":{"id":id,"role":"assistant","content":[part],"stop_reason":stop}})
    }
    fn part(t: &str) -> Value {
        json!({"type":"text","text":t})
    }
    #[test]
    fn claude_only_answers_when_the_turn_ends() {
        let ask = user(json!("faça AB12"));
        let tool = reply(
            "m1",
            json!({"type":"tool_use","name":"Read"}),
            json!("tool_use"),
        );
        let result = user(json!([{"type":"tool_result","content":"[[ORBITA AB12]]"}]));
        let mut rows = vec![ask.clone()];
        assert_eq!(
            say("claude", &rows),
            Heard {
                delivered: true,
                open: true,
                last: None
            }
        );
        rows.extend([reply("m1", part("vou ler"), Value::Null), tool, result]);
        let h = say("claude", &rows);
        assert!(h.open && h.last.is_none());
        rows.push(reply(
            "m2",
            json!({"type":"thinking","thinking":"segredo"}),
            json!("end_turn"),
        ));
        rows.push(reply("m2", part("pronto"), json!("end_turn")));
        let h = say("claude", &rows);
        assert_eq!(
            (h.delivered, h.open, text(&h)),
            (true, false, Some("pronto"))
        );
        // Subagente, resumo, outra conversa e comando local não mudam nada.
        let mut side = reply("m3", part("lado"), json!("end_turn"));
        side["isSidechain"] = json!(true);
        let mut other = reply("m4", part("outra"), json!("end_turn"));
        other["sessionId"] = json!("x");
        rows.extend([
            side,
            other,
            user(json!("<command-name>/model</command-name>")),
        ]);
        assert_eq!(say("claude", &rows), h);
        rows.push(user(json!("e agora?")));
        assert!(say("claude", &rows).open);
        rows.push(user(json!([part("[Request interrupted by user]")])));
        let h = say("claude", &rows);
        assert_eq!((h.open, text(&h)), (false, Some("")));
    }
    #[test]
    fn codex_uses_the_message_of_the_finished_turn() {
        let ev = |p: Value| json!({"type":"event_msg","payload":p});
        let mut rows = vec![
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"instruções da CLI"}]}}),
            ev(json!({"type":"task_started","turn_id":"t1"})),
            ev(json!({"type":"user_message","message":"faça AB12"})),
            ev(json!({"type":"agent_message","message":"no meio"})),
        ];
        let h = say("codex", &rows);
        assert!(h.delivered && h.open && h.last.is_none());
        rows.push(ev(
            json!({"type":"task_complete","turn_id":"t1","last_agent_message":"fim"}),
        ));
        let h = say("codex", &rows);
        assert_eq!((h.open, text(&h)), (false, Some("fim")));
        rows.push(ev(json!({"type":"task_started","turn_id":"t2"})));
        assert!(say("codex", &rows).open);
        rows.push(ev(json!({"type":"turn_aborted","turn_id":"t2"})));
        assert_eq!(text(&say("codex", &rows)), Some(""));
    }
    #[test]
    fn agy_waits_for_a_response_without_tools() {
        let step = |n: u64, status: &str, calls: Value, t: &str| json!({"type":"PLANNER_RESPONSE","source":"MODEL","step_index":n,"status":status,"tool_calls":calls,"content":t});
        let mut rows = vec![
            json!({"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":0,"content":"<USER_REQUEST>\nfaça AB12\n</USER_REQUEST>"}),
            step(1, "DONE", json!([{"name":"view_file"}]), "vou ler"),
            json!({"type":"VIEW_FILE","source":"MODEL","step_index":2,"status":"DONE","content":"x"}),
            step(3, "RUNNING", Value::Null, "qua"),
        ];
        let h = say("agy", &rows);
        assert!(h.delivered && h.open && h.last.is_none());
        rows.push(step(3, "DONE", json!([]), "quase pronto"));
        rows.push(json!({"type":"CHECKPOINT","source":"SYSTEM","step_index":4,"status":"DONE"}));
        let h = say("agy", &rows);
        assert_eq!((h.open, text(&h)), (false, Some("quase pronto")));
    }
    #[test]
    fn half_written_and_broken_rows_are_ignored() {
        let mut data = log(&[user(json!("AB12"))]);
        let end = reply("m", part("pronto"), json!("end_turn")).to_string();
        data.extend(b"{lixo\n");
        data.extend(end.as_bytes());
        assert!(scan("claude", &data, ID, "AB12").last.is_none());
        data.push(b'\n');
        assert!(scan("claude", &data, ID, "AB12").last.is_some());
        assert_eq!(scan("outra", &data, ID, "AB12"), Heard::default());
        // Sem código, nada conta como entregue.
        assert!(!scan("claude", &data, ID, "").delivered);
    }
    #[test]
    fn an_unchanged_file_is_not_read_again() {
        let root = crate::tests::Scratch::new();
        let project = root.dir("Loja");
        let name: String = project
            .to_string_lossy()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        let file = root
            .dir(&format!(r".claude\projects\{name}"))
            .join(format!("{ID}.jsonl"));
        let mut ear = Ear {
            sid: 1,
            agent: "claude".into(),
            profile: root.0.clone(),
            project,
            native: ID.into(),
            code: "AB12".into(),
        };
        let mut seen = Memory::default();
        assert!(ear.listen(&mut seen).is_none());
        std::fs::write(&file, log(&[user(json!("AB12"))])).unwrap();
        assert!(ear.listen(&mut seen).unwrap().open);
        assert!(ear.listen(&mut seen).is_none());
        // Outro código é outra pergunta, mesmo com o arquivo igual.
        ear.code = "CD34".into();
        assert!(!ear.listen(&mut seen).unwrap().delivered);
    }
}
