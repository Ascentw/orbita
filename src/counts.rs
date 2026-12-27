//! Local, session-bound token counters. Read only allowlisted metadata fields.
//! No transcript payload, path or session id goes into the report.
use crate::{
    bridge::Identity,
    claude::{dirs, local, transcript},
    home, runs,
    store::key,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::{FILETIME, SYSTEMTIME},
    Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
    System::Time::FileTimeToSystemTime,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct Counts {
    pub input: u64,
    pub output: u64,
    pub cached: u64,
}
impl Counts {
    pub fn total(self) -> u64 {
        self.input + self.output
    }
    fn valid(self) -> Option<Self> {
        (self.cached <= self.input && self.input.checked_add(self.output)? <= 1_000_000_000)
            .then_some(self)
    }
    fn sum(self, other: Self) -> Option<Self> {
        Self {
            input: self.input.checked_add(other.input)?,
            output: self.output.checked_add(other.output)?,
            cached: self.cached.checked_add(other.cached)?,
        }
        .valid()
    }
    fn since(self, base: Self) -> Option<Self> {
        Self {
            input: self.input.checked_sub(base.input)?,
            output: self.output.checked_sub(base.output)?,
            cached: self.cached.checked_sub(base.cached)?,
        }
        .valid()
    }
}
/// De onde veio o número. Só rótulos curtos, nunca conteúdo da conversa.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Evidence {
    /// Versão que a própria CLI gravou no registro da sessão.
    pub cli: Option<String>,
    /// Formato de contador que este app sabe ler.
    pub format: String,
    /// Respostas do modelo somadas nesta tentativa.
    pub responses: u32,
    /// Modelos vistos, na ordem. Mais de um significa troca no meio da etapa.
    pub models: Vec<String>,
    /// Subagentes somados ao total.
    #[serde(default)]
    pub subagents: u32,
    /// Houve trabalho de subagentes que não deu para somar.
    pub partial: bool,
}
#[derive(Deserialize)]
struct Usage {
    input_tokens: u64,
    output_tokens: u64,
    total_tokens: Option<u64>,
    #[serde(default)]
    cached_input_tokens: u64,
    #[serde(default)]
    cache_creation_input_tokens: u64,
    #[serde(default)]
    cache_read_input_tokens: u64,
}
impl Usage {
    fn claude(&self) -> Option<Counts> {
        Counts {
            input: self
                .input_tokens
                .checked_add(self.cache_creation_input_tokens)?
                .checked_add(self.cache_read_input_tokens)?,
            output: self.output_tokens,
            cached: self.cache_read_input_tokens,
        }
        .valid()
    }
    fn codex(&self) -> Option<Counts> {
        let c = Counts {
            input: self.input_tokens,
            output: self.output_tokens,
            cached: self.cached_input_tokens,
        }
        .valid()?;
        (self.total_tokens? == c.total()).then_some(c)
    }
}
#[derive(Deserialize)]
struct Row {
    #[serde(rename = "type")]
    kind: Option<String>,
}
#[derive(Deserialize)]
struct ClaudeRow {
    #[serde(rename = "sessionId")]
    session: String,
    #[serde(rename = "isSidechain", default)]
    side: bool,
    #[serde(rename = "agentId")]
    helper: Option<String>,
    version: Option<Value>,
    message: Message,
}
#[derive(Deserialize)]
struct Message {
    id: String,
    usage: Option<Usage>,
    model: Option<Value>,
}
#[derive(Deserialize)]
struct Step {
    step_index: u64,
    status: String,
    source: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_tokens: Option<u64>,
    model: Option<Value>,
}
#[derive(Deserialize)]
struct CodexRow {
    payload: Payload,
}
#[derive(Deserialize)]
struct Payload {
    #[serde(rename = "type")]
    kind: Option<String>,
    id: Option<String>,
    cwd: Option<PathBuf>,
    info: Option<Info>,
    cli_version: Option<Value>,
    model: Option<Value>,
}
#[derive(Deserialize)]
struct Info {
    total_token_usage: Option<Usage>,
}

