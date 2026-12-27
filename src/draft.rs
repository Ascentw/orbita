use serde_json::Value;

const MAX_UTF16: usize = 1800;

// Keep in sync with oneLine in pass.js. Raw terminal input has a separate path.
pub(crate) fn forbidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{2028}' | '\u{2029}' | '\u{061C}' | '\u{FEFF}'
            | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

pub fn verify_draft(cmd: &Value, project: u64, agent: &str, edit: bool) -> Result<(), String> {
    let obj = cmd.as_object().ok_or("Comando de rascunho inválido.")?;
    if obj.get("project").and_then(Value::as_u64) != Some(project) {
        return Err("O projeto do rascunho não corresponde ao da sessão.".into());
    }
    if obj.get("agent").and_then(Value::as_str) != Some(agent) {
        return Err("O agente do rascunho não corresponde ao da sessão.".into());
    }
    if obj.get("edit").and_then(Value::as_bool) != Some(edit) {
        return Err("O modo de edição do rascunho não corresponde ao da sessão.".into());
    }
    if obj.get("ready").and_then(Value::as_bool) != Some(true) {
        return Err("Confira o terminal de destino antes de inserir o rascunho.".into());
    }
    let text = obj
        .get("text")
        .and_then(Value::as_str)
        .ok_or("O texto do rascunho está ausente ou em formato inválido.")?;
    if text.trim().is_empty() {
        return Err("O rascunho está vazio. Escreva algum texto antes de inserir.".into());
    }
    if text.encode_utf16().nth(MAX_UTF16).is_some() {
        return Err(format!(
            "O rascunho excede o limite de {MAX_UTF16} caracteres."
        ));
    }
    if text.chars().any(forbidden) {
        return Err(
            "O rascunho contém caracteres não permitidos (quebras de linha ou controles).".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::verify_draft;
    use serde_json::{json, Value};
    fn cmd(t: Value) -> Value {
        json!({"id": 42, "project": 7, "agent": "codex", "edit": false, "ready": true, "text": t})
    }
    fn v(c: &Value) -> Result<(), String> {
        verify_draft(c, 7, "codex", false)
    }
    #[test]
    fn aceita_acentos_emoji_e_limite() {
        for t in [
            "Olá, ação, café, über ✓ 🚀😀".to_string(),
            "😀".repeat(900),
            "a".repeat(1800),
        ] {
            assert!(v(&cmd(json!(t))).is_ok());
        }
    }
    #[test]
    fn exige_confirmacao_explicita_do_terminal() {
        let mut c = cmd(json!("ok"));
        c.as_object_mut().unwrap().remove("ready");
        assert!(v(&c).is_err());
        for value in [json!(false), json!("true"), json!(1), Value::Null] {
            c["ready"] = value;
            assert!(v(&c).is_err());
        }
    }
    #[test]
    fn rejeita_tipos_divergencias_e_vazio() {
        let pairs = [
            ("project", json!("7")),
            ("project", json!(7.0)),
            ("project", json!(-7)),
            ("project", json!(8)),
            ("agent", json!(1)),
            ("agent", json!("claude")),
            ("edit", json!("false")),
            ("edit", json!(true)),
            ("text", json!(5)),
            ("text", json!(null)),
            ("text", json!("")),
            ("text", json!(" \u{3000} ")),
        ];
        for (k, bad) in pairs {
            let mut c = cmd(json!("ok"));
            c[k] = bad;
            assert!(v(&c).is_err(), "{k}");
        }
        let mut c = cmd(json!("ok"));
        c.as_object_mut().unwrap().remove("edit");
        assert!(v(&c).is_err() && v(&json!([])).is_err() && v(&json!("ok")).is_err());
    }
    #[test]
    fn rejeita_tamanho_e_controles_sem_vazar() {
        let s = "SEGREDO-42";
        let mut bad = vec!["a".repeat(1801), "😀".repeat(901)];
        for c in [
            '\0', '\t', '\n', '\r', '\u{1b}', '\u{7f}', '\u{85}', '\u{9b}', '\u{061c}', '\u{200b}',
            '\u{200f}', '\u{2028}', '\u{2029}', '\u{202a}', '\u{202e}', '\u{2066}', '\u{2069}',
            '\u{feff}',
        ] {
            bad.push(format!("{s}{c}{s}"));
        }
        for t in bad {
            let e = v(&cmd(json!(t))).unwrap_err();
            assert!(!e.contains(s) && !e.contains("agente"), "erro vazou dados");
        }
        let mut c = cmd(json!("ok"));
        c["agent"] = json!(s);
        assert!(!v(&c).unwrap_err().contains(s));
    }
}
