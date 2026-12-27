//! Trocas entre IAs, medidas só com números: quando, de qual para qual, quanto levou
//! e se avançou. Nenhum texto, pasta ou nome de projeto entra aqui.
//!
//! O critério do piloto está no roadmap: dez trocas, oito diretas e mediana 30% mais
//! rápida que a troca feita à mão nas CLIs. Sem as duas pontas não há comparação.
use crate::{
    err,
    policy::name,
    store::{crypt, patient, publish},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io::ErrorKind, path::Path};

const KEEP: usize = 200;
const PILOT: usize = 10;
const DAY: u64 = 86_400;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Direct,
    Explained,
    Failed,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Exchange {
    pub id: u64,
    pub at: u64,
    pub from: String,
    pub to: String,
    pub seconds: u64,
    /// Feita à mão nas CLIs, para comparação.
    pub native: bool,
    pub outcome: Option<Outcome>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Log {
    next: u64,
    items: Vec<Exchange>,
    /// O arquivo existe e não abriu. Nada é gravado por cima dele sem pedido.
    #[serde(skip)]
    broken: bool,
}
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Side {
    pub total: usize,
    pub judged: usize,
    pub direct: usize,
    pub median: Option<f64>,
}
#[derive(Debug, PartialEq, Serialize)]
pub struct Direction {
    from: String,
    to: String,
    required: usize,
    matched: usize,
}
#[derive(Debug, PartialEq, Serialize)]
pub struct Sample {
    orbita: Side,
    native: Side,
    directions: Vec<Direction>,
}
#[derive(Debug, PartialEq, Serialize)]
pub struct Summary {
    pub sample: Sample,
    pub orbita: Side,
    pub native: Side,
    /// `missing`, `no_baseline`, `passed` ou `failed`.
    pub pilot: &'static str,
    pub missing: usize,
    pub broken: bool,
}
impl Log {
    pub fn open(file: &Path) -> Self {
        let mut bytes = match patient(|| fs::read(file)) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Self::default(),
            other => other.unwrap_or_default(),
        };
        crypt(&mut bytes, false)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or(Self {
                broken: true,
                ..Self::default()
            })
    }
    pub fn save(&self, file: &Path) -> Result<(), String> {
        self.readable()?;
        let bytes = crypt(&mut serde_json::to_vec(self).map_err(err)?, true)?;
        publish(file, &bytes)
    }
    fn readable(&self) -> Result<(), String> {
        if self.broken {
            return Err(
                "Não foi possível ler o registro de trocas. Esta troca ficou sem medição.".into(),
            );
        }
        Ok(())
    }
    pub fn add(&self, request: &Value, to: &str, native: bool, at: u64) -> Result<Self, String> {
        self.readable()?;
        let bad = || "Troca inválida. Nada foi medido.".to_string();
        let known = |agent: &str| name(agent).map(|_| agent.to_owned());
        let from = request["from"].as_str().and_then(known).ok_or_else(bad)?;
        let to = known(to).filter(|to| *to != from).ok_or_else(bad)?;
        let seconds = request["seconds"].as_u64().filter(|s| *s <= DAY);
        let mut log = self.clone();
        log.next += 1;
        log.items.push(Exchange {
            id: log.next,
            at,
            from,
            to,
            seconds: seconds.ok_or_else(bad)?,
            native,
            outcome: None,
        });
        let extra = log.items.len().saturating_sub(KEEP);
        log.items.drain(..extra);
        Ok(log)
    }
    pub fn judge(&self, id: u64, outcome: &str) -> Result<Self, String> {
        let outcome = serde_json::from_value(outcome.into()).map_err(|_| "Avaliação inválida.")?;
        let mut log = self.clone();
        let item = log.items.iter_mut().find(|x| x.id == id);
        item.ok_or("Essa troca não está mais no registro.")?.outcome = Some(outcome);
        Ok(log)
    }
    pub fn remove(&self, id: u64) -> Result<Self, String> {
        let mut log = self.clone();
        log.items.retain(|x| x.id != id);
        if log.items.len() == self.items.len() {
            return Err("Essa troca não está mais no registro.".into());
        }
        Ok(log)
    }
    /// Apaga os números, inclusive de um arquivo ilegível. Os números de ordem seguem.
    pub fn cleared(&self) -> Self {
        Self {
            next: self.next,
            ..Self::default()
        }
    }
    pub fn last(&self) -> u64 {
        self.next
    }
    pub fn view(&self) -> Value {
        let recent: Vec<_> = self.items.iter().rev().take(20).collect();
        json!({"items":recent,"summary":self.summary()})
    }
    pub fn summary(&self) -> Summary {
        let of = |native| {
            self.items
                .iter()
                .filter(move |x| x.native == native)
                .collect::<Vec<_>>()
        };
        let (orbita, native) = (of(false), of(true));
        // A ordem do registro é a de inserção, mesmo quando duas trocas têm a mesma data.
        let judged: Vec<_> = orbita
            .iter()
            .rev()
            .copied()
            .filter(|x| x.outcome.is_some())
            .take(PILOT)
            .collect();
        let mut directions: Vec<Direction> = Vec::new();
        for x in &judged {
            if let Some(d) = directions
                .iter_mut()
                .find(|d| d.from == x.from && d.to == x.to)
            {
                d.required += 1;
            } else {
                directions.push(Direction {
                    from: x.from.clone(),
                    to: x.to.clone(),
                    required: 1,
                    matched: 0,
                });
            }
        }
        // Cada referência positiva e avaliada preenche no máximo uma vaga, da mesma direção.
        let mut matched = Vec::new();
        for x in native
            .iter()
            .rev()
            .copied()
            .filter(|x| x.outcome.is_some() && x.seconds > 0)
        {
            if let Some(d) = directions
                .iter_mut()
                .find(|d| d.from == x.from && d.to == x.to && d.matched < d.required)
            {
                d.matched += 1;
                matched.push(x);
            }
        }
        let sample = Sample {
            orbita: side(&judged),
            native: side(&matched),
            directions,
        };
        let missing = PILOT - sample.orbita.judged;
        let pilot = match (missing, sample.orbita.median, sample.native.median) {
            (1.., ..) => "missing",
            (_, Some(ours), Some(theirs)) if sample.native.judged == PILOT && theirs > 0.0 => {
                // Segundos e meios segundos são exatos nesta faixa.
                if sample.orbita.direct >= 8 && ours * 10.0 <= theirs * 7.0 {
                    "passed"
                } else {
                    "failed"
                }
            }
            _ => "no_baseline",
        };
        Summary {
            sample,
            orbita: side(&orbita),
            native: side(&native),
            pilot,
            missing,
            broken: self.broken,
        }
    }
}
fn side(items: &[&Exchange]) -> Side {
    let mut seconds: Vec<_> = items.iter().map(|x| x.seconds).collect();
    seconds.sort_unstable();
    let half = seconds.len() / 2;
    let median = match seconds.len() {
        0 => None,
        n if n % 2 == 1 => Some(seconds[half] as f64),
        _ => Some((seconds[half - 1] as f64 + seconds[half] as f64) / 2.0),
    };
    Side {
        total: items.len(),
        judged: items.iter().filter(|x| x.outcome.is_some()).count(),
        direct: items
            .iter()
            .filter(|x| x.outcome == Some(Outcome::Direct))
            .count(),
        median,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Scratch;

    fn log(items: &[(u64, bool, &str)]) -> Log {
        items
            .iter()
            .fold(Log::default(), |log, (seconds, native, outcome)| {
                let log = log
                    .add(
                        &json!({"from":"codex","seconds":seconds}),
                        "claude",
                        *native,
                        100,
                    )
                    .unwrap();
                match *outcome {
                    "" => log,
                    outcome => log.judge(log.last(), outcome).unwrap(),
                }
            })
    }
    #[test]
    fn records_numbers_only_and_survives_reopening() {
        let tmp = Scratch::new();
        let file = tmp.0.join("trocas-v1.dat");
        let request = json!({"from":"codex","seconds":42,"text":"segredo","project":"Loja"});
        let one = Log::open(&file)
            .add(&request, "agy", false, 1_700_000_000)
            .unwrap();
        one.save(&file).unwrap();
        let back = Log::open(&file);
        assert_eq!(back, one);
        assert_eq!(back.items.len(), 1);
        let plain = serde_json::to_string(&back).unwrap();
        assert!(
            !plain.contains("segredo") && !plain.contains("Loja"),
            "{plain}"
        );
        assert!(!fs::read(&file).unwrap().windows(5).any(|w| w == b"codex"));
        assert_eq!((back.items[0].seconds, back.items[0].outcome), (42, None));
    }
    #[test]
    fn invalid_requests_change_nothing() {
        let log = log(&[(30, false, "")]);
        for request in [
            json!({}),
            json!({"from":"outra","seconds":3}),
            json!({"from":"claude","seconds":3}),
            json!({"from":"codex","seconds":-3}),
            json!({"from":"codex","seconds":DAY + 1}),
            json!({"from":"codex"}),
        ] {
            assert!(log.add(&request, "claude", false, 1).is_err(), "{request}");
        }
        assert!(log
            .add(&json!({"from":"codex","seconds":3}), "outra", false, 1)
            .is_err());
        assert!(log.judge(99, "direct").is_err());
        assert!(log.judge(log.last(), "otimo").is_err());
        assert!(log.remove(99).is_err());
        assert!(log.remove(log.last()).unwrap().items.is_empty());
    }
    #[test]
    fn unjudged_exchange_never_counts_as_direct() {
        let s = log(&[
            (10, false, ""),
            (20, false, "direct"),
            (60, false, "explained"),
        ])
        .summary();
        assert_eq!(
            s.orbita,
            Side {
                total: 3,
                judged: 2,
                direct: 1,
                median: Some(20.0)
            }
        );
        assert_eq!(s.native, Side::default());
        assert_eq!((s.pilot, s.missing), ("missing", 8));
        assert_eq!(
            log(&[(10, false, "failed"), (21, false, "")])
                .summary()
                .orbita
                .median,
            Some(15.5)
        );
    }
    #[test]
    fn pilot_needs_ten_judged_eight_direct_and_a_native_baseline() {
        let mut items = vec![(70, false, "direct"); 8];
        items.extend([(70, false, "explained"), (70, false, "failed")]);
        assert_eq!(log(&items).summary().pilot, "no_baseline");
        items.push((100, true, "direct"));
        assert_eq!(log(&items).summary().pilot, "no_baseline");
        items.extend([(100, true, "direct"); 9]);
        assert_eq!(log(&items).summary().pilot, "passed");
        items[0].2 = "explained";
        assert_eq!(log(&items).summary().pilot, "failed");
        items[0].2 = "direct";
        items[10..].fill((99, true, "direct"));
        assert_eq!(
            log(&items).summary().pilot,
            "failed",
            "71% do tempo não é 30% mais rápido"
        );
    }
    #[test]
    fn only_the_last_ten_judged_decide_so_a_fixed_flow_can_pass() {
        let mut items = vec![(500, false, "failed"); 6];
        items.extend([(100, true, "direct"); 10]);
        items.extend(vec![(50, false, "direct"); 10]);
        items.push((900, false, ""));
        assert_eq!(log(&items).summary().pilot, "passed");
    }
    #[test]
    fn pilot_matches_direction_once_using_recent_positive_judged_references() {
        let mut items = vec![(50, false, "direct"); 10];
        items.extend([(1, true, "direct"); 10]);
        items.extend([(100, true, "failed"); 10]);
        items.extend([(1, true, ""); 10]);
        items.extend([(0, true, "direct"); 10]);
        let mut log = log(&items);
        assert_eq!(log.summary().sample.native.median, Some(100.0));
        log.items[0].from = "claude".into();
        log.items[0].to = "codex".into();
        let s = log.summary();
        assert_eq!(s.pilot, "no_baseline");
        assert_eq!(s.sample.native.total, 9);
        assert_eq!(s.sample.directions[1].matched, 0);
        log.items[10].from = "claude".into();
        log.items[10].to = "codex".into();
        assert_eq!(log.summary().pilot, "passed");
    }
    #[test]
    fn zero_native_time_is_never_a_baseline_even_for_instant_preparation() {
        let mut items = vec![(0, false, "direct"); 10];
        items.extend([(0, true, "direct"); 10]);
        let s = log(&items).summary();
        assert_eq!(s.pilot, "no_baseline");
        assert_eq!(s.sample.native.total, 0);
    }
    #[test]
    fn half_second_can_change_the_result() {
        let mut items = vec![(70, false, "direct"); 5];
        items.extend([(71, false, "direct"); 5]);
        items.extend([(100, true, "direct"); 10]);
        let s = log(&items).summary();
        assert_eq!(s.sample.orbita.median, Some(70.5));
        assert_eq!(s.pilot, "failed");
    }
    #[test]
    fn old_records_leave_and_ids_are_never_reused() {
        let many = log(&vec![(1, false, ""); KEEP + 5]);
        assert_eq!(many.items.len(), KEEP);
        assert_eq!(many.last(), KEEP as u64 + 5);
        let fewer = many.remove(many.last()).unwrap();
        let again = fewer
            .add(&json!({"from":"codex","seconds":1}), "agy", false, 1)
            .unwrap();
        assert_eq!(again.last(), KEEP as u64 + 6);
    }
    #[test]
    fn unreadable_file_is_reported_and_never_overwritten() {
        let tmp = Scratch::new();
        let file = tmp.0.join("trocas-v1.dat");
        fs::write(&file, b"estragado").unwrap();
        let log = Log::open(&file);
        assert!(log.summary().broken);
        assert!(log
            .add(&json!({"from":"codex","seconds":1}), "agy", false, 1)
            .is_err());
        assert!(log.save(&file).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"estragado");
        log.cleared().save(&file).unwrap();
        assert!(!Log::open(&file).summary().broken);
    }
}