/// Rótulo curto da CLI. Um formato estranho vira "desconhecido", sem derrubar a contagem.
fn label(v: Option<Value>) -> Option<String> {
    let v = v?;
    let s = v.as_str()?;
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"-._+[]".contains(&b);
    ((1..=48).contains(&s.len()) && s.bytes().all(plain)).then(|| s.to_owned())
}
#[derive(Default)]
struct Accumulator {
    seen: HashMap<String, Counts>,
    total: Counts,
    identified: bool,
    evidence: Evidence,
    /// O Codex informa o modelo antes do contador.
    model: Option<String>,
    /// Nome do subagente, quando o arquivo é de um.
    helper: Option<String>,
}
impl Accumulator {
    fn answered(&mut self, model: Option<String>) {
        self.evidence.responses += 1;
        if let Some(model) = model {
            if self.evidence.models.len() < 4 && !self.evidence.models.contains(&model) {
                self.evidence.models.push(model);
            }
        }
    }
    /// Diz se a resposta é nova. Uma linha repetida ou completada não conta de novo.
    fn count(&mut self, key: String, v: Counts) -> Option<bool> {
        let known = self.seen.get(&key);
        let new = known.is_none();
        if let Some(old) = known {
            if old == &v {
                return Some(false);
            }
            // Streaming clients can rewrite an earlier output count. Keep the
            // final one, but reject an inconsistent counter reset.
            if old.input != v.input || old.cached != v.cached || old.output > v.output {
                return None;
            }
            self.total.output -= old.output;
            self.total.input -= old.input;
            self.total.cached -= old.cached;
        }
        if self.seen.len() >= 100_000 {
            return None;
        }
        self.total = self.total.sum(v)?;
        self.seen.insert(key, v);
        Some(new)
    }
    fn line(&mut self, agent: &str, id: &str, project: &Path, line: &[u8]) -> Option<()> {
        let row: Row = serde_json::from_slice(line).ok()?;
        match (agent, row.kind.as_deref()?) {
            ("codex", "session_meta") => {
                let p = serde_json::from_slice::<CodexRow>(line).ok()?.payload;
                if self.identified || p.id.as_deref() != Some(id) || key(&p.cwd?) != key(project) {
                    return None;
                }
                self.identified = true;
                self.evidence.cli = label(p.cli_version);
            }
            ("codex", "turn_context") => {
                if let Ok(r) = serde_json::from_slice::<CodexRow>(line) {
                    self.model = label(r.payload.model);
                }
            }
            ("codex", "event_msg") => {
                let p = serde_json::from_slice::<CodexRow>(line).ok()?.payload;
                if p.kind.as_deref() == Some("token_count") {
                    if !self.identified {
                        return None;
                    }
                    if let Some(info) = p.info {
                        let v = info.total_token_usage?.codex()?;
                        if v.input < self.total.input
                            || v.output < self.total.output
                            || v.cached < self.total.cached
                        {
                            return None;
                        }
                        if v.total() > self.total.total() {
                            self.answered(self.model.clone());
                        }
                        self.total = v;
                    }
                }
            }
            ("claude", "assistant") => {
                let r: ClaudeRow = serde_json::from_slice(line).ok()?;
                if r.session != id {
                    return None;
                }
                if self.helper.is_some() {
                    if !r.side || r.helper != self.helper {
                        return None;
                    }
                } else if r.side {
                    self.evidence.partial = true;
                    return Some(());
                }
                let synthetic = |m: &Value| m.as_str() == Some("<synthetic>");
                if !r.message.model.as_ref().is_some_and(synthetic) {
                    if r.message.id.is_empty() || r.message.id.len() > 256 {
                        return None;
                    }
                    if self.count(r.message.id, r.message.usage?.claude()?)? {
                        self.answered(label(r.message.model));
                    }
                    self.evidence.cli = label(r.version);
                }
            }
            ("agy", "PLANNER_RESPONSE" | "CHECKPOINT") => {
                let r: Step = serde_json::from_slice(line).ok()?;
                if r.status == "DONE"
                    && r.source
                        .as_deref()
                        .is_none_or(|v| v == "MODEL" || row.kind.as_deref() == Some("CHECKPOINT"))
                {
                    if row.kind.as_deref() == Some("CHECKPOINT")
                        && r.input_tokens.is_none()
                        && r.output_tokens.is_none()
                    {
                        return Some(());
                    }
                    let cached = r.cache_read_tokens.unwrap_or(0);
                    let new = self.count(
                        r.step_index.to_string(),
                        Counts {
                            input: r.input_tokens?.checked_add(cached)?,
                            output: r.output_tokens?,
                            cached,
                        }
                        .valid()?,
                    )?;
                    if new {
                        self.answered(label(r.model));
                    }
                }
            }
            _ => {}
        }
        Some(())
    }
}
fn measure(
    reader: impl BufRead,
    agent: &str,
    id: &str,
    project: &Path,
    offset: u64,
) -> Option<(Counts, Evidence)> {
    tally(reader, agent, id, project, offset, None).filter(|(total, _)| total.total() > 0)
}
fn tally(
    reader: impl BufRead,
    agent: &str,
    id: &str,
    project: &Path,
    offset: u64,
    helper: Option<String>,
) -> Option<(Counts, Evidence)> {
    let mut sum = Accumulator {
        helper,
        ..Accumulator::default()
    };
    let mut base = (offset == 0).then(Counts::default);
    let mut pos = 0;
    let mut row = Vec::new();
    let mut reader = reader;
    loop {
        row.clear();
        let bytes = reader
            .by_ref()
            .take(8 * 1024 * 1024 + 1)
            .read_until(b'\n', &mut row)
            .ok()?;
        if bytes == 0 {
            break;
        }
        if bytes > 8 * 1024 * 1024 || !row.ends_with(b"\n") {
            return None;
        }
        if !row.iter().all(u8::is_ascii_whitespace) {
            sum.line(agent, id, project, &row)?
        }
        pos += bytes as u64;
        if pos == offset {
            base = Some(sum.total);
            sum.evidence = Evidence {
                cli: sum.evidence.cli,
                ..Evidence::default()
            };
        }
    }
    sum.evidence.format = format!("{agent}-1");
    Some((sum.total.since(base?)?, sum.evidence))
}
/// O Claude grava cada subagente em arquivo próprio, ao lado da conversa principal.
fn helper_logs(transcript: &Path, since: Option<u64>) -> Option<(HashMap<String, PathBuf>, bool)> {
    let mut files = HashMap::new();
    let session = transcript.with_extension("");
    let dir = session.join("subagents");
    // A conversa principal já teve seus ancestrais validados. Verifique cada
    // componente novo antes de consultar o seguinte, inclusive se for um link.
    for path in [&session, &dir] {
        match fs::symlink_metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some((files, false)),
            Ok(_) if local(path, true) => {}
            _ => return None,
        }
    }
    let mut remaining = 4096;
    let partial = scan_helpers(&dir, since, 0, &mut remaining, &mut files)?;
    Some((files, partial))
}

