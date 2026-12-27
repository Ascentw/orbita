//! Liga o backup à tela: um trabalho por vez, fora da linha da janela, com progresso e cancelar.
//! Guarda só onde está o cofre e o resultado da última cópia. O código de recuperação passa daqui
//! para a tela uma vez e nunca é gravado.
use super::*;
use crate::vault::{Fresh, Refusal};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

const BUSY: &str = "Já há um trabalho de backup em andamento.";

/// O que o trabalho manda de volta para a linha da janela.
#[derive(Debug)]
pub enum News {
    Step(Step),
    Done(&'static str, Result<Value, String>),
}
/// Fica em `backup-v1.dat`, protegido como os outros arquivos do Órbita.
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    folder: Option<PathBuf>,
    last: Option<Report>,
    /// Última conferência: `made` do ponto, quando foi e quantos arquivos falharam.
    checked: Option<Value>,
}
struct Running {
    step: Step,
    cancel: Arc<AtomicBool>,
}
pub struct Desk {
    file: PathBuf,
    places: Places,
    kept: Kept,
    /// Cofre esperando a pessoa confirmar que guardou o código.
    fresh: Option<(PathBuf, Fresh)>,
    job: Option<Running>,
}
type Work = Box<dyn FnOnce(Tell) -> Result<Value, String> + Send>;

