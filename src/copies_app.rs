//! Liga as cópias separadas à janela, às sessões e à trava de edição. O trabalho com o Git corre
//! fora da tela, um pedido por vez. A lista só muda aqui.
//!
//! Para quem delega: `App::can_host` responde se uma executora pode editar numa cópia, e
//! `App::host` cria uma já confirmada pela pessoa. Depois, `start` com `"apart": número`.
use crate::{
    changes, copies, copies_bring, copies_leave, err, overlap, push, runs, store, Action, App, Project, Value,
};
use copies::{Copy, Preview, Registry};
use serde_json::json;
use std::{collections::HashMap, path::PathBuf};
use wry::WebView;

const BUSY: &str = "O Órbita ainda está trabalhando numa cópia separada. Aguarde um instante.";

pub struct Copies {
    pub list: Registry,
    file: PathBuf,
    base: PathBuf,
    /// Pasta do projeto cuja cópia está sendo criada, trazida ou retirada.
    busy: Option<PathBuf>,
    /// Quantos arquivos faltam trazer, pela última leitura.
    pending: HashMap<u64, usize>,
    /// Última prévia de cada projeto. Criar só vale para uma destas.
    seen: HashMap<u64, Preview>,
    /// Aviso da abertura, mostrado uma vez.
    notes: Vec<String>,
}
/// Um pedido que terminou fora da tela.
pub struct Done {
    kind: &'static str,
    project: u64,
    copy: u64,
    request: u64,
    result: Result<Value, String>,
    change: Change,
}
enum Change {
    None,
    Seen(Box<Preview>),
    Made,
    Brought(Vec<(String, copies::Print)>),
    Left,
    Counted(Vec<(u64, usize)>),
}
impl Copies {
    /// Reencontra as cópias e desfaz uma troca que tenha parado no meio.
    pub fn open(dir: &std::path::Path) -> Self {
        let file = dir.join("copias-v1.dat");
        let list = Registry::open(&file);
        let mut notes = vec![];
        let mut roots: Vec<_> = list.items.iter().map(|c| c.project.clone()).collect();
        roots.sort_unstable();
        roots.dedup();
        for root in roots {
            let name = root.file_name().unwrap_or_default().to_string_lossy().into_owned();
            // Pasta trocada por atalho ou fora do ar: nada é desfeito às cegas.
            if store::validate(&root).is_err() {
                continue;
            }
            match copies_bring::recover(&root) {
                Ok(true) => notes.push(format!("{name}: uma troca parou no meio, e o projeto voltou ao que era.")),
                Err(e) => notes.push(format!("{name}: {e}")),
                Ok(false) => {}
            }
        }
        if let Err(e) = list.readable() {
            notes.push(e);
        }
        Self { list, file, base: copies::base(), busy: None, pending: HashMap::new(), seen: HashMap::new(), notes }
    }
    /// Ninguém abre sessão num projeto enquanto a cópia dele é criada, trazida ou retirada.
    pub fn quiet(&self, p: &Project) -> Result<(), String> {
        match &self.busy {
            Some(root) if overlap(root, &p.path) => Err(BUSY.into()),
            _ => Ok(()),
        }
    }
    pub fn has(&self, p: &Project) -> bool {
        self.list.of(&p.path).next().is_some()
    }
    /// A cópia em que esta sessão deve abrir: a pedida ou aquela em que a conversa aconteceu.
    pub fn place(&self, p: &Project, cmd: &Value, link: Option<u64>) -> Result<Option<&Copy>, String> {
        let asked = match cmd.get("apart") {
            Some(v) => Some(v.as_u64().ok_or("Cópia separada inválida.")?).filter(|id| *id > 0),
            None => None,
        };
        if cmd.get("link").is_some() && asked.is_some() && asked != link {
            return Err("Esta conversa é de outra pasta. Abra uma nova sessão na cópia e use Passar.".into());
        }
        let Some(id) = link.or(asked) else {
            return Ok(None);
        };
        if cmd.get("resume").is_some() {
            return Err("Esta conversa é da pasta do projeto. Abra uma nova sessão na cópia.".into());
        }
        let copy = self.list.of(&p.path).find(|c| c.id == id);
        let copy = copy.ok_or("A cópia separada desta conversa não existe mais. Abra uma nova sessão e use Passar.")?;
        if copy.state() != "ok" {
            return Err("A pasta desta cópia separada sumiu ou mudou. Confira em Cópias.".into());
        }
        Ok(Some(copy))
    }
    /// Pasta em que uma conversa do projeto está guardada pela CLI.
    pub fn folder<'a>(&'a self, p: &'a Project, copy: Option<u64>) -> Option<&'a std::path::Path> {
        match copy {
            None => Some(&p.path),
            Some(id) => self.list.of(&p.path).find(|c| c.id == id).map(|c| c.folder.as_path()),
        }
    }
}
impl App {
    /// Esta executora pode editar numa cópia separada deste projeto? Diz como ela seria.
    /// Só lê, mas chama o Git: num projeto grande pode levar alguns segundos.
    #[allow(dead_code)] // Usada pela frente que delega.
    pub fn can_host(&self, project: u64, agent: &str) -> Result<Preview, String> {
        let p = self.store.get(project)?;
        self.policy.check(&self.store, project, agent)?;
        self.copies.quiet(p)?;
        copies::look(&self.copies.list, &p.path, &self.copies.base)
    }
    /// Cria a cópia que a pessoa já confirmou vendo `seen`. Devolve o número para o `start`.
    #[allow(dead_code)] // Usada pela frente que delega.
    pub fn host(&mut self, project: u64, agent: &str, seen: &Preview) -> Result<u64, String> {
        if self.can_host(project, agent)?.token != seen.token {
            return Err("O projeto mudou depois da confirmação. Confira a cópia de novo.".into());
        }
        let copy = self.note_copy(project, seen)?;
        let made = copies::make(&copy, &self.copies.base);
        self.finish_copy(&copy, made.is_ok())?;
        made.map(|_| copy.id)
    }
    fn note_copy(&mut self, project: u64, seen: &Preview) -> Result<Copy, String> {
        let root = &self.store.get(project)?.path;
        let (list, copy) = self.copies.list.plan(root, seen, runs::now())?;
        self.keep_copies(list)?;
        Ok(copy)
    }
    fn finish_copy(&mut self, copy: &Copy, made: bool) -> Result<(), String> {
        self.keep_copies(if made {
            self.copies.list.with(copy.id, |c| c.ready = true)
        } else if copy.holder().exists() {
            // Sobrou algo no disco. Fica na lista como inacabada, para a pessoa ver.
            self.copies.list.clone()
        } else {
            self.copies.list.without(copy.id)
        })
    }
    fn keep_copies(&mut self, list: Registry) -> Result<(), String> {
        list.save(&self.copies.file)?;
        self.copies.list = list;
        Ok(())
    }
    pub fn copies_view(&self) -> Value {
        let list = &self.copies.list.items;
        let items: Vec<_> = list.iter().filter_map(|c| {
            let p = self.store.projects.iter().find(|p| store::key(&p.path) == store::key(&c.project))?;
            Some(json!({"id":c.id,"project":p.id,"folder":c.folder,"branch":c.branch,"short":c.base.get(..8),"at":c.at,"state":c.state(),"pending":self.copies.pending.get(&c.id)}))
        }).collect();
        json!({"items":items,"busy":self.copies.busy.is_some(),"limit":copies::LIMIT})
    }
    pub fn show_copies(&self, view: &WebView) {
        push(view, json!({"type":"copies","copies":self.copies_view()}));
    }
    /// Uma sessão, de qualquer modo, com a pasta aberta?
    fn occupied(&self, folder: &std::path::Path) -> bool {
        self.sessions.values().any(|s| overlap(&s.folder, folder))
    }
    fn copy_of(&self, project: u64, id: u64) -> Result<Copy, String> {
        let copy = self.copies.list.get(id)?;
        let mine = store::key(&copy.project) == store::key(&self.store.get(project)?.path);
        mine.then(|| copy.clone()).ok_or("Essa cópia é de outro projeto.".into())
    }
    fn aside(&self, kind: &'static str, project: u64, copy: u64, request: u64, run: impl FnOnce() -> (Result<Value, String>, Change) + Send + 'static) {
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let (result, change) = run();
            let _ = proxy.send_event(Action::Copies(Done { kind, project, copy, request, result, change }));
        });
    }
    /// Conta fora da tela o que falta trazer de cada cópia.
    pub fn count_copies(&self) {
        let list: Vec<_> = self.copies.list.items.iter().filter(|c| c.state() == "ok").cloned().collect();
        if list.is_empty() || self.copies.busy.is_some() {
            return;
        }
        self.aside("count", 0, 0, 0, move || {
            let count = |c: &Copy| Some((c.id, copies_leave::check(c).ok()?.pending.len()));
            (Ok(Value::Null), Change::Counted(list.iter().filter_map(count).collect()))
        });
    }
    /// A tela acabou de abrir: mostra o que aconteceu na abertura e conta o que ficou pendente.
    pub fn greet_copies(&mut self, view: &WebView) {
        for note in std::mem::take(&mut self.copies.notes) {
            push(view, json!({"type":"copy_note","text":note}));
        }
        self.count_copies();
    }
    /// Pedidos da tela que começam com `copy_`.
    pub fn copies_command(&mut self, op: &str, id: u64, cmd: &Value, view: &WebView) -> Result<(), String> {
        let request = cmd["request"].as_u64().unwrap_or(0);
        let number = cmd["copy"].as_u64().unwrap_or(0);
        let token = cmd["token"].as_str().unwrap_or("").to_owned();
        let p = self.store.get(id)?;
        if op == "copy_count" {
            self.count_copies();
            return Ok(());
        }
        if self.copies.busy.is_some() {
            return Err(BUSY.into());
        }
        match op {
            "copy_check" => {
                let (list, root, base) = (self.copies.list.clone(), p.path.clone(), self.copies.base.clone());
                self.aside("check", id, 0, request, move || {
                    match copies::look(&list, &root, &base) {
                        Ok(seen) => (serde_json::to_value(&seen).map_err(err), Change::Seen(Box::new(seen))),
                        Err(e) => (Err(e), Change::None),
                    }
                });
                return Ok(());
            }
            "copy_create" => {
                let root = p.path.clone();
                if cmd["confirmed"] != true {
                    return Err("Confira a cópia antes de criar.".into());
                }
                // `make` recusa se o projeto ganhou outra versão desde esta prévia.
                let seen = self.copies.seen.remove(&id).filter(|s| s.token == token);
                let seen = seen.ok_or("Confira a cópia de novo antes de criar.")?;
                let copy = self.note_copy(id, &seen)?;
                self.copies.busy = Some(root);
                let base = self.copies.base.clone();
                self.aside("make", id, copy.id, request, move || (copies::make(&copy, &base).map(|_| Value::Null), Change::Made));
            }
            "copy_plan" => {
                let copy = self.copy_of(id, number)?;
                self.aside("plan", id, number, request, move || (copies_bring::plan(&copy).map(|p| p.view()), Change::None));
                return Ok(());
            }
            "copy_bring" => {
                let copy = self.copy_of(id, number)?;
                if cmd["confirmed"] != true {
                    return Err("Confira o que será trazido antes.".into());
                }
                if self.sessions.values().any(|s| s.edit && overlap(&s.folder, &copy.project)) {
                    return Err("Há uma sessão editando a pasta do projeto. Encerre-a antes de trazer. Nada foi trazido.".into());
                }
                self.copies.busy = Some(copy.project.clone());
                self.aside("bring", id, number, request, move || match copies_bring::bring(&copy, &token) {
                    Ok(names) => (Ok(json!(names.len())), Change::Brought(names)),
                    Err(e) => (Err(e), Change::None),
                });
            }
            "copy_look" => {
                let copy = self.copy_of(id, number)?;
                self.aside("look", id, number, request, move || (copies_leave::check(&copy).map(|f| f.view()), Change::None));
                return Ok(());
            }
            "copy_leave" => {
                let copy = self.copy_of(id, number)?;
                if self.occupied(&copy.folder) {
                    return Err("Há uma sessão aberta nesta cópia. Encerre-a antes de retirar.".into());
                }
                let accepted = cmd["confirmed"] == true;
                self.copies.busy = Some(copy.project.clone());
                self.aside("leave", id, number, request, move || match copies_leave::leave(&copy, &token, accepted) {
                    Ok(()) => (Ok(Value::Null), Change::Left),
                    Err(e) => (Err(e), Change::None),
                });
            }
            "copy_forget" => {
                // Só tira da lista. Pasta, ramo e registro do Git ficam como estão.
                let copy = self.copy_of(id, number)?;
                if copy.state() == "ok" || self.occupied(&copy.folder) && copy.folder.exists() {
                    return Err("Esta cópia ainda está no lugar. Use Retirar.".into());
                }
                self.keep_copies(self.copies.list.without(number))?;
            }
            "copy_open" => {
                let copy = self.copy_of(id, number)?;
                store::validate(&copy.folder)?;
                return crate::explorer(&copy.folder);
            }
            _ => return Err("Comando inválido.".into()),
        }
        self.show_copies(view);
        Ok(())
    }
    pub fn copies_done(&mut self, done: Done, view: &WebView) {
        let Done { kind, project, copy, request, mut result, change } = done;
        let mut work = !matches!(kind, "count" | "check" | "plan" | "look");
        let kept = match change {
            Change::None => Ok(()),
            Change::Seen(seen) => {
                self.copies.seen.insert(project, *seen);
                Ok(())
            }
            Change::Made => match self.copies.list.get(copy).cloned() {
                Ok(c) => self.finish_copy(&c, result.is_ok()),
                Err(e) => Err(e),
            },
            Change::Brought(names) => self.keep_copies(self.copies.list.with(copy, |c| c.brought.extend(names))),
            Change::Left => self.keep_copies(self.copies.list.without(copy)),
            Change::Counted(counts) => {
                self.copies.pending = counts.into_iter().collect();
                work = false;
                Ok(())
            }
        };
        // O trabalho no disco já valeu. O que não gravou vira aviso.
        if let (Err(e), true) = (kept, result.is_ok()) {
            if kind == "make" {
                result = Err(e);
            } else {
                push(view, json!({"type":"copy_note","text":e}));
            }
        }
        if work {
            self.copies.busy = None;
            self.count_copies();
        }
        self.show_copies(view);
        if kind != "count" {
            let (seen, error) = match result {
                Ok(v) => (v, None),
                Err(e) => (Value::Null, Some(e)),
            };
            push(view, json!({"type":"copy_done","kind":kind,"id":project,"copy":copy,"request":request,"seen":seen,"error":error}));
        }
    }
    /// Mudanças de uma cópia desde a versão de partida, para a mesma tela de Mudanças.
    pub fn copy_changes(&self, project: u64, id: u64, request: u64) -> Result<(), String> {
        let copy = self.copy_of(project, id)?;
        self.aside("changes", project, id, request, move || {
            let seen = copy.check().and_then(|_| changes::read_since(&copy.folder, Some(&copy.base)));
            (seen.map(|c| c.view()), Change::None)
        });
        Ok(())
    }
}
