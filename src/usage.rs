//! Fixed, on-demand account requests. Codex and AGY expose only counters.
//! Claude Code requires a separate interactive terminal for /usage.
use serde_json::{json, Value};
use std::{
    io::Read,
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
const FAILED: &str = "Não foi possível consultar a cota. Confira o login e a conexão do AGY.";
pub(crate) fn parse(bytes: &[u8]) -> Result<Value, String> {
    let raw: Value = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
    let response = raw["response"].as_str().ok_or(FAILED)?;
    let mut data = serde_json::Map::new();
    for line in response.lines() {
        let mut cols = line.split('\t');
        let group = match cols.next() {
            Some("Gemini Models") => "gemini",
            Some("Claude and GPT models") => "other",
            _ => continue,
        };
        let period = match cols.next() {
            Some("Weekly Limit Remaining") => "week",
            Some("Five Hour Limit Remaining") => "window",
            _ => continue,
        };
        let Some(remaining) = cols
            .next()
            .and_then(|v| v.strip_suffix('%'))
            .and_then(|s| s.parse::<u8>().ok())
            .filter(|v| *v <= 100)
        else {
            continue;
        };
        let reset = cols.next().filter(|s| {
            s.len() == 20
                && s.ends_with('Z')
                && s.chars().all(|c| c.is_ascii_digit() || "-TZ:".contains(c))
        });
        data.insert(
            format!("{group}_{period}"),
            json!({"left":remaining,"reset":reset}),
        );
    }
    if data.is_empty() {
        return Err(FAILED.into());
    }
    Ok(Value::Object(data))
}
pub(crate) fn check(exe: &Path) -> Result<Value, String> {
    let mut child = Command::new(exe)
        .args(["usage", "--json"])
        .current_dir(exe.parent().ok_or(FAILED)?)
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| FAILED)?;
    let pipe = child.stdout.take().ok_or(FAILED)?;
    let (sender, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut data = Vec::new();
        if pipe.take(128 * 1024).read_to_end(&mut data).is_ok() {
            let _ = sender.send(data);
        }
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                return parse(
                    &rx.recv_timeout(Duration::from_secs(1))
                        .map_err(|_| FAILED)?,
                )
            }
            Ok(None) if start.elapsed() < Duration::from_secs(20) => {
                std::thread::sleep(Duration::from_millis(100))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(FAILED.into());
            }
        }
    }
}
#[test]
fn quota_response_exposes_only_known_counters_and_times() {
    let v = json!({"conversation_id":"sensitive","response":"Gemini Models\tWeekly Limit Remaining\t73%\t2027-01-01T10:00:00Z\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\nprivate info\nGemini Models\tFive Hour Limit Remaining\t101%\t"});
    let got = parse(v.to_string().as_bytes()).unwrap();
    assert_eq!(got["gemini_week"]["left"], 73);
    assert_eq!(got["other_window"]["left"], 100);
    assert!(got["other_window"]["reset"].is_null());
    assert_eq!(got.as_object().unwrap().len(), 2);
    assert!(parse(b"{}").is_err());
}

const CODEX_ERROR: &str =
    "O Codex não informou os limites. Confira a conexão, o login e o plano em /status.";
