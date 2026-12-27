//! Quais IAs podem abrir cada projeto. A decisão vale aqui, mesmo que a tela falhe.
//!
//! As regras ficam em arquivo próprio, por pasta. Uma versão antiga do app não
//! conhece esse arquivo e por isso não consegue apagar uma escolha.
use crate::{
    err,
    store::{crypt, key, patient, publish, Project, Store},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

const AGENTS: [(&str, &str); 3] = [
    ("codex", "Codex"),
    ("claude", "Claude Code"),
    ("agy", "Antigravity"),
];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Policy {
    rules: BTreeMap<String, BTreeSet<String>>,
}
/// Resultado para um projeto. A tela mostra; `check` decide.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Access {
    pub choice: Option<BTreeSet<String>>,
    pub allowed: Vec<&'static str>,
    pub pending: Vec<u64>,
    pub blocked_by: BTreeMap<&'static str, u64>,
}
impl Policy {
    /// Um arquivo ilegível nunca libera uma IA nem impede o app de abrir.
    pub fn open(file: &Path) -> (Self, Option<String>) {
        let read = match patient(|| fs::read(file)) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Default::default(),
            other => other.map_err(err),
        };
        let policy = read
            .and_then(|mut bytes| crypt(&mut bytes, false))
            .and_then(|bytes| serde_json::from_slice(&bytes).map_err(err));
        match policy {
            Ok(policy) => (policy, None),
            Err(_) => (
                Self::default(),
                Some("Não foi possível ler as IAs permitidas por projeto. Nenhuma IA abre até você escolher de novo.".into()),
            ),
        }
    }
    pub fn save(&self, file: &Path) -> Result<(), String> {
        let bytes = crypt(&mut serde_json::to_vec(self).map_err(err)?, true)?;
        publish(file, &bytes)
    }
    /// Aceita `{"id do projeto": ["codex", ...]}`. Um erro descarta o pedido inteiro.
    pub fn updated(&self, store: &Store, choices: &Value) -> Result<Self, String> {
        let bad = || "Escolha de IAs inválida.".to_string();
        let choices = choices
            .as_object()
            .filter(|c| !c.is_empty())
            .ok_or_else(bad)?;
        let mut next = self.clone();
        for (id, agents) in choices {
            let project = store.get(id.parse().map_err(|_| bad())?)?;
            let agents = agents
                .as_array()
                .ok_or_else(bad)?
                .iter()
                .map(|v| v.as_str().filter(|a| name(a).is_some()).map(Into::into))
                .collect::<Option<_>>()
                .ok_or_else(bad)?;
            next.rules.insert(rule(project), agents);
        }
        Ok(next)
    }
    /// Única decisão usada antes de abrir uma sessão ou inserir um rascunho.
    pub fn check(&self, store: &Store, project: u64, agent: &str) -> Result<(), String> {
        store.get(project)?;
        let name = name(agent).ok_or("Agente inválido.")?;
        let access = self.access(store, &places(store), project);
        if let Some(&id) = access.pending.first() {
            return Err(if id == project {
                "Escolha quais IAs podem abrir este projeto.".into()
            } else {
                format!(
                    "Escolha primeiro as IAs de {}, que fica dentro desta pasta.",
                    store.get(id)?.name
                )
            });
        }
        match access.blocked_by.get(agent) {
            None => Ok(()),
            Some(&id) if id == project => Err(format!("{name} não está liberado neste projeto.")),
            Some(&id) => Err(format!(
                "{name} não pode abrir esta pasta. {} fica dentro dela e não permite essa IA.",
                store.get(id)?.name
            )),
        }
    }
    /// Recusa uma mudança que bloquearia uma sessão já aberta.
    pub fn check_live<'a>(
        &self,
        next: &Self,
        store: &Store,
        live: impl Iterator<Item = (u64, &'a str)>,
    ) -> Result<(), String> {
        self.check_transition(next, store, store, live)
    }
    pub fn check_transition<'a>(
        &self,
        next: &Self,
        store: &Store,
        next_store: &Store,
        live: impl Iterator<Item = (u64, &'a str)>,
    ) -> Result<(), String> {
        for (project, agent) in live {
            if self.check(store, project, agent).is_ok()
                && next.check(next_store, project, agent).is_err()
            {
                return Err(format!(
                    "Encerre antes a sessão de {} em {}.",
                    name(agent).unwrap_or(agent),
                    store.get(project)?.name
                ));
            }
        }
        Ok(())
    }
    pub fn view(&self, store: &Store) -> BTreeMap<u64, Access> {
        let places = places(store);
        places
            .iter()
            .map(|p| (p.id, self.access(store, &places, p.id)))
            .collect()
    }
    /// Abrir uma pasta expõe as filhas cadastradas. A mãe não restringe a filha,
    /// que tem escolha própria.
    fn access(&self, store: &Store, places: &[Place], project: u64) -> Access {
        let mut access = Access::default();
        let Some(root) = places.iter().find(|p| p.id == project) else {
            return access;
        };
        // O próprio projeto vem primeiro para a mensagem apontar a causa direta.
        let children = places.iter().filter(|p| p.id != project && p.inside(root));
        for place in std::iter::once(root).chain(children) {
            let choice = store
                .get(place.id)
                .ok()
                .and_then(|p| self.rules.get(&rule(p)));
            if place.id == project {
                access.choice = choice.cloned();
            }
            match choice {
                None => access.pending.push(place.id),
                Some(agents) => {
                    for (id, _) in AGENTS {
                        if !agents.contains(id) {
                            access.blocked_by.entry(id).or_insert(place.id);
                        }
                    }
                }
            }
        }
        if access.pending.is_empty() {
            access.allowed = AGENTS
                .into_iter()
                .map(|(id, _)| id)
                .filter(|id| !access.blocked_by.contains_key(id))
                .collect();
        }
        access
    }
}
pub(crate) fn name(agent: &str) -> Option<&'static str> {
    AGENTS.into_iter().find(|(id, _)| *id == agent).map(|v| v.1)
}
/// A regra segue a pasta. O número do projeto pode ser reaproveitado.
fn rule(project: &Project) -> String {
    key(&project.path).to_string_lossy().into_owned()
}
struct Place {
    id: u64,
    written: PathBuf,
    real: Option<PathBuf>,
}
impl Place {
    fn inside(&self, parent: &Self) -> bool {
        self.written.starts_with(&parent.written)
            || matches!((&self.real, &parent.real), (Some(a), Some(b)) if a.starts_with(b))
    }
}
fn places(store: &Store) -> Vec<Place> {
    store
        .projects
        .iter()
        .map(|p| Place {
            id: p.id,
            written: key(&p.path),
            real: fs::canonicalize(&p.path).ok().map(|p| key(&p)),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Scratch;
    use serde_json::json;

    const IDS: [&str; 3] = ["codex", "claude", "agy"];
    /// Projetos fictícios. Cada nome é um caminho relativo à pasta do teste.
    fn setup(names: &[&str]) -> (Scratch, Store) {
        let tmp = Scratch::new();
        let mut store = Store::default();
        for name in names {
            store.add(tmp.dir(name)).unwrap();
        }
        (tmp, store)
    }
    fn chosen(store: &Store, choices: Value) -> Policy {
        Policy::default().updated(store, &choices).unwrap()
    }
    fn allowed(p: &Policy, s: &Store, id: u64) -> Vec<&'static str> {
        IDS.into_iter()
            .filter(|a| p.check(s, id, a).is_ok())
            .collect()
    }

    #[test]
    fn projeto_antigo_sem_escolha_nao_abre_em_nenhuma_ia() {
        let (_tmp, s) = setup(&["Antigo"]);
        for agent in IDS {
            let e = Policy::default().check(&s, 1, agent).unwrap_err();
            assert!(e.contains("Escolha quais IAs"), "{e}");
        }
    }
    #[test]
    fn cada_ia_e_liberada_separadamente() {
        let (_tmp, s) = setup(&["Demo"]);
        for mask in 0..8 {
            let list: Vec<_> = (0..3)
                .filter(|i| mask >> i & 1 == 1)
                .map(|i| IDS[i])
                .collect();
            assert_eq!(allowed(&chosen(&s, json!({"1": list})), &s, 1), list);
        }
    }
    #[test]
    fn nenhuma_ia_tambem_e_uma_escolha() {
        let (_tmp, s) = setup(&["Demo"]);
        let p = chosen(&s, json!({"1": []}));
        assert!(p
            .check(&s, 1, "claude")
            .unwrap_err()
            .contains("não está liberado"));
        assert!(p.view(&s)[&1].pending.is_empty());
    }
    #[test]
    fn escolha_de_um_projeto_nao_vale_para_o_vizinho() {
        let (_tmp, s) = setup(&["Um", "Um Dois"]);
        let p = chosen(&s, json!({"1": IDS}));
        assert_eq!(allowed(&p, &s, 1), IDS);
        assert!(allowed(&p, &s, 2).is_empty());
    }
    #[test]
    fn trocar_a_escolha_libera_uma_e_bloqueia_outra() {
        let (_tmp, s) = setup(&["Demo"]);
        let p = chosen(&s, json!({"1": ["claude"]}));
        assert_eq!(allowed(&p, &s, 1), ["claude"]);
        let p = p.updated(&s, &json!({"1": ["codex"]})).unwrap();
        assert_eq!(allowed(&p, &s, 1), ["codex"]);
    }
    #[test]
    fn pasta_mae_nao_contorna_o_bloqueio_da_filha() {
        let (_tmp, s) = setup(&["Raiz", r"Raiz\grupo\Reservado"]);
        let p = chosen(&s, json!({"1": IDS, "2": ["claude"]}));
        assert_eq!(allowed(&p, &s, 1), ["claude"]);
        let e = p.check(&s, 1, "codex").unwrap_err();
        assert!(e.contains("Reservado"), "{e}");
        assert_eq!(p.view(&s)[&1].blocked_by["codex"], 2);
    }
    #[test]
    fn filha_sem_escolha_segura_a_pasta_mae() {
        let (_tmp, s) = setup(&["Raiz", r"Raiz\Nova"]);
        let p = chosen(&s, json!({"1": IDS}));
        assert!(allowed(&p, &s, 1).is_empty());
        assert!(p.check(&s, 1, "agy").unwrap_err().contains("Nova"));
        assert_eq!(p.view(&s)[&1].pending, [2]);
        assert_eq!(Policy::default().view(&s)[&1].pending, [1, 2]);
    }
    #[test]
    fn escolha_da_filha_vale_mesmo_com_a_mae_mais_restrita() {
        let (_tmp, s) = setup(&["Raiz", r"Raiz\Aberto"]);
        let p = chosen(&s, json!({"1": ["claude"], "2": IDS}));
        assert_eq!(allowed(&p, &s, 2), IDS);
        let sem_mae = chosen(&s, json!({"2": ["agy"]}));
        assert_eq!(allowed(&sem_mae, &s, 2), ["agy"]);
    }
    #[test]
    fn filha_alcancada_por_atalho_de_pasta_continua_protegida() {
        let tmp = Scratch::new();
        let real = tmp.dir(r"Real\Reservado");
        let link = tmp.0.join("Atalho");
        let ok = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(tmp.0.join("Real"))
            .output()
            .unwrap();
        assert!(ok.status.success());
        let mut s = Store::default();
        s.projects.push(Project::new(1, link.clone(), 0));
        s.projects.push(Project::new(2, real, 0));
        let p = chosen(&s, json!({"1": IDS, "2": ["claude"]}));
        assert_eq!(allowed(&p, &s, 1), ["claude"]);
        fs::remove_dir(link).unwrap();
    }
    #[test]
    fn maiusculas_no_caminho_nao_escondem_a_filha() {
        let (tmp, mut s) = setup(&["Raiz"]);
        let child = tmp.0.join("RAIZ").join("Reservado");
        s.projects.push(Project::new(2, child, 0));
        let p = chosen(&s, json!({"1": IDS, "2": []}));
        assert!(allowed(&p, &s, 1).is_empty());
    }
    #[test]
    fn pasta_ausente_nao_trava_projetos_sem_relacao() {
        let (tmp, mut s) = setup(&["Demo"]);
        s.projects.push(Project::new(2, tmp.0.join("Removida"), 0));
        assert_eq!(allowed(&chosen(&s, json!({"1": IDS})), &s, 1), IDS);
    }
    #[test]
    fn pedido_malformado_e_recusado_por_inteiro() {
        let (_tmp, s) = setup(&["Demo", "Outro"]);
        let p = chosen(&s, json!({"1": ["claude"]}));
        for bad in [
            json!(null),
            json!({}),
            json!(["claude"]),
            json!({"1": "codex"}),
            json!({"1": ["codex", 7]}),
            json!({"1": ["Codex"]}),
            json!({"1": ["outra"]}),
            json!({"9": ["codex"]}),
            json!({"x": ["codex"]}),
            json!({"1": ["codex"], "9": ["codex"]}),
        ] {
            assert!(p.updated(&s, &bad).is_err(), "{bad}");
        }
        assert!(p.check(&s, 1, "outra").is_err());
        assert!(p.check(&s, 9, "claude").is_err());
    }
    #[test]
    fn escolhas_voltam_do_disco_cifradas_e_o_cadastro_nao_as_apaga() {
        let (tmp, s) = setup(&["Nome-Reservado"]);
        let file = tmp.0.join("politica-v1.dat");
        assert_eq!(Policy::open(&file), (Policy::default(), None));
        let p = chosen(&s, json!({"1": ["agy"]}));
        p.save(&file).unwrap();
        let bytes = fs::read(&file).unwrap();
        assert!(!bytes
            .windows(14)
            .any(|b| b.eq_ignore_ascii_case(b"Nome-Reservado")));
        // Uma versão sem a trava só conhece o cadastro.
        s.save(&tmp.0.join("projetos-v8.dat")).unwrap();
        assert_eq!(fs::read(&file).unwrap(), bytes);
        assert_eq!(Policy::open(&file), (p, None));
    }
    #[test]
    fn arquivo_danificado_avisa_e_volta_a_perguntar() {
        let (tmp, s) = setup(&["Demo"]);
        let file = tmp.0.join("politica-v1.dat");
        fs::write(&file, b"danificado").unwrap();
        let (p, warning) = Policy::open(&file);
        assert!(warning.is_some());
        assert!(allowed(&p, &s, 1).is_empty());
        assert_eq!(fs::read(&file).unwrap(), b"danificado");
    }
    #[test]
    fn ia_de_uma_versao_futura_nao_invalida_o_arquivo() {
        let (tmp, s) = setup(&["Demo"]);
        let file = tmp.0.join("politica-v1.dat");
        let mut data = serde_json::to_value(chosen(&s, json!({"1": ["claude"]}))).unwrap();
        for list in data["rules"].as_object_mut().unwrap().values_mut() {
            list.as_array_mut().unwrap().push(json!("nova-ia"));
        }
        data["campo_novo"] = json!(1);
        let bytes = crypt(&mut serde_json::to_vec(&data).unwrap(), true).unwrap();
        fs::write(&file, bytes).unwrap();
        let (p, warning) = Policy::open(&file);
        assert_eq!(warning, None);
        assert_eq!(allowed(&p, &s, 1), ["claude"]);
    }
    #[test]
    fn numero_reaproveitado_nao_herda_a_escolha_do_projeto_removido() {
        let (tmp, mut s) = setup(&["Primeiro", "Segundo"]);
        let p = chosen(&s, json!({"2": IDS}));
        s.projects.retain(|p| p.id != 2);
        s.add(tmp.dir("Terceiro")).unwrap();
        assert_eq!(s.last, 2);
        assert!(allowed(&p, &s, 2).is_empty());
    }
    #[test]
    fn ia_com_sessao_aberta_nao_pode_ser_bloqueada() {
        let (_tmp, s) = setup(&["Raiz", r"Raiz\Filha", "Outro"]);
        let p = chosen(&s, json!({"1": IDS, "2": IDS, "3": IDS}));
        let live = || [(1, "codex")].into_iter();
        for bad in [json!({"1": ["claude"]}), json!({"2": ["claude"]})] {
            let next = p.updated(&s, &bad).unwrap();
            let e = p.check_live(&next, &s, live()).unwrap_err();
            assert!(e.contains("Raiz") && e.contains("Codex"), "{e}");
        }
        for ok in [json!({"1": ["codex"]}), json!({"3": []})] {
            let next = p.updated(&s, &ok).unwrap();
            p.check_live(&next, &s, live()).unwrap();
        }
    }
    #[test]
    fn cadastrar_filha_exige_fechar_apenas_a_sessao_afetada() {
        let (tmp, old) = setup(&["Raiz", "Outro"]);
        let mut new = old.clone();
        new.add(tmp.dir(r"Raiz\Nova")).unwrap();
        let p = chosen(&old, json!({"1": IDS, "2": IDS}));
        for policy in [
            p.clone(),
            p.updated(&new, &json!({"3": ["claude"]})).unwrap(),
        ] {
            let check =
                |id| policy.check_transition(&policy, &old, &new, [(id, "codex")].into_iter());
            let error = check(1).unwrap_err();
            assert!(error.contains("Codex") && error.contains("Raiz"));
            check(2).unwrap();
        }
        let allowed = p.updated(&new, &json!({"3": ["codex"]})).unwrap();
        allowed
            .check_transition(&allowed, &old, &new, [(1, "codex")].into_iter())
            .unwrap();
    }
    #[test]
    fn resumo_da_tela_combina_com_a_decisao() {
        let (_tmp, s) = setup(&["Raiz", r"Raiz\Filha", "Novo"]);
        let p = chosen(
            &s,
            json!({"1": ["claude", "codex"], "2": ["claude", "agy"]}),
        );
        let view = p.view(&s);
        for id in 1..=3 {
            assert_eq!(view[&id].allowed, allowed(&p, &s, id));
        }
        assert_eq!(
            serde_json::to_value(&view).unwrap(),
            json!({
                "1": {"choice": ["claude", "codex"], "allowed": ["claude"], "pending": [], "blocked_by": {"agy": 1, "codex": 2}},
                "2": {"choice": ["agy", "claude"], "allowed": ["claude", "agy"], "pending": [], "blocked_by": {"codex": 2}},
                "3": {"choice": null, "allowed": [], "pending": [3], "blocked_by": {}}
            })
        );
    }
}
