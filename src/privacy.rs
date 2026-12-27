//! Optional, read-only summary of global CLI configuration. Only fixed status
//! labels and flags cross the WebView boundary. No paths, raw values or errors.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env,
    ffi::OsString,
    fs::OpenOptions,
    io::{ErrorKind, Read},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
};
use windows_sys::Win32::Storage::FileSystem::*;

const LIMIT: u64 = 512 * 1024;
type Input = Result<Option<String>, ()>;
type Env<'a> = dyn Fn(&str) -> Option<OsString> + 'a;

fn file(env: &Env, key: &str, default: &str, name: &str) -> Input {
    let dir = match env(key) {
        Some(custom) => PathBuf::from(custom),
        None => PathBuf::from(env("USERPROFILE").ok_or(())?).join(default),
    };
    read_local(&dir.join(name))
}

pub(crate) fn read_local(path: &Path) -> Input {
    read_limited(path, LIMIT)
}
pub(crate) fn read_limited(path: &Path, limit: u64) -> Input {
    // Exclude UNC/device paths, relative paths, alternate streams and mapped
    // network drives before trying to open anything.
    let mut parts = path.components();
    if !matches!(parts.next(),Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        || parts.next() != Some(Component::RootDir)
        || !parts.all(|c| matches!(c,Component::Normal(s) if s.to_str().is_some_and(|s| !s.contains(':') && !s.ends_with(['.', ' '])))) {
        return Err(());
    }
    let mut ancestors = path.ancestors().collect::<Vec<_>>().into_iter().rev();
    let root = ancestors.next().ok_or(())?;
    if unsafe { GetDriveTypeW(crate::wide(root).as_ptr()) } != 3 {
        return Err(());
    }
    // Hold parent handles without delete sharing while opening the next
    // component. Never follow junctions, symlinks or cloud placeholders.
    let mut parents = Vec::new();
    for part in ancestors {
        let mut options = OpenOptions::new();
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        if part == path {
            options.read(true).share_mode(FILE_SHARE_READ);
        } else {
            options
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
        }
        let handle = match options.open(part) {
            Ok(handle) => handle,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(()),
        };
        let meta = handle.metadata().map_err(|_| ())?;
        if meta.file_attributes()
            & (FILE_ATTRIBUTE_REPARSE_POINT
                | FILE_ATTRIBUTE_OFFLINE
                | FILE_ATTRIBUTE_RECALL_ON_OPEN
                | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
            != 0
        {
            return Err(());
        }
        if part != path {
            if !meta.is_dir() {
                return Err(());
            }
            parents.push(handle);
            continue;
        }
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if !meta.is_file()
            || meta.len() > limit
            || unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
        {
            return Err(());
        }
        let mut data = String::new();
        handle
            .take(limit + 1)
            .read_to_string(&mut data)
            .map_err(|_| ())?;
        if data.len() as u64 > limit {
            return Err(());
        }
        return Ok(Some(data));
    }
    Err(())
}

fn status(metrics: &str, extra: bool) -> Value {
    json!({"metrics":metrics,"extra":extra})
}

// https://developers.openai.com/codex/config-reference/
fn codex(input: Input) -> Value {
    let unknown = status("unknown", false);
    let Ok(text) = input else { return unknown };
    let Some(text) = text else {
        return status("default", false);
    };
    let Ok(doc) = toml_edit::Document::parse(text.trim_start_matches('\u{feff}')) else {
        return unknown;
    };
    let root = doc.as_table();
    if ["analytics", "otel"].iter().any(|key| {
        root.get(key)
            .is_some_and(|item| item.as_table_like().is_none())
    }) {
        return unknown;
    }
    let field = |name: &str| root.get("otel").and_then(|t| t.get(name));
    let otlp = |item: &toml_edit::Item| {
        matches!(item.as_str(), Some("otlp-http" | "otlp-grpc"))
            || item.get("otlp-http").is_some()
            || item.get("otlp-grpc").is_some()
    };
    let extra = ["metrics_exporter", "exporter", "trace_exporter"]
        .iter()
        .filter_map(|key| field(key))
        .any(otlp);
    let statsig = match root.get("analytics").and_then(|t| t.get("enabled")) {
        None => "default",
        Some(v) => match v.as_bool() {
            Some(true) => "on",
            Some(false) => "off",
            None => "unknown",
        },
    };
    let metrics = match field("metrics_exporter") {
        None => statsig,
        Some(v) if otlp(v) => "on",
        Some(v) => match v.as_str() {
            Some("none") => "off",
            Some("statsig") => statsig,
            _ => "unknown",
        },
    };
    status(metrics, extra)
}

// https://code.claude.com/docs/en/env-vars
#[derive(Deserialize, Default)]
struct Settings {
    #[serde(default)]
    env: Flags,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
struct Flags {
    disable_telemetry: Option<String>,
    claude_code_disable_nonessential_traffic: Option<String>,
    do_not_track: Option<String>,
    claude_code_enable_telemetry: Option<String>,
}

fn boolean(value: &str) -> Result<bool, ()> {
    match value.to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "" | "0" | "false" | "no" | "off" => Ok(false),
        _ => Err(()),
    }
}

fn claude(input: Input, env: &Env) -> Value {
    let parsed = match input {
        Ok(None) => Some(Flags::default()),
        Ok(Some(text)) => serde_json::from_str::<Settings>(text.trim_start_matches('\u{feff}'))
            .ok()
            .map(|s| s.env),
        Err(()) => None,
    };
    let mut uncertain = parsed.is_none();
    let flags = parsed.unwrap_or_default();
    let mut off = false;
    let mut extra = false;
    for (key, setting) in [
        ("DISABLE_TELEMETRY", flags.disable_telemetry),
        (
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
            flags.claude_code_disable_nonessential_traffic,
        ),
        ("DO_NOT_TRACK", flags.do_not_track),
        (
            "CLAUDE_CODE_ENABLE_TELEMETRY",
            flags.claude_code_enable_telemetry,
        ),
    ] {
        let mut previous = None;
        let variable = env(key).and_then(|s| s.into_string().map_err(|_| uncertain = true).ok());
        for value in [setting, variable].into_iter().flatten() {
            let flag = match key {
                "DO_NOT_TRACK" | "CLAUDE_CODE_ENABLE_TELEMETRY" => boolean(&value),
                _ => Ok(!value.is_empty()),
            };
            let Ok(flag) = flag else {
                uncertain = true;
                continue;
            };
            if key == "CLAUDE_CODE_ENABLE_TELEMETRY" {
                extra |= flag
            } else {
                if previous.is_some_and(|v| v != flag) {
                    uncertain = true
                }
                off |= flag;
            }
            previous = Some(flag);
        }
    }
    status(
        if uncertain {
            "unknown"
        } else if off {
            "off"
        } else {
            "default"
        },
        extra,
    )
}

fn inspect(env: &Env) -> Value {
    json!({
        "codex":codex(file(env,"CODEX_HOME",".codex","config.toml")),
        "claude":claude(file(env,"CLAUDE_CONFIG_DIR",".claude","settings.json"),env),
        "agy":status("account",false)
    })
}

pub fn check() -> Value {
    inspect(&|key| env::var_os(key))
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_distinguishes_explicit_fallback_invalid_and_exporters() {
        for (cfg, level, extra) in [
            ("", "default", false),
            ("analytics.enabled = false", "off", false),
            ("analytics.enabled = true", "on", false),
            ("[analytics]\nenabled='false'", "unknown", false),
            ("[analytics]\nenabled=true\n[otel]\nmetrics_exporter='none'", "off", false),
            ("[analytics]\nenabled=false\n[otel]\nmetrics_exporter='statsig'", "off", false),
            ("[analytics]\nenabled=false\n[otel.metrics_exporter.otlp-http]\nendpoint='private-test'", "on", true),
            ("[otel]\nmetrics_exporter='none'\ntrace_exporter='otlp-grpc'", "off", true),
            ("[broken", "unknown", false),
        ] {
            assert_eq!(codex(Ok(Some(cfg.into()))),status(level,extra));
        }
        assert_eq!(codex(Err(())), status("unknown", false));
    }

    #[test]
    fn claude_explicit_optout_can_coexist_with_custom_exporter() {
        let local = |v: &str| claude(Ok(Some(v.to_owned())), &|_| None);
        assert_eq!(local("{}"), status("default", false));
        assert_eq!(
            local(r#"{"env":{"DISABLE_TELEMETRY":"false","CLAUDE_CODE_ENABLE_TELEMETRY":"1"}}"#),
            status("off", true)
        );
        assert_eq!(
            local(r#"{"env":{"DO_NOT_TRACK":"0"}}"#),
            status("default", false)
        );
        assert_eq!(
            local(r#"{"env":{"DO_NOT_TRACK":"1"}}"#),
            status("off", false)
        );
        assert_eq!(local("not json"), status("unknown", false));
        assert_eq!(
            claude(Ok(None), &|k| (k == "DISABLE_TELEMETRY")
                .then(|| "1".into())),
            status("off", false)
        );
    }

    #[test]
    fn only_status_labels_cross_the_app_boundary() {
        let temp = env::temp_dir().join(format!("orbita-test-privacy-{}", std::process::id()));
        std::fs::create_dir(&temp).unwrap();
        let c = temp.join("config.toml");
        let a = temp.join("settings.json");
        std::fs::write(&c, "analytics.enabled = false\nprivate = 'sample secret'").unwrap();
        std::fs::write(
            &a,
            r#"{"private":"secret test","env":{"DO_NOT_TRACK":"1"}}"#,
        )
        .unwrap();
        let result = inspect(&|k| {
            matches!(k, "CODEX_HOME" | "CLAUDE_CONFIG_DIR").then(|| temp.clone().into_os_string())
        });
        std::fs::remove_file(c).unwrap();
        std::fs::remove_file(a).unwrap();
        std::fs::remove_dir(temp).unwrap();
        assert_eq!(
            result,
            json!({"codex":status("off",false),"claude":status("off",false),"agy":status("account",false)})
        );
        for path in [
            r"\\example.invalid\folder\config.toml",
            r"C:\dir\..\bad",
            r".\config.toml",
        ] {
            assert!(read_local(Path::new(path)).is_err());
        }
    }
}
