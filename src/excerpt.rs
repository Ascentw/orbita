//! Explicit, local preview from one linked chat. Never load a whole transcript,
//! tool payloads, hidden reasoning, attachments, or messages from other chats.
use crate::{claude, store::Store};
use serde::Deserialize;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

const MAX: u64 = 2 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    session_id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    is_meta: bool,
    #[serde(default)]
    is_sidechain: bool,
    #[serde(default)]
    is_compact_summary: bool,
    message: Msg,
}
#[derive(Deserialize)]
struct Msg {
    role: String,
    content: Body,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum Body {
    Plain(String),
    Parts(Vec<Part>),
}
#[derive(Deserialize)]
struct Part {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
}

fn piece(row: &[u8], id: &str) -> Option<(bool, String)> {
    let r: Record = serde_json::from_slice(row).ok()?;
    if r.session_id != id
        || r.kind != r.message.role
        || r.is_meta
        || r.is_sidechain
        || r.is_compact_summary
        || !matches!(r.kind.as_str(), "user" | "assistant")
    {
        return None;
    }
    let user = r.kind == "user";
    let body = match r.message.content {
        Body::Plain(s) => s,
        Body::Parts(items) => items
            .into_iter()
            .filter(|v| v.kind == "text")
            .filter_map(|v| v.text)
            .collect::<Vec<_>>()
            .join(" "),
    };
    let text = body.trim();
    if text.is_empty() || text.starts_with('<') || text.contains("PRIVATE KEY") {
        return None;
    }
    let cap = if user { 290 } else { 475 };
    let mut safe = text
        .chars()
        .filter(|c| !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        .map(|c| if c.is_control() { ' ' } else { c });
    let mut s: String = safe.by_ref().take(cap).collect();
    if safe.next().is_some() {
        if let Some(pos) = s.rfind(char::is_whitespace) {
            s.truncate(pos)
        }
        s.push('…');
    }
    Some((user, s))
}
fn extract(data: &[u8], id: &str) -> String {
    let mut reply = None;
    let mut parts = vec![];
    for line in data.rsplit(|b| *b == b'\n').take(3500) {
        if let Some((user, s)) = piece(line, id) {
            if user {
                parts.push(format!("Pedido recente — {s}"));
                break;
            }
            reply.get_or_insert(s);
        }
    }
    if let Some(s) = reply {
        parts.push(format!("Resposta anterior — {s}"))
    }
    parts.join("\n")
}
pub fn preview(store: &Store, profile: &Path, project: u64, id: &str) -> Option<String> {
    // Reuse the same linkage, UUID, path and reparse-point checks as resume.
    store.resume(profile, project, "claude", id, false).ok()?;
    last(profile, &store.get(project).ok()?.path, id)
}
/// O mesmo para uma conversa já conhecida por outro caminho, na pasta em que ela aconteceu.
pub fn last(profile: &Path, folder: &Path, id: &str) -> Option<String> {
    let path = claude::transcript(profile, folder, id)?;
    let mut f = File::open(path).ok()?;
    let start = f.metadata().ok()?.len().saturating_sub(MAX);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut data = Vec::new();
    f.take(MAX).read_to_end(&mut data).ok()?;
    let begin = if start == 0 {
        0
    } else {
        data.iter().position(|b| *b == b'\n')? + 1
    };
    let end = data.iter().rposition(|b| *b == b'\n')?;
    let text = extract(data.get(begin..end)?, id);
    (!text.is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_matching_visible_turn_and_no_old_data() {
        let raw=br#"{"sessionId":"x","type":"assistant","message":{"role":"assistant","content":"OLD"}}
{"sessionId":"x","type":"user","message":{"role":"user","content":"Pedido"}}
{"sessionId":"x","type":"user","message":{"role":"user","content":[{"type":"tool_result","text":"TOOL"}]}}
{"sessionId":"x","type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","text":"PRIVATE"},{"type":"text","text":"Resposta"}]}}
{"sessionId":"x","type":"user","isMeta":true,"message":{"role":"user","content":"META"}}
{"sessionId":"x","type":"assistant","isSidechain":true,"message":{"role":"assistant","content":"SIDE"}}
{"sessionId":"y","type":"assistant","message":{"role":"assistant","content":"OTHER"}}"#;
        assert_eq!(
            extract(raw, "x"),
            "Pedido recente — Pedido\nResposta anterior — Resposta"
        );
        assert_eq!(extract(raw, "z"), "");
    }
}