impl Desk {
    pub fn new(file: PathBuf, places: Places) -> Self {
        let kept = fs::read(&file)
            .ok()
            .and_then(|mut raw| store::crypt(&mut raw, false).ok())
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        Self {
            file,
            places,
            kept,
            fresh: None,
            job: None,
        }
    }
    /// O que a tela mostra. Olha só a pasta do backup, nunca as conversas.
    fn view(&self) -> Value {
        let folder = self.kept.folder.as_deref();
        json!({
            "type": "backup",
            "folder": folder,
            "ready": folder.is_some_and(vault::exists),
            "points": folder.map(points).unwrap_or_default(),
            "last": self.kept.last,
            "checked": self.kept.checked,
            "same_disk": folder.and_then(|f| same_disk(&self.places.profile, f)),
            "job": self.job.as_ref().map(|j| json!({
                "stage": j.step.stage, "done": j.step.done, "total": j.step.total,
            })),
        })
    }
    fn keep(&self) -> Result<(), String> {
        let mut raw = serde_json::to_vec(&self.kept).map_err(|e| e.to_string())?;
        store::publish(&self.file, &store::crypt(&mut raw, true)?)
    }
    /// Cofre em uso, se o disco dele estiver ligado.
    fn root(&self) -> Result<PathBuf, String> {
        let folder = self
            .kept
            .folder
            .clone()
            .ok_or("Escolha antes a pasta do backup.")?;
        if !vault::exists(&folder) {
            return Err(format!(
                "Não encontrei o backup em {}. Ligue o disco ou escolha outra pasta.",
                folder.display()
            ));
        }
        // Confere de novo: a pasta pode ter virado um atalho desde a última vez.
        destination(&self.places, &folder)
    }
    fn follow(&mut self, root: PathBuf) -> Result<(), String> {
        if self.kept.folder.as_ref() != Some(&root) {
            self.kept = Kept {
                folder: Some(root),
                ..Default::default()
            };
            self.keep()?;
        }
        Ok(())
    }
    pub fn command(
        &mut self,
        op: &str,
        cmd: &Value,
        send: impl Fn(News) + Send + 'static,
    ) -> Result<Value, String> {
        let text = |key: &str| cmd[key].as_str().unwrap_or("").trim().to_owned();
        let path = || PathBuf::from(text("path").trim_matches('"'));
        if self.job.is_some() && !matches!(op, "info" | "cancel" | "forget") {
            return Err(BUSY.into());
        }
        match op {
            "info" => {}
            "cancel" => {
                if let Some(job) = &self.job {
                    job.cancel.store(true, Ordering::Relaxed);
                }
            }
            "forget" => self.fresh = None,
            "use" => {
                let root = destination(&self.places, &path())?;
                if !vault::exists(&root) {
                    return Err("Não há um backup do Órbita nesta pasta.".into());
                }
                self.follow(root)?;
            }
            "start" => {
                let root = if text("path").is_empty() {
                    self.root()?
                } else {
                    destination(&self.places, &path())?
                };
                if !vault::exists(&root) {
                    let fresh = Fresh::new()?;
                    let mut view = self.view();
                    view["code"] = json!(fresh.code());
                    view["code_folder"] = json!(root);
                    view["same_disk"] = json!(same_disk(&self.places.profile, &root));
                    self.fresh = Some((root, fresh));
                    return Ok(view);
                }
                let vault = vault::open(&root, None).map_err(|e| match e {
                    Refusal::Other(e) => e,
                    Refusal::NeedsCode => "Este backup foi criado em outro Windows. Dá para restaurar dele com o código. Para novas cópias, escolha outra pasta.".into(),
                })?;
                self.follow(root.clone())?;
                self.copy(root, vault, send);
            }
            "confirm" => {
                if cmd["saved"] != true {
                    return Err("Confirme que guardou o código antes de continuar.".into());
                }
                let (root, fresh) = self
                    .fresh
                    .take()
                    .ok_or("O código não vale mais. Comece de novo.")?;
                let vault = fresh.save(&root)?;
                self.follow(root.clone())?;
                self.copy(root, vault, send);
            }
            "check" | "restore" => {
                let root = self.root()?;
                let to = path();
                if op == "restore" {
                    scope::target(&self.places, &root, &to)?;
                }
                let code = text("code");
                let vault = match vault::open(&root, (!code.is_empty()).then_some(&code)) {
                    Ok(vault) => vault,
                    Err(Refusal::Other(e)) => return Err(e),
                    Err(Refusal::NeedsCode) => {
                        let mut view = self.view();
                        view["needs_code"] = json!(op);
                        return Ok(view);
                    }
                };
                let point = text("point");
                if op == "check" {
                    self.spawn(
                        "check",
                        send,
                        Box::new(move |tell| Ok(json!(check(&root, &vault, &point, tell)?))),
                    );
                } else {
                    let places = self.places.clone();
                    self.spawn(
                        "restore",
                        send,
                        Box::new(move |tell| {
                            let done = restore(&places, &root, &vault, &point, &to, tell)?;
                            let mut done = json!(done);
                            done["path"] = json!(to);
                            Ok(done)
                        }),
                    );
                }
            }
            _ => return Err("Pedido de backup inválido.".into()),
        }
        Ok(self.view())
    }
    fn copy(&mut self, root: PathBuf, vault: Vault, send: impl Fn(News) + Send + 'static) {
        let places = self.places.clone();
        self.spawn(
            "copy",
            send,
            Box::new(move |tell| Ok(json!(run(&places, &root, &vault, tell)?))),
        );
    }
    fn spawn(&mut self, kind: &'static str, send: impl Fn(News) + Send + 'static, work: Work) {
        let cancel = Arc::new(AtomicBool::new(false));
        self.job = Some(Running {
            step: Step {
                stage: "list",
                done: 0,
                total: 0,
            },
            cancel: cancel.clone(),
        });
        std::thread::spawn(move || {
            let mut told = std::time::Instant::now();
            let mut tell = |step: Step| {
                // A tela não precisa de mais que isso, e cada aviso custa um redesenho.
                if told.elapsed() >= Duration::from_millis(150) {
                    told = std::time::Instant::now();
                    send(News::Step(step));
                }
                !cancel.load(Ordering::Relaxed)
            };
            // Um erro inesperado não pode deixar a tela presa em andamento.
            let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&mut tell)));
            let done =
                done.unwrap_or_else(|_| Err("O backup parou por um erro inesperado.".into()));
            send(News::Done(kind, done));
        });
    }
    /// Atualiza o que se sabe e devolve o que a tela deve mostrar.
    pub fn receive(&mut self, news: News) -> Value {
        match news {
            News::Step(step) => {
                if let Some(job) = &mut self.job {
                    job.step = step;
                }
                self.view()
            }
            News::Done(kind, result) => {
                self.job = None;
                let mut warning = None;
                if let Ok(v) = &result {
                    if kind == "copy" {
                        self.kept.last = serde_json::from_value(v.clone()).ok();
                    }
                    if kind == "check" {
                        let failed = v["failed"].as_array().map_or(0, Vec::len);
                        self.kept.checked =
                            Some(json!({"made":v["made"],"at":runs::now(),"failed":failed}));
                    }
                    if kind != "restore" {
                        warning = self.keep().err();
                    }
                }
                let mut view = self.view();
                view["done"] = match result {
                    Ok(v) => json!({"kind":kind,"result":v,"warning":warning}),
                    Err(e) => json!({"kind":kind,"error":e}),
                };
                view
            }
        }
    }
}
#[cfg(test)]
mod tests;