/// Um limite para a árvore inteira. No início só precisamos das bases diretas.
/// Na leitura, grupos aninhados recentes tornam a medição parcial.
fn scan_helpers(
    dir: &Path,
    since: Option<u64>,
    depth: u8,
    remaining: &mut usize,
    files: &mut HashMap<String, PathBuf>,
) -> Option<bool> {
    let mut partial = false;
    for entry in fs::read_dir(dir).ok()? {
        *remaining = remaining.checked_sub(1)?;
        let entry = entry.ok()?;
        let path = entry.path();
        let name = entry.file_name().into_string().ok()?;
        let meta = entry.metadata().ok()?;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return None;
        }
        if meta.is_dir() {
            if since.is_some() && !partial && name != "model-calls" {
                partial = depth >= 4
                    || !local(&path, true)
                    || scan_helpers(&path, since, depth + 1, remaining, files).unwrap_or(true);
            }
        } else if let Some(id) = name
            .strip_prefix("agent-")
            .and_then(|n| n.strip_suffix(".jsonl"))
        {
            if !local(&path, false) {
                return None;
            }
            if depth == 0 {
                files.insert(id.to_owned(), path);
            } else if runs::stamp(meta.modified().ok()?) >= since? {
                return Some(true);
            }
        }
    }
    Some(partial)
}

