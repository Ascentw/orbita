//! Only catalog entries can become process arguments. IDs are scoped to each
//! CLI: Claude on Antigravity still uses the Google account and AGY variant ID.
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct Model {
    pub agent: &'static str,
    pub id: &'static str,
    pub name: &'static str,
    pub levels: &'static [&'static str],
}
const GPT: &[&str] = &["low", "medium", "high", "xhigh", "max", "ultra"];
const STD: &[&str] = &["low", "medium", "high", "xhigh", "max"];
const GEM: &[&str] = &["low", "medium", "high", "xhigh"];
const THREE: &[&str] = &["low", "medium", "high"];
const fn entry(
    agent: &'static str,
    id: &'static str,
    name: &'static str,
    levels: &'static [&'static str],
) -> Model {
    Model {
        agent,
        id,
        name,
        levels,
    }
}
pub const CATALOG: &[Model] = &[
    entry("codex", "gpt-6.3-astra", "GPT-6.3 Astra", GPT),
    entry("codex", "gpt-6.2-sol", "GPT-6.2 Sol", GPT),
    entry("codex", "gpt-6-luna", "GPT-6 Luna", STD),
    entry("codex", "gpt-6.1-terra", "GPT-6.1 Terra", GPT),
    entry("codex", "gpt-6.2-astra", "GPT-6.2 Astra", GPT),
    entry("codex", "gpt-6.1-sol", "GPT-6.1 Sol", GPT),
    entry("codex", "gpt-6-astra", "GPT-6 Astra", GPT),
    entry("codex", "gpt-6-sol", "GPT-6 Sol", GPT),
    entry("codex", "gpt-5.6-luna", "GPT-5.6 Luna", STD),
    entry("claude", "claude-opus-5-6", "Opus 5.6", STD),
    entry("claude", "claude-opus-5-5", "Opus 5.5", STD),
    entry("claude", "claude-sonnet-5-6", "Sonnet 5.6", STD),
    entry("claude", "claude-sonnet-5-5", "Sonnet 5.5", STD),
    entry("claude", "claude-haiku-5-5", "Haiku 5.5", STD),
    entry("agy", "gemini-4-neon", "Gemini Neon", GEM),
    entry("agy", "gemini-helium", "Gemini Helium", GEM),
    entry("agy", "gemini-4-carbon", "Gemini Carbon", THREE),
    entry("agy", "gemini-4-hydrogen", "Gemini Hydrogen", GEM),
    entry(
        "agy",
        "gemini-pro-orchestrator-neon",
        "Orchestrator Neon",
        &[],
    ),
    entry("agy", "gemini-pro-orchestrator", "Orchestrator Carbon", &[]),
    entry("agy", "claude-opus-5-5", "Opus 5.5", THREE),
    entry("agy", "claude-sonnet-5-5", "Sonnet 5.5", THREE),
];

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Tuning {
    pub model: String,
    pub effort: String,
}
impl Tuning {
    pub fn args(&self, agent: &str) -> Result<String, String> {
        let error = "Escolha um modelo e um esforço compatíveis com esta CLI.";
        if !matches!(agent, "codex" | "claude" | "agy") {
            return Err(error.into());
        }
        if self.model.is_empty() && self.effort.is_empty() {
            return Ok(String::new());
        }
        let entry = CATALOG
            .iter()
            .find(|m| m.agent == agent && m.id == self.model)
            .ok_or(error)?;
        let level = self.effort.as_str();
        if entry.levels.is_empty() {
            return if level.is_empty() {
                Ok(format!(" --model {}", entry.id))
            } else {
                Err(error.into())
            };
        }
        if !entry.levels.contains(&level) {
            return Err(error.into());
        }
        let id = entry.id;
        Ok(match agent {
            "codex" => format!(" --model {id} -c model_reasoning_effort={level}"),
            "claude" => format!(" --model {id} --effort {level}"),
            // The installed AGY returns e.g. gemini-helium-medium in agy models.
            "agy" => format!(" --model {id}-{level}"),
            _ => return Err(error.into()),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn args(a: &str, m: &str, e: &str) -> Result<String, String> {
        Tuning {
            model: m.into(),
            effort: e.into(),
        }
        .args(a)
    }
    #[test]
    fn per_cli_arguments_match_catalog() {
        assert_eq!(
            args("claude", "claude-opus-5-6", "xhigh").unwrap(),
            " --model claude-opus-5-6 --effort xhigh"
        );
        assert!(args("agy", "claude-opus-5-6", "xhigh").is_err());
        assert_eq!(
            args("codex", "gpt-6.2-sol", "medium").unwrap(),
            " --model gpt-6.2-sol -c model_reasoning_effort=medium"
        );
        assert_eq!(
            args("codex", "gpt-6.3-astra", "xhigh").unwrap(),
            " --model gpt-6.3-astra -c model_reasoning_effort=xhigh"
        );
        assert_eq!(
            args("claude", "claude-opus-5-5", "high").unwrap(),
            " --model claude-opus-5-5 --effort high"
        );
        assert_eq!(
            args("agy", "gemini-helium", "medium").unwrap(),
            " --model gemini-helium-medium"
        );
        assert_eq!(
            args("agy", "claude-opus-5-5", "high").unwrap(),
            " --model claude-opus-5-5-high"
        );
        assert_eq!(
            args("agy", "gemini-pro-orchestrator-neon", "").unwrap(),
            " --model gemini-pro-orchestrator-neon"
        );
        let mut seen = std::collections::HashSet::new();
        for m in CATALOG {
            assert!(seen.insert((m.agent, m.id)));
            assert!(m
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-.".contains(&b)));
            for &level in m.levels {
                assert!(args(m.agent, m.id, level).is_ok())
            }
        }
    }
    #[test]
    fn cannot_inject_options_or_use_another_providers_limits() {
        for (a, m, e) in [
            ("codex", "gpt-6.3-astra --other", "medium"),
            ("codex", "gpt-6-luna", "ultra"),
            ("claude", "gpt-6.3-astra", "high"),
            ("agy", "gemini-helium", "high --mode auto"),
            ("agy", "claude-opus-5-5", "max"),
            ("agy", "gemini-pro-orchestrator", "low"),
            ("agy", "gemini-4-neon", ""),
            ("codex", "", "high"),
            ("other", "", ""),
        ] {
            assert!(args(a, m, e).is_err())
        }
        for a in ["agy", "claude", "codex"] {
            assert_eq!(args(a, "", "").unwrap(), "")
        }
    }
}