fn codex_rows(result: &Value) -> Result<Value, String> {
    let grouped = &result["rateLimitsByLimitId"]["codex"];
    let fallback = &result["rateLimits"];
    let limits = if grouped.is_object() {
        grouped
    } else if fallback
        .get("limitId")
        .is_none_or(|v| v.is_null() || v == "codex")
    {
        fallback
    } else {
        return Err(CODEX_ERROR.into());
    };
    let mut rows = serde_json::Map::new();
    for s in [&limits["primary"], &limits["secondary"]] {
        let key = match s["windowDurationMins"].as_u64() {
            Some(300) => "window",
            Some(10080) => "week",
            _ => continue,
        };
        let Some(used) = s["usedPercent"]
            .as_f64()
            .filter(|v| (0.0..=100.0).contains(v))
        else {
            continue;
        };
        let reset = s["resetsAt"]
            .as_u64()
            .filter(|v| *v > 0 && *v < 253402300800)
            .map(|v| v * 1000);
        rows.insert(key.into(), json!({"left":100.0-used,"reset":reset}));
    }
    if rows.is_empty() {
        return Err(CODEX_ERROR.into());
    }
    Ok(Value::Object(rows))
}
fn codex_rpc(reader: impl Read, mut writer: impl std::io::Write) -> Result<Value, String> {
    use std::io::{BufRead, BufReader};
    let mut send = |v: Value| {
        writeln!(writer, "{v}")
            .and_then(|_| writer.flush())
            .map_err(|_| CODEX_ERROR)
    };
    send(
        json!({"method":"initialize","id":1,"params":{"clientInfo":{"name":"orbita","title":"Orbita","version":env!("CARGO_PKG_VERSION")}}}),
    )?;
    let mut expected = 1;
    for line in BufReader::new(reader.take(512 * 1024)).lines() {
        let line = line.map_err(|_| CODEX_ERROR)?;
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if message["id"] != expected || message.get("method").is_some() {
            continue;
        }
        if !message["result"].is_object() || !message["error"].is_null() {
            return Err(CODEX_ERROR.into());
        }
        if expected == 2 {
            return codex_rows(&message["result"]);
        }
        send(json!({"method":"initialized"}))?;
        send(json!({"method":"account/rateLimits/read","id":2}))?;
        expected = 2;
    }
    Err(CODEX_ERROR.into())
}
pub fn codex(exe: &Path) -> Result<Value, String> {
    let mut child = Command::new(exe)
        .args([
            "app-server",
            "--listen",
            "stdio://",
            "-c",
            "analytics.enabled=false",
            "-c",
            "otel.exporter=\"none\"",
            "-c",
            "otel.metrics_exporter=\"none\"",
            "-c",
            "otel.trace_exporter=\"none\"",
        ])
        .current_dir(exe.parent().ok_or(CODEX_ERROR)?)
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| CODEX_ERROR)?;
    let (tx, rx) = std::sync::mpsc::channel();
    if let (Some(read), Some(write)) = (child.stdout.take(), child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = tx.send(codex_rpc(read, write));
        });
    } else {
        drop(tx)
    }
    let result = rx.recv_timeout(Duration::from_secs(18));
    let _ = child.kill();
    let _ = child.wait();
    result.map_err(|_| CODEX_ERROR)?
}

// Only use a dedicated empty folder for Claude's interactive /usage command.
// Never run this inside an imported project. No automatic trust response.
pub fn claude_dir(dir: &Path) -> Result<std::path::PathBuf, String> {
    use std::{fs, os::windows::fs::MetadataExt};
    const BAD:&str="A pasta reservada às cotas deve estar vazia e sem links. Confira Cotas-Claude no cadastro local.";
    let path = dir.join("Cotas-Claude");
    let local_directory = |p: &Path| -> Result<(), String> {
        let meta = fs::symlink_metadata(p).map_err(|_| BAD)?;
        if !meta.is_dir()
            || meta.file_attributes()
                & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
                != 0
        {
            return Err(BAD.into());
        }
        Ok(())
    };
    local_directory(dir)?;
    match fs::create_dir(&path) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        _ => return Err(BAD.into()),
    }
    local_directory(&path)?;
    if fs::read_dir(&path).map_err(|_| BAD)?.next().is_some() {
        return Err(BAD.into());
    }
    Ok(path)
}

/// Tall enough for the whole /usage page. Its limits sit at the top, above a list that grows.
const METER_ROWS: i16 = 120;