pub(crate) fn day(ms: u64) -> Option<PathBuf> {
    let ticks = (ms + 11644473600000) * 10000;
    let filetime = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut time = SYSTEMTIME::default();
    if unsafe { FileTimeToSystemTime(&filetime, &mut time) } == 0 {
        return None;
    }
    Some(format!(r"{:04}\{:02}\{:02}", time.wYear, time.wMonth, time.wDay).into())
}
/// Quando o Codex criou a conversa. Só o UUIDv7 traz a data.
pub fn stamp(id: &str) -> Option<u64> {
    if !crate::claude::uuid(id) || id.as_bytes()[14] != b'7' {
        return None;
    }
    u64::from_str_radix(&id[..13].replace('-', ""), 16).ok()
}
/// O número do Codex é desta abertura ou de depois? Sem data no número, não dá para afirmar.
pub fn made_since(id: &str, opened: u64) -> bool {
    stamp(id).is_some_and(|t| t + 1000 >= opened)
}
/// A conversa que a CLI mostrou nasceu nesta sessão? O número do Claude quem dá é o Órbita.
/// O do Antigravity não traz data, então vale a criação do registro, quando ele já existe.
pub fn fresh(agent: &str, profile: &Path, project: &Path, id: &str, opened: u64) -> bool {
    match agent {
        "claude" => true,
        "codex" => made_since(id, opened),
        _ => record(agent, profile, project, id).is_none_or(|file| {
            let made = file.metadata().and_then(|m| m.created());
            made.is_ok_and(|t| runs::stamp(t) + 1000 >= opened)
        }),
    }
}
/// Arquivo em que a CLI guarda esta conversa.
pub fn record(agent: &str, profile: &Path, project: &Path, id: &str) -> Option<PathBuf> {
    log_file(agent, profile, project, id, 0)
}
fn codex_log(root: &Path, id: &str, opened: u64) -> Option<PathBuf> {
    // A UUIDv7 provides the date. Avoid opening any other rollout, even
    // when several instances run from the very same project directory.
    let stamp = stamp(id)?;
    if stamp + 1000 < opened || stamp > runs::now() + 2000 {
        return None;
    }
    let mut result = None;
    for ms in [stamp, stamp.saturating_sub(86400000), stamp + 86400000] {
        let Some(day) = day(ms) else {
            continue;
        };
        let dir = root.join(day);
        if !dirs(&dir) {
            continue;
        }
        for entry in fs::read_dir(&dir).ok()?.take(4096).flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with("rollout-")
                && name.ends_with(&format!("-{id}.jsonl"))
                && local(&entry.path(), false)
            {
                if result.is_some() {
                    return None;
                }
                result = Some(entry.path());
            }
        }
    }
    result
}

/// Pasta do usuário, quando a CLI guarda os registros no lugar conhecido.
pub fn profile(agent: &str) -> Option<PathBuf> {
    let profile = home();
    if agent == "claude" {
        crate::claude::profile().ok()?;
    }
    if agent == "codex"
        && std::env::var_os("CODEX_HOME")
            .is_some_and(|p| key(Path::new(&p)) != key(&profile.join(".codex")))
    {
        return None;
    }
    Some(profile)
}
fn log_file(agent: &str, profile: &Path, project: &Path, id: &str, opened: u64) -> Option<PathBuf> {
    if !crate::claude::uuid(id) {
        return None;
    }
    match agent {
        "claude" => transcript(profile, project, id),
        "codex" => codex_log(&profile.join(r".codex\sessions"), id, opened),
        "agy" => {
            let dir = profile
                .join(r".gemini\antigravity-cli\brain")
                .join(id)
                .join(r".system_generated\logs");
            if !dirs(&dir) {
                return None;
            }
            ["transcript_full.jsonl", "transcript.jsonl"]
                .into_iter()
                .map(|f| dir.join(f))
                .find(|p| local(p, false))
        }
        _ => None,
    }
}
/// A CLI ainda tem a conversa e ela é desta pasta. Do Codex, lê só o cabeçalho.
pub fn resumable(agent: &str, profile: &Path, project: &Path, id: &str) -> bool {
    let Some(file) = log_file(agent, profile, project, id, 0) else {
        return false;
    };
    if agent != "codex" {
        return true;
    }
    (|| {
        let mut row = Vec::new();
        BufReader::new(fs::File::open(file).ok()?)
            .take(8 * 1024 * 1024)
            .read_until(b'\n', &mut row)
            .ok()?;
        if serde_json::from_slice::<Row>(&row).ok()?.kind.as_deref() != Some("session_meta") {
            return None;
        }
        let p = serde_json::from_slice::<CodexRow>(&row).ok()?.payload;
        Some(p.id.as_deref() == Some(id) && key(&p.cwd?) == key(project))
    })()
    .unwrap_or(false)
}

