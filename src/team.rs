//! A map records decisions. Only the operator advances the flow.
use crate::models::Tuning;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    #[default]
    Lead,
    Advisor,
    Build,
    Review,
    Decision,
    Done,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub lead: String,
    pub advisor: String,
    pub build: String,
    pub review: String,
    #[serde(default)]
    pub tuning: BTreeMap<String, Tuning>,
}
impl Default for Plan {
    fn default() -> Self {
        Self {
            lead: "claude".into(),
            advisor: String::new(),
            build: "codex".into(),
            review: "claude".into(),
            tuning: BTreeMap::new(),
        }
    }
}
const BAD: &str = "Confira os papéis e os modelos no mapa da equipe.";
impl Plan {
    pub fn upgrade_opus(&mut self, preserve: Option<Stage>) -> bool {
        let mut deferred = false;
        for (name, stage) in [
            ("lead", Stage::Lead),
            ("advisor", Stage::Advisor),
            ("build", Stage::Build),
            ("review", Stage::Review),
        ] {
            if self.provider(name) != Ok("claude") {
                continue;
            }
            if let Some(t) = self.tuning.get_mut(name) {
                if t.model == "claude-opus-5-5" && t.args("claude").is_ok() {
                    if preserve == Some(stage) {
                        deferred = true;
                    } else {
                        t.model = "claude-opus-5-6".into();
                    }
                }
            }
        }
        deferred
    }
    fn provider(&self, key: &str) -> Result<&str, String> {
        Ok(match key {
            "lead" => &self.lead,
            "advisor" => &self.advisor,
            "build" => &self.build,
            "review" => &self.review,
            _ => return Err(BAD.into()),
        })
    }
    // O catálogo muda. Um identificador histórico pode ser exibido, mas nunca
    // entra na linha de comando sem passar por Tuning::args.
    pub fn validate_stored(&self) -> Result<(), String> {
        fn identifier(s: &str, limit: usize) -> bool {
            s.len() <= limit
                && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
        }
        if self.build.is_empty() || (self.lead.is_empty() && !self.advisor.is_empty()) {
            return Err(BAD.into());
        }
        for r in ["lead", "advisor", "build", "review"] {
            if !matches!(self.provider(r)?, "" | "codex" | "claude" | "agy") {
                return Err(BAD.into());
            }
        }
        for (role, tuning) in &self.tuning {
            if self.provider(role)?.is_empty()
                || (!tuning.model.is_empty() && !identifier(&tuning.model, 96))
                || (!tuning.effort.is_empty()
                    && (tuning.model.is_empty() || !identifier(&tuning.effort, 32)))
            {
                return Err(BAD.into());
            }
        }
        Ok(())
    }
    pub fn validate(&self) -> Result<(), String> {
        self.validate_stored()?;
        for (role, tuning) in &self.tuning {
            tuning.args(self.provider(role)?)?;
        }
        Ok(())
    }
    pub fn requested(&self, role: &str, agent: &str, edit: bool) -> Result<Tuning, String> {
        if agent.is_empty()
            || self.provider(role)? != agent
            || (edit && !matches!(role, "build" | "lead"))
        {
            return Err(BAD.into());
        }
        let selection = self.tuning.get(role).cloned().unwrap_or_default();
        selection.args(agent)?;
        Ok(selection)
    }
    fn first(&self) -> Stage {
        if self.lead.is_empty() {
            Stage::Build
        } else {
            Stage::Lead
        }
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Team {
    pub stage: Stage,
    pub rounds: u16,
    #[serde(flatten)]
    pub plan: Plan,
}
impl Team {
    pub fn configure(&mut self, plan: Plan) -> Result<(), String> {
        plan.validate()?;
        use Stage::*;
        // Changing a future role never counts as an approval or resets a retry.
        self.stage = match self.stage {
            Lead if plan.lead.is_empty() => Build,
            Advisor if plan.advisor.is_empty() => Build,
            Build if self.plan.lead.is_empty() && !plan.lead.is_empty() && self.rounds == 0 => Lead,
            Review if plan.review.is_empty() => Decision,
            s => s,
        };
        self.plan = plan;
        Ok(())
    }
    pub fn change(&mut self, operation: &str, agent: &str) -> Result<(), String> {
        use Stage::*;
        let bad = "Ação indisponível nesta etapa.";
        match operation {
            "lead" | "advisor" | "review" | "build" => {
                let mut plan = self.plan.clone();
                match operation {
                    "lead" => plan.lead = agent.into(),
                    "advisor" => plan.advisor = agent.into(),
                    "build" => plan.build = agent.into(),
                    _ => plan.review = agent.into(),
                }
                plan.tuning.remove(operation);
                self.configure(plan)?;
            }
            "advance" => {
                self.stage = match self.stage {
                    Lead if !self.plan.advisor.is_empty() => Advisor,
                    Lead | Advisor => Build,
                    Build if !self.plan.review.is_empty() => Review,
                    Build | Review => Decision,
                    _ => return Err(bad.into()),
                }
            }
            "approve" if self.stage == Decision => self.stage = Done,
            "adjust" if self.stage == Decision => {
                self.rounds = self.rounds.saturating_add(1);
                self.stage = Build
            }
            "restart" => {
                self.stage = self.plan.first();
                self.rounds = 0;
            }
            _ => return Err(bad.into()),
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn legacy_map_keeps_original_assignment_and_gets_no_extra_flags() {
        let t:Team=serde_json::from_value(json!({"lead":"claude","advisor":"codex","build":"agy","review":"claude","stage":"advisor","rounds":2})).unwrap();
        assert_eq!(t.stage, Stage::Advisor);
        assert_eq!(
            t.plan
                .requested("build", "agy", true)
                .unwrap()
                .args("agy")
                .unwrap(),
            ""
        );
        assert!(t.plan.requested("review", "claude", true).is_err());
        assert!(t.plan.requested("advisor", "codex", true).is_err());
        assert!(t.plan.requested("build", "codex", false).is_err());
        assert!(t.plan.requested("not_role", "agy", false).is_err());
    }
    #[test]
    fn quick_route_still_needs_approval_and_supports_retry() {
        let mut t = Team::default();
        let p = Plan {
            lead: String::new(),
            review: String::new(),
            ..Default::default()
        };
        t.configure(p.clone()).unwrap();
        assert_eq!(t.stage, Stage::Build);
        assert!(t.change("approve", "").is_err());
        t.change("advance", "").unwrap();
        assert_eq!(t.stage, Stage::Decision);
        t.change("adjust", "").unwrap();
        t.configure(Plan::default()).unwrap();
        assert_eq!((t.stage, t.rounds), (Stage::Build, 1));
        t.configure(p).unwrap();
        t.change("advance", "").unwrap();
        t.change("approve", "").unwrap();
        assert_eq!(t.stage, Stage::Done);
        t.change("restart", "").unwrap();
        assert_eq!((t.stage, t.rounds), (Stage::Build, 0));
    }
    #[test]
    fn invalid_draft_never_replaces_valid_team() {
        let mut t = Team::default();
        let good = t.plan.clone();
        let mut p = good.clone();
        p.tuning.insert("advisor".into(), Tuning::default());
        assert!(t.configure(p).is_err());
        let mut p = good.clone();
        p.build.clear();
        assert!(t.configure(p).is_err());
        let mut p = good.clone();
        p.tuning.insert(
            "build".into(),
            Tuning {
                model: "gpt-6.2-sol".into(),
                effort: "auto".into(),
            },
        );
        assert!(t.configure(p).is_err());
        assert_eq!(t.plan, good)
    }
}