/// One isolated terminal per explicit request. No keystrokes from project
/// sessions, no automatic trust, no profile mutation by the host.
pub struct Meter {
    pub id: u64,
    pty: crate::pty::Pty,
    confirmed: bool,
    moved: bool,
    _cancel: std::sync::mpsc::Sender<()>,
}
impl Meter {
    pub fn start(
        id: u64,
        exe: &Path,
        dir: &Path,
        proxy: crate::EventLoopProxy<crate::Action>,
    ) -> Result<Self, String> {
        use crate::Action;
        let cwd = claude_dir(dir)?;
        let (reader, end) = (proxy.clone(), proxy.clone());
        let count = std::cell::Cell::new(0usize);
        const MAX: usize = 512 * 1024;
        const ARGS: &str = r#"/usage --restricted --safe-mode --strict-mcp-config --permission-mode plan --no-chrome --tools """#;
        let pty = crate::pty::Pty::launch_filtered(
            exe,
            ARGS,
            &cwd,
            &crate::pty::CLAUDE_PRIVACY,
            move |buf| {
                if count.get() > MAX {
                    return;
                }
                count.set(count.get() + buf.len());
                let event = if count.get() > MAX {
                    Action::MeterDone(id)
                } else {
                    Action::MeterBytes(id, buf)
                };
                let _ = reader.send_event(event);
            },
            move |_| {
                let _ = end.send_event(Action::MeterDone(id));
            },
        )
        .map_err(|_| "Não foi possível abrir /usage no Claude Code.")?;
        pty.resize(100, METER_ROWS);
        let (cancel, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            if matches!(
                rx.recv_timeout(Duration::from_secs(100)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            ) {
                let _ = proxy.send_event(Action::MeterDone(id));
            }
        });
        Ok(Self {
            id,
            pty,
            confirmed: false,
            moved: false,
            _cancel: cancel,
        })
    }
    pub fn confirm(&mut self, dir: &Path, choose: bool) -> Result<(), String> {
        if !self.confirmed {
            claude_dir(dir)?;
            // Each of these keys requires its own user gesture. Never send
            // an arrow and Enter together. No free-form input is accepted.
            let key = if choose {
                if self.moved {
                    return Err("Confira a opção selecionada no Claude.".into());
                }
                self.moved = true;
                "\x1b[B"
            } else {
                self.confirmed = true;
                "\r"
            };
            self.pty
                .tx
                .send(key.into())
                .map_err(|_| "O Claude já encerrou a consulta.")?;
        }
        Ok(())
    }
}

#[test]
fn hidden_terminal_and_its_reader_have_the_same_height() {
    assert!(include_str!("../web/usage.js").contains(&format!("rows: {METER_ROWS},")));
}

#[test]
fn codex_returns_only_supported_windows_in_remaining_units() {
    let result = json!({"email":"private", "rateLimits":{"primary":{"windowDurationMins":300,"usedPercent":44}}, "rateLimitsByLimitId":{"codex":{"primary":{"windowDurationMins":10080,"resetsAt":1800000010,"usedPercent":38},"secondary":{"windowDurationMins":300,"usedPercent":100}}}});
    let src = format!(
        "{{\"id\":1,\"result\":{{}}}}\n{{\"method\":\"unexpected\"}}\n{}\n",
        json!({"id":2,"result":result})
    );
    let mut out = vec![];
    let rows = codex_rpc(src.as_bytes(), &mut out).unwrap();
    assert_eq!(
        rows,
        json!({"week":{"left":62.0,"reset":1800000010000u64},"window":{"left":0.0,"reset":null}})
    );
    let requests: Vec<_> = std::str::from_utf8(&out)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap()["method"].clone())
        .collect();
    assert_eq!(
        requests,
        ["initialize", "initialized", "account/rateLimits/read"]
    );
    assert_eq!(
        codex_rows(&json!({"rateLimits":{"primary":{"windowDurationMins":300,"usedPercent":44}}}))
            .unwrap()["window"]["left"],
        56.0
    );
}
#[test]
fn unknown_or_invalid_windows_are_not_zero() {
    for (mins, used) in [(300, -1), (300, 101), (99, 45)] {
        assert!(codex_rows(
            &json!({"rateLimits":{"primary":{"windowDurationMins":mins,"usedPercent":used}}})
        )
        .is_err())
    }
    assert!(codex_rows(&json!({"rateLimits":{"limitId":"unrelated","primary":{"windowDurationMins":300,"usedPercent":0}}})).is_err());
    assert!(
        codex_rpc(
            b"{\"id\":1,\"error\":{\"message\":\"private\"}}\n".as_slice(),
            vec![]
        )
        .unwrap_err()
            == CODEX_ERROR
    )
}