#[derive(Clone)]
pub struct Probe {
    pub identity: Identity,
    agent: &'static str,
    pub(crate) project: PathBuf,
    profile: PathBuf,
    pub(crate) opened: u64,
}
impl Probe {
    #[cfg(test)]
    pub fn lab(agent: &'static str, project: PathBuf, profile: PathBuf) -> Self {
        Self {
            identity: Identity::new(agent, &mut String::new()).unwrap(),
            agent,
            project,
            profile,
            opened: runs::now(),
        }
    }
    pub fn launch(agent: &'static str, args: &mut String, project: &Path) -> Option<Self> {
        let profile = profile(agent)?;
        let identity = Identity::new(agent, args)?;
        Some(Self {
            identity,
            agent,
            project: project.to_owned(),
            profile,
            opened: runs::now(),
        })
    }
    fn file(&self, id: &str) -> Option<PathBuf> {
        log_file(self.agent, &self.profile, &self.project, id, self.opened)
    }
    pub fn bind(&self, fresh: bool) -> Option<Bound> {
        let mut helpers = HashMap::new();
        let previous = if fresh {
            None
        } else {
            let path = self.file(&self.identity.get()?)?;
            let meta = path.metadata().ok()?;
            if self.agent == "claude" {
                for (name, file) in helper_logs(&path, None)?.0 {
                    helpers.insert(name, file.metadata().ok()?.len());
                }
            }
            Some((path, meta.len(), meta.created().ok()?))
        };
        Some(Bound {
            probe: self.clone(),
            previous,
            helpers,
            since: runs::now(),
        })
    }
}
#[derive(Clone)]
pub struct Bound {
    probe: Probe,
    previous: Option<(PathBuf, u64, std::time::SystemTime)>,
    /// Tamanho do registro de cada subagente quando a etapa começou.
    helpers: HashMap<String, u64>,
    since: u64,
}
impl Bound {
    /// Soma o que os subagentes fizeram nesta etapa. O que gerar dúvida fica de fora e é dito.
    fn helpers(&self, transcript: &Path, id: &str, total: &mut Counts, evidence: &mut Evidence) {
        let mut budget = 256 * 1024 * 1024_u64;
        let Some((files, partial)) = helper_logs(transcript, Some(self.since)) else {
            evidence.partial = true;
            return;
        };
        evidence.partial |= partial || self.helpers.keys().any(|name| !files.contains_key(name));
        for (name, path) in files {
            let start = self.helpers.get(&name).copied().unwrap_or(0);
            let Ok(len) = path.metadata().map(|m| m.len()) else {
                evidence.partial = true;
                continue;
            };
            if len == start {
                continue;
            }
            let sum = (|| {
                budget = budget.checked_sub(len)?;
                let file = fs::File::open(&path).ok().filter(|_| len > start)?;
                let reader = BufReader::new(file.take(len));
                let project = &self.probe.project;
                let (part, _) = tally(reader, "claude", id, project, start, Some(name))?;
                Some((total.sum(part)?, part.total() > 0))
            })();
            match sum {
                Some((sum, worked)) => {
                    *total = sum;
                    evidence.subagents += u32::from(worked);
                }
                None => evidence.partial = true,
            }
        }
    }
    pub fn read(&self) -> Option<(Counts, Evidence)> {
        let p = &self.probe;
        let id = p.identity.get()?;
        let path = p.file(&id)?;
        let file = fs::File::open(&path).ok()?;
        let meta = file.metadata().ok()?;
        let born = meta.created().ok()?;
        if born.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64 + 1000 < p.opened
            || meta.len() > 128 * 1024 * 1024
        {
            return None;
        }
        let offset = if let Some((old, len, created)) = &self.previous {
            if *old != path || *created != born || meta.len() <= *len {
                return None;
            }
            *len
        } else {
            0
        };
        let (mut total, mut evidence) = measure(
            BufReader::new(file.take(meta.len())),
            p.agent,
            &id,
            &p.project,
            offset,
        )?;
        if p.agent == "claude" {
            self.helpers(&path, &id, &mut total, &mut evidence);
        }
        (p.identity.get()? == id && fs::metadata(path).ok()?.len() == meta.len())
            .then_some((total, evidence))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn subagent_scan_rejects_incomplete_listing() {
        let root = crate::tests::Scratch::new();
        let dir = root.dir("subagents");
        fs::write(dir.join("first"), "x").unwrap();
        fs::write(dir.join("second"), "x").unwrap();
        for since in [None, Some(0)] {
            assert!(scan_helpers(&dir, since, 0, &mut 1, &mut HashMap::new()).is_none());
            assert_eq!(
                scan_helpers(&dir, since, 0, &mut 2, &mut HashMap::new()),
                Some(false)
            );
        }
    }
    fn read(agent: &str, s: &str, start: usize) -> Option<Counts> {
        measure(
            s.as_bytes(),
            agent,
            "s",
            Path::new("C:\\Work"),
            start as u64,
        )
        .map(|(total, _)| total)
    }
    fn row(v: serde_json::Value) -> String {
        format!("{v}\n")
    }
    fn codex(n: u64, out: u64) -> String {
        row(
            json!({"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":n,"cached_input_tokens":n/2,"output_tokens":out,"reasoning_output_tokens":out/2,"total_tokens":n+out}}}}),
        )
    }
    fn meta() -> String {
        row(json!({"type":"session_meta","payload":{"id":"s","cwd":"C:\\work"}}))
    }
    #[test]
    fn codex_uses_latest_cumulative_counts_and_checks_id_cwd_and_resets() {
        let first = meta() + &codex(100, 20);
        let r = first.clone() + &codex(100, 20) + &codex(310, 60);
        assert_eq!(
            read("codex", &r, first.len()).unwrap(),
            Counts {
                input: 210,
                cached: 105,
                output: 40
            }
        );
        assert_eq!(read("codex", &r, 0).unwrap().total(), 370);
        for bad in [
            r.replace("work", "another"),
            r.replace("\"s\"", "\"x\""),
            r.clone() + &codex(110, 30),
            r.clone() + &meta(),
            r.clone() + "{",
            r.replace("370", "123"),
        ] {
            assert!(read("codex", &bad, 0).is_none());
        }
        assert!(read("codex", &r, r.len()).is_none());
        assert!(read("codex", &r, 3).is_none());
    }
    #[test]
    fn claude_deduplicates_blocks_and_includes_cache_once() {
        let response = |id: &str, n| {
            row(
                json!({"sessionId":"s","type":"assistant","message":{"id":id,"content":[{"type":"text","text":"PRIVATE"}],"usage":{"input_tokens":10,"cache_creation_input_tokens":100,"cache_read_input_tokens":350,"output_tokens":n}}}),
            )
        };
        let a = response("one", 5);
        let b = response("two", 40);
        let r = a.clone() + &a + &b + &b;
        let c = read("claude", &r, a.len()).unwrap();
        assert_eq!(
            c,
            Counts {
                input: 460,
                output: 40,
                cached: 350
            }
        );
        assert_eq!(read("claude", &r, 0).unwrap().total(), 965);
        assert!(!serde_json::to_string(&c).unwrap().contains("PRIVATE"));
        assert!(read("claude", &b.replace("\"s\"", "\"other\""), 0).is_none());
        assert!(read("claude", &b.replace("input_tokens", "wrong"), 0).is_none());
    }
    #[test]
    fn agy_counts_completed_steps_not_status_context_or_repeated_lines() {
        let a = row(
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","step_index":3,"status":"DONE","input_tokens":210,"output_tokens":60,"cache_read_tokens":700}),
        );
        let b = row(
            json!({"type":"CHECKPOINT","step_index":5,"status":"DONE","input_tokens":8,"output_tokens":2,"cache_read_tokens":0}),
        );
        let r = a.clone() + &a + &b + &a.replace("DONE", "RUNNING");
        assert_eq!(read("agy", &r, 0).unwrap().total(), 980);
        assert_eq!(read("agy", &r, a.len()).unwrap().total(), 10);
        assert!(read("agy", &a.replace("210", "18446744073709551615"), 0).is_none());
        assert!(read("agy", &a.replace("input_tokens", "context_window"), 0).is_none());
    }
    #[test]
    fn valid_new_session_then_delta_rejects_truncation() {
        let temp = crate::tests::Scratch::new();
        let project = temp.dir("Demo");
        let identity = Identity::new("claude", &mut String::new()).unwrap();
        let id = identity.get().unwrap();
        let encoded: String = project
            .to_string_lossy()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        let dir = temp.dir(&format!(r".claude\projects\{encoded}"));
        let file = dir.join(format!("{id}.jsonl"));
        let probe = Probe {
            identity,
            profile: temp.0.clone(),
            project,
            agent: "claude",
            opened: runs::now(),
        };
        let first = probe.bind(true).unwrap();
        assert!(probe.bind(false).is_none() && first.read().is_none());
        let a = row(
            json!({"type":"assistant","sessionId":id,"message":{"id":"aa","usage":{"input_tokens":21,"output_tokens":11}}}),
        );
        fs::write(&file, &a).unwrap();
        assert_eq!(first.read().unwrap().0.total(), 32);
        let next = probe.bind(false).unwrap();
        assert!(next.read().is_none());
        fs::write(
            &file,
            a.clone() + &a.replace("\"aa\"", "\"bb\"").replace(":21,", ":31,"),
        )
        .unwrap();
        assert_eq!(next.read().unwrap().0.total(), 42);
        fs::write(file, &a).unwrap();
        assert!(next.read().is_none());
    }
}
