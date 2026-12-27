#![cfg_attr(not(test), windows_subsystem = "windows")]
mod backup;
mod bridge;
#[cfg(test)]
mod cases;
mod changes;
mod claude;
mod colab;
mod colab_tools;
mod colab_watch;
mod copies;
mod copies_app;
mod copies_bring;
mod copies_leave;
mod counts;
mod draft;
mod edition;
mod excerpt;
mod exchanges;
mod groups;
mod library;
mod memory;
mod models;
mod notice;
mod opening;
mod orders;
mod orders_app;
mod orders_read;
mod policy;
mod privacy;
mod pty;
mod runs;
mod screen;
mod store;
mod tasks;
mod team;
mod usage;
mod vault;
mod version;
use groups::Scan;
use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    env,
    ffi::OsStr,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
};
use store::*;
use tao::{
    dpi::{LogicalSize, PhysicalPosition},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::windows::WindowExtWindows,
    window::{Theme, WindowBuilder},
};
use wry::{http::Response, WebView, WebViewBuilder, WebViewBuilderExtWindows};

fn home() -> PathBuf {
    PathBuf::from(env::var_os("USERPROFILE").unwrap())
}
fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain([0]).collect()
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn msg(s: &str) -> MessageDialog {
    MessageDialog::new()
        .set_title(edition::CURRENT.title)
        .set_description(s)
}
fn report(path: &Path) -> Result<Value, String> {
    let ext = path
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(ext.as_str(), "html" | "htm" | "md" | "markdown" | "txt") {
        return Err("Escolha um painel HTML ou um relatório Markdown ou TXT.".into());
    }
    let text=privacy::read_limited(path,5*1024*1024).ok().flatten()
        .ok_or("Escolha um arquivo local em UTF-8 de até 5 MB, sem links ou sincronização sob demanda.")?;
    Ok(json!({"name":path.file_name().unwrap_or_default().to_string_lossy(),"ext":ext,"text":text}))
}
const CODEX_PRIVACY_ARGS: &str = "-c analytics.enabled=false -c otel.metrics_exporter=none -c otel.exporter=none -c otel.trace_exporter=none";
fn privacy_url(agent: &str) -> Option<&'static str> {
    match agent {
        "codex" => Some("https://chatgpt.com/#settings/DataControls"),
        "claude" => Some("https://claude.ai/settings/data-privacy-controls"),
        "agy" => Some("https://antigravity.google/docs/settings/?tab=cli"),
        _ => None,
    }
}
/// Endereço que uma CLI escreveu no terminal. Quem escreve pode ser um texto que ela só leu, então
/// passa apenas site comum, já normalizado pela tela e sem nada que o Windows leia como comando.
fn web_link(url: &str) -> Result<&str, String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"));
    let site = rest.and_then(|rest| rest.split(['/', '?', '#']).next());
    let plain = |c: char| c.is_ascii_graphic() && !matches!(c, '"' | '<' | '>' | '\\' | '`');
    match site {
        Some(site)
            if !site.is_empty()
                && !site.contains('@')
                && url.len() <= 2048
                && url.chars().all(plain) =>
        {
            Ok(url)
        }
        _ => Err("Este endereço não pode ser aberto pelo Órbita.".into()),
    }
}
/// Só recebe endereço fixo do app ou aprovado por `web_link` depois do clique da pessoa.
fn open_browser(url: &str) -> Result<(), String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let result = unsafe {
        ShellExecuteW(
            null_mut(),
            wide("open").as_ptr(),
            wide(url).as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err("Não foi possível abrir o navegador padrão.".into());
    }
    Ok(())
}
/// O Claude só avisa sozinho em terminais que conhece. Vale para esta sessão; os arquivos de
/// configuração da pessoa não mudam. O Codex já avisa quando o terminal perde o foco.
/// Numa rodada, o Claude em revisão responde em texto. Sem isto ele pede para sair do plano,
/// a rodada para nesse pedido, e aceitar daria edição a quem só pode ler.
const CLAUDE_STAYS: &str = " --disallowedTools ExitPlanMode";
const CLAUDE_BELL: &str = r#" --settings "{\"preferredNotifChannel\":\"terminal_bell\"}""#;
enum Action {
    Counted(u64, u64, u64, Option<(counts::Counts, counts::Evidence)>),
    Tested(u64, runs::Tested, String),
    Version(u64, u64, runs::Tested, Option<version::Comparison>),
    Changed(u64, u64, Result<Value, String>),
    Quota(&'static str, Result<Value, String>),
    Backup(backup::desk::News),
    MeterBytes(u64, Vec<u8>),
    MeterDone(u64),
    Preview(u64, Result<claude::Preview, String>),
    Refresh(u64, Result<claude::Changes, String>),
    Copies(copies_app::Done),
    Cmd(String),
    /// Clique no aviso do Windows.
    Notice(u32),
    Bytes(u64, Vec<u8>),
    /// O registro da original mudou enquanto a cópia estava aberta.
    Touched(u64),
    /// Passou o prazo para a cópia mostrar um número novo.
    Unproven(u64),
    Done(u64, u32),
    /// Acabou o prazo para as CLIs saírem com calma ao fechar a janela.
    Leave,
    /// Rodada com mandante: o que cada conversa mostrou desde a última olhada.
    Orders(u64, Vec<(u64, String, orders::Heard)>),
    Colab(colab::Event),
}
struct Session {
    probe: Option<counts::Probe>,
    fresh: bool,
    agent: &'static str,
    tuning: models::Tuning,
    original: Option<String>,
    project: u64,
    /// Onde a CLI trabalha: a pasta do projeto ou a de uma cópia separada.
    folder: PathBuf,
    edit: bool,
    /// A etapa pediu contagem. A identidade sozinha não liga a medição.
    measured: bool,
    /// Linha desta sessão na tarefa do projeto.
    link: Option<u64>,
    origin: tasks::Origin,
    /// A CLI ainda não disse qual conversa abriu.
    unknown: bool,
    retry_at: u64,
    pty: pty::Pty,
    edit_guard: Option<edition::EditGuard>,
    guard: Option<opening::Guard>,
    /// Placa do Colab que esta sessão usa.
    colab: Option<String>,
}
impl Session {
    fn conversation(&self) -> Option<String> {
        let probe = self.probe.as_ref();
        self.original
            .clone()
            .or_else(|| probe.and_then(|p| p.identity.get()))
    }
}
struct App {
    readings: HashMap<u64, Reading>,
    ticket: u64,
    file: PathBuf,
    store: Store,
    policy: policy::Policy,
    policy_file: PathBuf,
    exchanges: exchanges::Log,
    exchanges_file: PathBuf,
    tasks: tasks::Board,
    tasks_file: PathBuf,
    copies: copies_app::Copies,
    orders: orders_app::Desk,
    /// Frase que a tela pediu para o aviso do Windows.
    ring: Option<(u32, Option<String>)>,
    scan: Option<Scan>,
    preview: Option<claude::Preview>,
    generation: u64,
    checking: std::collections::HashSet<&'static str>,
    meter: Option<usage::Meter>,
    reports: HashMap<u64, (u64, PathBuf)>,
    agents: Vec<Agent>,
    backup: backup::desk::Desk,
    sessions: HashMap<u64, Session>,
    next: u64,
    colab: colab::Colab,
    proxy: EventLoopProxy<Action>,
}
struct Reading {
    sid: u64,
    bound: Option<counts::Bound>,
    ticket: u64,
    result: Option<(counts::Counts, counts::Evidence)>,
}
fn push(view: &WebView, data: Value) {
    let _ = view.evaluate_script(&format!("window.receive({data})"));
}
/// Uma pasta, um editor. Cada cópia separada é outra pasta.
fn can_edit(folder: &Path, mut editing: impl Iterator<Item = impl AsRef<Path>>) -> bool {
    !editing.any(|other| overlap(other.as_ref(), folder))
}
fn explorer(folder: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new(
        PathBuf::from(env::var_os("SystemRoot").unwrap()).join("explorer.exe"),
    )
    .arg(folder)
    .creation_flags(0x08000000)
    .spawn()
    .map(|_| ())
    .map_err(err)
}
/// `codex fork` sem número mostra o mesmo menu e copia a conversa escolhida, segundo a ajuda da
/// 0.177.4: "Fork a previous interactive session (picker by default...)".
fn codex_picker(
    args: &str,
    agent: &str,
    edit: bool,
    assigned: bool,
    copy: bool,
) -> Result<String, String> {
    if agent != "codex" || edit || assigned {
        return Err("Abra o histórico do Codex em revisão, fora de uma etapa.".into());
    }
    let verb = if copy { "fork" } else { "resume" };
    Ok(format!("{verb} {args}"))
}
impl App {
    fn state(&self, view: &WebView) {
        let memory = self.store.get(self.store.last).ok();
        let memory = memory.map(|p| memory::scope(&p.path));
        push(
            view,
            json!({"type":"state","beta":edition::BETA,"store":self.store,"agents":self.agents,"models":models::CATALOG,"policy":self.policy.view(&self.store),"memory":memory,"exchanges":self.exchanges.view(),"tasks":self.tasks.view(&self.store),"copies":self.copies_view(),"orders":self.orders_view()}),
        )
    }
    fn show_tasks(&self, view: &WebView, warning: Option<String>) {
        let links: HashMap<_, _> = self
            .sessions
            .iter()
            .filter_map(|(sid, s)| Some((sid, s.link?)))
            .collect();
        push(
            view,
            json!({"type":"tasks","tasks":self.tasks.view(&self.store),"links":links,"warning":warning}),
        )
    }
    fn keep_tasks(&mut self, changed: tasks::Board) -> Result<(), String> {
        changed.save(&self.tasks_file)?;
        self.tasks = changed;
        Ok(())
    }
    /// Inclui sessões abertas na tarefa do projeto. Tudo ou nada.
    fn join(
        &mut self,
        id: u64,
        mut board: tasks::Board,
        sids: &[u64],
        assume: bool,
    ) -> Result<(), String> {
        let p = self.store.get(id)?;
        let mut joined = Vec::new();
        for sid in sids {
            let s = self.sessions.get(sid).filter(|s| s.project == id);
            let s = s.ok_or("Essa sessão já foi encerrada.")?;
            if s.colab.is_some() {
                // Retomada pela tarefa, ela abriria com o modelo da conta, sem a placa.
                return Err("A sessão do Colab fica fora das tarefas.".into());
            }
            let link = if let Some(link) = s.link.filter(|&link| board.holds(p, link)) {
                link
            } else {
                let native = s.conversation();
                if s.agent == "codex"
                    && native.as_deref().is_some_and(|id| {
                        !counts::profile(s.agent).is_some_and(|profile| {
                            counts::resumable(s.agent, &profile, &s.folder, id)
                        })
                    })
                {
                    return Err("O registro do Codex ainda não confirma a conversa nesta pasta. Tente incluir de novo mais tarde.".into());
                }
                let (next, link) = board.add(
                    p,
                    s.agent,
                    native.as_deref(),
                    s.edit,
                    runs::now(),
                    s.origin.clone(),
                )?;
                board = next;
                // Sessão nova, aberta fora da tarefa e já com número.
                if let (None, true, Some(probe), Some(native)) =
                    (&s.original, s.origin.direct, &s.probe, &native)
                {
                    let dir = counts::profile(s.agent);
                    if dir.is_some_and(|dir| {
                        counts::fresh(s.agent, &dir, &s.folder, native, probe.opened)
                    }) {
                        board = board.born_here(native)?;
                    }
                }
                joined.push((*sid, link));
                link
            };
            if assume {
                board = board.assign(p, link)?;
            }
        }
        self.keep_tasks(board)?;
        for (sid, link) in joined {
            if let Some(s) = self.sessions.get_mut(&sid) {
                s.link = Some(link);
                s.unknown = s.probe.is_some() && self.tasks.owes(link, s.conversation().as_deref());
            }
        }
        Ok(())
    }
    /// A CLI só diz qual conversa abriu depois de um tempo. Até lá não há como retomá-la.
    /// O Antigravity avisa por fora do terminal, então texto novo não basta como sinal.
    fn learn_all(&mut self, view: &WebView) {
        let waiting = self.sessions.iter().filter(|(_, s)| s.unknown);
        for sid in waiting.map(|(sid, _)| *sid).collect::<Vec<_>>() {
            self.learn(sid, view);
        }
    }
    fn learn(&mut self, sid: u64, view: &WebView) {
        let Some(s) = self.sessions.get_mut(&sid).filter(|s| s.unknown) else {
            return;
        };
        let (Some(link), Some(native)) = (s.link, s.conversation()) else {
            return;
        };
        if s.retry_at > runs::now() {
            return;
        }
        let id = s.project;
        // Retirada da tarefa enquanto a CLI ainda abria.
        let Ok(p) = self.store.get(id) else {
            s.unknown = false;
            return;
        };
        if !self.tasks.holds(p, link) {
            s.unknown = false;
            return;
        }
        let twin = self.tasks.known(p, s.agent, &native);
        // Um número no terminal não basta para substituir um vínculo existente.
        // O registro pode demorar a aparecer. Tente novamente em outra atividade.
        if s.agent == "codex"
            && !counts::profile(s.agent)
                .is_some_and(|profile| counts::resumable(s.agent, &profile, &s.folder, &native))
        {
            s.retry_at = runs::now() + 3000;
            return;
        }
        // Trocar para uma conversa antiga dentro da CLI não faz dela uma nascida aqui.
        let opened = s.probe.as_ref().map_or(0, |v| v.opened);
        let fresh = counts::profile(s.agent)
            .is_some_and(|dir| counts::fresh(s.agent, &dir, &s.folder, &native, opened));
        let board = if fresh || s.original.is_some() || self.tasks.born(&native) {
            self.tasks.clone()
        } else {
            self.tasks.doubt(link)
        };
        let kept = board
            .identify(link, &native)
            .and_then(|board| self.keep_tasks(board));
        if kept.is_ok() {
            for (other, session) in &mut self.sessions {
                if *other == sid || (twin.is_some() && session.link == twin) {
                    session.link = Some(link);
                    session.unknown = false;
                }
            }
        } else if let Some(s) = self.sessions.get_mut(&sid) {
            // A próxima atividade tenta gravar de novo, sem bloquear a cada tecla.
            s.retry_at = runs::now() + 3000;
        }
        self.show_tasks(view, kept.err());
    }
    fn change_task(&mut self, op: &str, id: u64, text: &str, cmd: &Value) -> Result<(), String> {
        if op == "task_reset" {
            self.tasks = self.tasks.set_aside(&self.tasks_file)?;
            return Ok(());
        }
        let p = self.store.get(id)?;
        let link = cmd["link"].as_u64().ok_or("Conversa inválida.");
        let board = match op {
            "task_create" => self.tasks.create(p, text, runs::now())?,
            "task_rename" => self.tasks.rename(p, text)?,
            "task_finish" => self.tasks.finish(p)?,
            "task_assign" => self.tasks.assign(p, link?)?,
            "task_unlink" => self.tasks.unlink(p, link?)?,
            "task_chat" => {
                let mut chats = self.store.chats.iter();
                let chat = chats.find(|c| c.project == id && c.uuid == text);
                let chat = chat.ok_or("Esta conversa não está mais na lista.")?;
                let native = Some(chat.uuid.as_str());
                self.tasks.link(p, "claude", native, false, runs::now())?.0
            }
            _ => self.tasks.clone(),
        };
        let sids: Vec<u64> = match cmd.get("sids") {
            Some(v) => serde_json::from_value(v.clone()).map_err(|_| "Sessões inválidas.")?,
            // A conversa incluída pela biblioteca pode já estar aberta.
            None if op == "task_chat" => self
                .sessions
                .iter()
                .filter(|(_, s)| {
                    s.project == id
                        && s.agent == "claude"
                        && s.conversation().as_deref() == Some(text)
                })
                .map(|(sid, _)| *sid)
                .collect(),
            None => vec![],
        };
        self.join(id, board, &sids, false)
    }
    fn is_open(&self, agent: &str, native: &str) -> bool {
        self.sessions
            .values()
            .any(|s| s.agent == agent && s.conversation().as_deref() == Some(native))
    }
    /// O registro da original mudou. Só não conta se ela estiver aberta aqui, por escolha da
    /// pessoa, antes de ligar a proteção.
    fn touched(&mut self, sid: u64, view: &WebView) {
        let Some(s) = self.sessions.get(&sid) else {
            return;
        };
        let Some(guard) = &s.guard else {
            return;
        };
        let from = guard.from.as_deref();
        if from.is_some_and(|id| self.is_open(s.agent, id)) {
            if let Some(guard) = self.sessions.get_mut(&sid).and_then(|s| s.guard.as_mut()) {
                guard.watch = guard.watch.as_ref().and_then(opening::Seen::again);
            }
            return;
        }
        self.halt(sid, "A conversa original mudou com a cópia aberta. Encerrei a cópia por segurança. Confira se a original está aberta em outro aplicativo.", view);
    }
    /// Encerra uma cópia que não se confirmou. Nada é aberto no lugar.
    fn halt(&mut self, sid: u64, text: &str, view: &WebView) {
        if let Some(s) = self.sessions.get_mut(&sid) {
            s.guard = None;
            s.pty.stop();
            push(view, json!({"type":"halted","sid":sid,"text":text}));
        }
    }
    fn show_exchanges(&self, view: &WebView, warning: Option<String>, asked: Option<Value>) {
        push(
            view,
            json!({"type":"exchanges","exchanges":self.exchanges.view(),"warning":warning,"asked":asked}),
        )
    }
    fn keep_exchanges(&mut self, changed: exchanges::Log) -> Result<(), String> {
        changed.save(&self.exchanges_file)?;
        self.exchanges = changed;
        Ok(())
    }
    /// Erro de backup volta para a própria tela dele, sem fechar a janela nem perder o que foi digitado.
    fn backup_command(&mut self, op: &str, cmd: &Value, view: &WebView) {
        if op == "pick" {
            let path = rfd::FileDialog::new()
                .set_title("Escolha a pasta")
                .pick_folder();
            push(view, json!({"type":"backup_picked","path":path}));
            return;
        }
        let proxy = self.proxy.clone();
        let done = self.backup.command(op, cmd, move |news| {
            let _ = proxy.send_event(Action::Backup(news));
        });
        push(
            view,
            done.unwrap_or_else(|e| json!({"type":"backup_error","text":e})),
        );
    }
    fn command(&mut self, request: &str, view: &WebView) -> Result<(), String> {
        let cmd: Value = serde_json::from_str(request).map_err(err)?;
        let a = cmd["op"].as_str().unwrap_or("");
        let id = cmd["id"].as_u64().unwrap_or(0);
        let text = cmd["text"].as_str().unwrap_or("");
        // The hot path must not clone or re-encrypt the project catalog on every keystroke.
        if a == "draft_input" {
            let s = self
                .sessions
                .get(&id)
                .ok_or("O terminal do rascunho foi encerrado.")?;
            let request = cmd["request"]
                .as_u64()
                .ok_or("Pedido de inserção inválido.")?;
            draft::verify_draft(&cmd, s.project, s.agent, s.edit)?;
            let project = s.project;
            if cmd["assume"] == true || cmd.get("taskSource").is_some() {
                self.tasks
                    .check_source(self.store.get(project)?, &cmd["taskSource"])?;
            }
            self.policy.check(&self.store, s.project, s.agent)?;
            s.pty
                .tx
                .send(text.into())
                .map_err(|_| "Não foi possível inserir no terminal.")?;
            self.orders.typed(id, text);
            push(
                view,
                json!({"type":"draft_queued","sid":id,"request":request}),
            );
            // Confirm first: the text is already in the terminal. Measuring must neither delay the
            // delivery nor look like a failed one, or the user would insert it twice.
            if cmd["exchange"].is_object() {
                let kept = self
                    .exchanges
                    .add(&cmd["exchange"], s.agent, false, runs::now())
                    .and_then(|log| self.keep_exchanges(log));
                let asked = kept
                    .is_ok()
                    .then(|| json!({"sid":id,"exchange":self.exchanges.last(),"from":cmd["exchange"]["from"]}));
                self.show_exchanges(view, kept.err(), asked);
            }
            if cmd["assume"] == true {
                let kept = self.join(project, self.tasks.clone(), &[id], true);
                self.show_tasks(view, kept.err());
            }
            return Ok(());
        }
        if matches!(a, "input" | "size") {
            if let Some(s) = self.sessions.get(&id) {
                if a == "input" {
                    if text.len() > 2_000_000 {
                        return Err("Texto grande demais para colar.".into());
                    }
                    let _ = s.pty.tx.send(text.into());
                    self.orders.typed(id, text);
                } else {
                    s.pty.resize(
                        cmd["cols"].as_i64().unwrap_or(80) as _,
                        cmd["rows"].as_i64().unwrap_or(24) as _,
                    )
                }
            }
            return Ok(());
        }
        if a == "backup" {
            self.backup_command(text, &cmd, view);
            return Ok(());
        }
        if a.starts_with("order_") {
            self.order(a, id, text, &cmd, view);
            return Ok(());
        }
        let mut next = self.store.clone();
        let mut attachment = None;
        match a {
            "claude_excerpt" => {
                let excerpt = claude::profile()
                    .ok()
                    .and_then(|profile| {
                        excerpt::preview(&self.store, &profile, id, text).or_else(|| {
                            let p = self.store.get(id).ok()?;
                            let link = self.tasks.known(p, "claude", text)?;
                            let links = &self.tasks.get(p)?.links;
                            let copy = links.iter().find(|l| l.id == link)?.origin.copy?;
                            excerpt::last(&profile, self.copies.folder(p, Some(copy))?, text)
                        })
                    });
                push(
                    view,
                    json!({"type":"excerpt","id":id,"request":cmd["request"].as_u64(),"excerpt":excerpt}),
                );
                return Ok(());
            }
            "codex_thread" => {
                let guard = self.sessions.get_mut(&id).and_then(|s| s.guard.as_mut());
                if let Some(guard) = guard.filter(|g| !g.confirmed) {
                    if opening::is_new(guard.from.as_deref(), text, guard.opened) {
                        guard.confirmed = true;
                    } else {
                        // A cópia pode mostrar por um instante o número da original.
                        if !std::mem::replace(&mut guard.doubted, true) {
                            let proxy = self.proxy.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_secs(5));
                                let _ = proxy.send_event(Action::Unproven(id));
                            });
                        }
                        return Ok(());
                    }
                }
                if let Some(probe) = self
                    .sessions
                    .get(&id)
                    .filter(|s| s.agent == "codex")
                    // A cópia pode mostrar por um instante o número da original.
                    .filter(|s| s.origin.from.as_deref() != Some(text))
                    .and_then(|s| s.probe.as_ref())
                {
                    probe.identity.set_codex(text);
                }
                self.learn(id, view);
                return Ok(());
            }
            "count_tokens" => {
                let request = cmd["request"].as_u64().unwrap_or_default();
                let run = self.store.get(id)?.active_run();
                if !run.is_some_and(|r| {
                    Some(r.start) == cmd["run"].as_u64()
                        && r.live.is_some()
                        && r.live == cmd["live"].as_u64()
                }) {
                    return Ok(());
                }
                self.ticket += 1;
                let ticket = self.ticket;
                if let Some(r) = self.readings.get_mut(&id) {
                    r.ticket = ticket;
                    r.result = None;
                    if let Some(bound) = r.bound.clone() {
                        let proxy = self.proxy.clone();
                        std::thread::spawn(move || {
                            let _ = proxy.send_event(Action::Counted(
                                id,
                                ticket,
                                request,
                                bound.read(),
                            ));
                        });
                        return Ok(());
                    }
                }
                push(view, json!({"type":"counted","id":id,"request":request}));
                return Ok(());
            }
            "quota" => {
                let Some(agent) = self.agents.iter().find(|a| a.id == text) else {
                    return Ok(());
                };
                let provider = agent.id;
                let Some(exe) = agent.exe.clone() else {
                    push(
                        view,
                        json!({"type":"quota","agent":text,"token":id,"error":"CLI não encontrada."}),
                    );
                    return Ok(());
                };
                if provider == "claude" {
                    self.meter = None;
                    let dir = self.file.parent().unwrap();
                    match usage::Meter::start(id, &exe, dir, self.proxy.clone()) {
                        Ok(meter) => {
                            push(
                                view,
                                json!({"type":"meter_dir","id":id,"path":dir.join("Cotas-Claude")}),
                            );
                            self.meter = Some(meter)
                        }
                        Err(e) => push(
                            view,
                            json!({"type":"quota","agent":text,"error":e,"token":id}),
                        ),
                    }
                } else if self.checking.insert(provider) {
                    let proxy = self.proxy.clone();
                    std::thread::spawn(move || {
                        let result = match provider {
                            "codex" => usage::codex(&exe),
                            "agy" => usage::check(&exe),
                            _ => Err("Consulta indisponível.".into()),
                        };
                        let _ = proxy.send_event(Action::Quota(provider, result));
                    });
                }
                return Ok(());
            }
            "quota_choose" | "quota_enter" | "quota_stop" => {
                if let Some(meter) = self.meter.as_mut().filter(|m| m.id == id) {
                    if a == "quota_stop" {
                        self.meter = None
                    } else if let Err(error) =
                        meter.confirm(self.file.parent().unwrap(), a == "quota_choose")
                    {
                        self.meter = None;
                        push(
                            view,
                            json!({"type":"quota","agent":"claude","error":error,"token":id}),
                        )
                    }
                }
                return Ok(());
            }
            "check_telemetry" => {
                push(
                    view,
                    json!({"type":"telemetry_status","status":privacy::check()}),
                );
                return Ok(());
            }
            "colab" => return self.colab.command(text, &cmd),
            "ready" => {
                self.state(view);
                self.greet_copies(view);
                push(view, self.colab.view());
                return Ok(());
            }
            "policy" => {
                let changed = self.policy.updated(&self.store, &cmd["choices"])?;
                self.policy.check_live(
                    &changed,
                    &self.store,
                    self.sessions.values().map(|s| (s.project, s.agent)),
                )?;
                changed.save(&self.policy_file)?;
                self.policy = changed;
                self.state(view);
                return Ok(());
            }
            "exchange_judge" | "exchange_remove" | "exchange_native" | "exchanges_clear" => {
                let log = &self.exchanges;
                let changed = match a {
                    "exchange_judge" => log.judge(id, text),
                    "exchange_remove" => log.remove(id),
                    "exchanges_clear" => Ok(log.cleared()),
                    _ => log.add(&cmd, text, true, runs::now()).and_then(|log| {
                        log.judge(log.last(), cmd["outcome"].as_str().unwrap_or(""))
                    }),
                };
                let result = changed.and_then(|log| self.keep_exchanges(log));
                self.show_exchanges(view, result.err(), None);
                return Ok(());
            }
            "task_create" | "task_rename" | "task_finish" | "task_assign" | "task_unlink"
            | "task_join" | "task_chat" | "task_reset" => {
                let changed = self.change_task(a, id, text, &cmd);
                self.show_tasks(view, changed.err());
                return Ok(());
            }
            "version" => {
                let number = |key: &str| cmd[key].as_u64().ok_or("Pedido de versão inválido.");
                let (request, run, at) = (number("request")?, number("run")?, number("at")?);
                let project = self.store.get(id)?;
                let previous = project
                    .runs
                    .iter()
                    .find(|r| r.start == run)
                    .and_then(|r| r.checks.last())
                    .filter(|c| c.at == at)
                    .and_then(|c| c.version.clone());
                self.read_version(project.path.clone(), move |path| {
                    let comparison = previous.and_then(|saved| version::compare(path?, at, &saved));
                    Some(Action::Version(id, request, (run, at), comparison))
                });
                return Ok(());
            }
            "changes" => {
                let request = cmd["request"].as_u64().ok_or("Pedido de mudanças inválido.")?;
                if let Some(copy) = cmd["copy"].as_u64() {
                    return self.copy_changes(id, copy, request);
                }
                let project = self.store.get(id)?;
                self.read_version(project.path.clone(), move |path| {
                    let seen = path
                        .ok_or_else(|| "A pasta do projeto não está disponível.".to_string())
                        .and_then(changes::read);
                    Some(Action::Changed(id, request, seen.map(|c| c.view())))
                });
                return Ok(());
            }
            copy if copy.starts_with("copy_") => return self.copies_command(copy, id, &cmd, view),
            "ring" => {
                let ticket = u32::try_from(id).unwrap_or_default();
                self.ring = Some((ticket, notice::title(&cmd)));
                return Ok(());
            }
            "detect" => {
                self.agents = detect();
                self.state(view);
                return Ok(());
            }
            "add" => {
                if let Some(path) = rfd::FileDialog::new()
                    .set_title("Escolha a pasta de um projeto confiável")
                    .pick_folder()
                {
                    if id == 0 {
                        next.add(path)?
                    } else {
                        next.add_to(path, id)?
                    }
                } else {
                    return Ok(());
                }
            }
            "report_open" => {
                let p = self.store.get(id)?;
                validate(&p.path)?;
                if self
                    .reports
                    .values()
                    .filter(|(project, _)| *project == id)
                    .count()
                    >= 5
                {
                    return Err("Feche um dos cinco relatórios deste projeto.".into());
                }
                if let Some(path) = rfd::FileDialog::new()
                    .set_title("Abrir painel ou relatório local")
                    .set_directory(&p.path)
                    .add_filter(
                        "Painel ou relatório",
                        &["html", "htm", "md", "markdown", "txt"],
                    )
                    .pick_file()
                {
                    let data = report(&path)?;
                    let token = self.next;
                    self.next += 1;
                    self.reports.insert(token, (id, path));
                    push(
                        view,
                        json!({"type":"report","project":id,"token":token,"file":data}),
                    );
                }
                return Ok(());
            }
            "report_refresh" => {
                let (project, path) = self.reports.get(&id).ok_or("Reabra o relatório.")?;
                let data = report(path)?;
                push(
                    view,
                    json!({"type":"report","project":project,"token":id,"file":data}),
                );
                return Ok(());
            }
            "report_close" => {
                self.reports.remove(&id);
                return Ok(());
            }
            "claude_refresh" => {
                self.generation += 1;
                self.preview = None;
                let profile = claude::profile()?;
                let links = self.store.linked_keys();
                let generation = self.generation;
                let proxy = self.proxy.clone();
                push(view, json!({"type":"claude_loading"}));
                std::thread::spawn(move || {
                    let _ = proxy.send_event(Action::Refresh(
                        generation,
                        claude::updates(&profile, links),
                    ));
                });
                return Ok(());
            }
            "claude_scan" => {
                self.generation += 1;
                self.preview = None;
                let profile = claude::profile()?;
                let folder = if id > 0 {
                    Some(self.store.get(id)?.path.clone())
                } else {
                    rfd::FileDialog::new()
                        .set_title("Escolha a pasta que contém seus projetos do Claude Code")
                        .pick_folder()
                };
                if let Some(root) = folder {
                    groups::scan_root(&root)?;
                    let proxy = self.proxy.clone();
                    let generation = self.generation;
                    push(view, json!({"type":"claude_loading"}));
                    std::thread::spawn(move || {
                        let result = claude::scan(&profile, root);
                        let _ = proxy.send_event(Action::Preview(generation, result));
                    });
                }
                return Ok(());
            }
            "claude_cancel" => {
                self.generation += 1;
                self.preview = None;
                return Ok(());
            }
            "claude_import" => {
                let preview = self
                    .preview
                    .as_ref()
                    .ok_or("Abra a importação novamente.")?;
                let indices: Vec<usize> = serde_json::from_value(cmd["indices"].clone())
                    .map_err(|_| "Seleção inválida.")?;
                next.link(&claude::profile()?, preview, &indices)?;
            }
            "library" => next.arrange(text, &cmd)?,
            "claude_forget" => {
                if text.is_empty() {
                    next.library.clear();
                    next.chats.clear()
                } else {
                    next.chats.retain(|c| c.uuid != text)
                }
            }
            "team" => {
                let p = next
                    .projects
                    .iter_mut()
                    .find(|p| p.id == id)
                    .ok_or("Projeto não encontrado.")?;
                if text == "configure" || text == "assist" {
                    let plan: team::Plan = serde_json::from_value(cmd["plan"].clone())
                        .map_err(|_| "Configuração de equipe inválida.")?;
                    if text == "assist" {
                        let kind = serde_json::from_value(cmd["kind"].clone())
                            .map_err(|_| "Tipo de tarefa inválido.")?;
                        p.begin_run(plan, kind, runs::now())?;
                        p.cap_run(&cmd["cap"])?;
                    } else {
                        p.configure_team(plan)?;
                    }
                    if cmd["favorite"] == true {
                        next.favorite = Some(p.favorite_snapshot())
                    }
                } else if text == "attach" {
                    if p.active_run().is_some_and(|r| r.live.is_some()) {
                        return Err(
                            "Já há uma tentativa vinculada. Registre o resultado primeiro.".into(),
                        );
                    }
                    let s = cmd["sid"]
                        .as_u64()
                        .and_then(|sid| self.sessions.get(&sid))
                        .filter(|s| s.project == id)
                        .ok_or("A sessão desta etapa já foi encerrada.")?;
                    if s.colab.is_some() {
                        return Err("A sessão do Colab fica fora das etapas.".into());
                    }
                    p.track_terminal(
                        cmd["run"].as_u64().ok_or("Tarefa inválida.")?,
                        s.agent,
                        &s.tuning,
                        s.edit,
                        cmd["role"].as_str().unwrap_or(""),
                        runs::now(),
                    )?;
                    attachment = Some(Reading {
                        sid: cmd["sid"].as_u64().unwrap(),
                        bound: s
                            .probe
                            .as_ref()
                            .filter(|_| s.measured)
                            .and_then(|v| v.bind(s.fresh)),
                        ticket: 0,
                        result: None,
                    });
                } else if text == "useful" {
                    let useful = cmd.get("useful").ok_or("Avaliação ausente.")?;
                    p.mark_useful(&cmd["run"], useful)?;
                } else if text == "clear-runs" {
                    p.runs.retain(|r| r.end.is_none());
                } else if p.active_run().is_some() {
                    if text == "interrupt"
                        && self
                            .readings
                            .get(&id)
                            .is_some_and(|r| self.sessions.contains_key(&r.sid))
                    {
                        return Err(
                            "A sessão ainda está aberta. Confira o terminal antes de interromper."
                                .into(),
                        );
                    }
                    let measured = if matches!(text, "record" | "blocked") && cmd["ticket"].is_u64()
                    {
                        let counts = self
                            .readings
                            .get(&id)
                            .filter(|v| Some(v.ticket) == cmd["ticket"].as_u64())
                            .and_then(|v| v.result.clone())
                            .filter(|(c, _)| Some(c.total()) == cmd["tokens"].as_u64())
                            .ok_or("A leitura mudou. Abra o resultado novamente.")?;
                        Some(counts)
                    } else {
                        None
                    };
                    p.progress_run(text, &cmd, runs::now())?;
                    if let Some((counts, evidence)) = measured {
                        if let Some(step) = p.runs.last_mut().and_then(|v| v.steps.last_mut()) {
                            step.measured = Some(counts);
                            step.evidence = Some(evidence);
                        }
                    }
                } else {
                    p.team.change(text, cmd["agent"].as_str().unwrap_or(""))?;
                }
            }
            "scan" => {
                self.scan = None;
                if let Some(path) = rfd::FileDialog::new()
                    .set_title("Escolha a pasta que reúne os projetos")
                    .pick_folder()
                {
                    let scan = self.store.scan(id, path)?;
                    let mut preview = serde_json::to_value(&scan).map_err(err)?;
                    preview["type"] = json!("scan");
                    self.scan = Some(scan);
                    push(view, preview);
                } else {
                    push(view, json!({"type":"scan_cancelled"}));
                }
                return Ok(());
            }
            "cancel_scan" => {
                self.scan = None;
                return Ok(());
            }
            "import" => {
                let scan = self
                    .scan
                    .as_ref()
                    .ok_or("Selecione novamente a pasta de projetos.")?;
                let indices: Vec<usize> = serde_json::from_value(cmd["indices"].clone())
                    .map_err(|_| "Seleção de pastas inválida.")?;
                next.import(scan, id, text, &indices, cmd["root"] == true)?;
            }
            "group_add" => {
                next.group_add(id, text)?;
            }
            "group_rename" => next.group_rename(id, text)?,
            "group_toggle" => next.group_toggle(id)?,
            "project_toggle" => next.project_toggle(id)?,
            "sort_sessions" => {
                let p = next
                    .projects
                    .iter_mut()
                    .find(|p| p.id == id)
                    .ok_or("Projeto não encontrado.")?;
                p.sort_sessions = !p.sort_sessions;
            }
            "group_remove" => next.group_remove(id)?,
            "move_group" | "move_project" => {
                let parent = cmd["parent"].as_u64().ok_or("Destino inválido.")?;
                if a == "move_group" {
                    next.move_group(id, parent)?
                } else {
                    next.move_project(id, parent)?
                }
            }
            "width" => next.width = id.clamp(220, 480) as u16,
            "telemetry" => {
                let blocked = cmd["blocked"]
                    .as_bool()
                    .ok_or("Opção de telemetria inválida.")?;
                next.set_telemetry_block(text, blocked)?;
            }
            "privacy_link" => {
                return open_browser(privacy_url(text).ok_or("Link de privacidade desconhecido.")?)
            }
            "link" => return open_browser(web_link(text)?),
            "select" => {
                next.reveal(next.get(id)?.group)?;
                next.last = id;
            }
            "rename" | "pin" => {
                let p = next
                    .projects
                    .iter_mut()
                    .find(|p| p.id == id)
                    .ok_or("Projeto não encontrado.")?;
                if a == "pin" {
                    p.pin = !p.pin
                } else {
                    if text.trim().is_empty()
                        || text.len() > 240
                        || text.chars().any(char::is_control)
                    {
                        return Err("Nome inválido.".into());
                    }
                    p.name = text.trim().into()
                }
            }
            "remove" => {
                if self.sessions.values().any(|s| s.project == id) {
                    return Err("Encerre as sessões desse projeto primeiro.".into());
                }
                if self.copies.has(self.store.get(id)?) {
                    return Err("Este projeto tem uma cópia separada. Retire-a antes, em Cópias.".into());
                }
                next.projects.retain(|p| p.id != id);
                next.chats.retain(|c| c.project != id);
                if next.last == id {
                    next.last = next.projects.first().map(|p| p.id).unwrap_or_default()
                }
            }
            "notices" => {
                next.windows_notices = cmd["enabled"]
                    .as_bool()
                    .ok_or("Escolha de avisos inválida.")?;
            }
            "claude_bell" => {
                next.claude_bell = cmd["enabled"]
                    .as_bool()
                    .ok_or("Escolha de sino inválida.")?;
            }
            "protect" => next.set_protection(&cmd)?,
            "font" => next.font = id.clamp(11, 24) as u8,
            "open" => {
                let p = &self.store.get(id)?.path;
                validate(p)?;
                return explorer(p);
            }
            "start" => {
                if self.sessions.values().filter(|s| s.project == id).count() >= 4 {
                    return Err("Feche um dos quatro terminais deste projeto.".into());
                }
                if self.sessions.len() >= 12 {
                    return Err("Há 12 sessões abertas. Encerre uma para continuar.".into());
                }
                let p = self.store.get(id)?;
                validate(&p.path)?;
                self.copies.quiet(p)?;
                let link = cmd["link"].as_u64();
                let link = link.and_then(|id| self.tasks.get(p)?.links.iter().find(|l| l.id == id));
                let apart = self.copies.place(p, &cmd, link.and_then(|l| l.origin.copy))?;
                let folder = apart.map_or(&p.path, |c| &c.folder).clone();
                let apart = apart.map(|c| c.id);
                validate(&folder)?;
                let agent = self
                    .agents
                    .iter()
                    .find(|v| v.id == text)
                    .ok_or("Agente inválido.")?;
                // Vale para o mapa, a retomada, o histórico e o repasse. Nada abre antes daqui.
                self.policy.check(&self.store, id, agent.id)?;
                let path = agent
                    .exe
                    .as_ref()
                    .ok_or("CLI não encontrada. Confira as configurações.")?;
                let edit = cmd["edit"] == true;
                if edit
                    && !can_edit(
                        &folder,
                        self.sessions.values().filter(|s| s.edit).map(|s| &s.folder),
                    )
                {
                    return Err("Já há uma sessão de edição nessa pasta ou numa pasta relacionada. Abra em revisão ou encerre a outra sessão.".into());
                }
                let args = if edit { agent.edit } else { agent.review };
                let blocked = self.store.telemetry_blocked(agent.id);
                let args = if blocked && agent.id == "codex" {
                    format!("{args} {CODEX_PRIVACY_ARGS}")
                } else {
                    args.to_owned()
                };
                let stays = cmd["order"] == true && agent.id == "claude" && !edit;
                let args = args + if stays { CLAUDE_STAYS } else { "" };
                let colab = (cmd["colab"] == true)
                    .then(|| self.colab.opening(agent.id, &cmd))
                    .transpose()?;
                let args = args + colab.as_ref().map_or("", |c| c.args.as_str());
                let role = cmd.get("role").and_then(Value::as_str);
                let opening::Opening {
                    mut args,
                    label,
                    original,
                    origin,
                    requested,
                    mut board,
                    joins,
                    copying,
                    watch,
                } = opening::Place {
                    store: &self.store,
                    folder: &folder,
                    copy: apart,
                    board: &self.tasks,
                    profile: counts::profile(agent.id),
                    is_open: &|agent, id| self.is_open(agent, id),
                    in_use: &|link| self.sessions.values().any(|s| s.link == Some(link)),
                }
                .open(p, agent, &cmd, args)?;
                let measured =
                    role.is_some() && p.active_run().is_some() && cmd["measure"] != false;
                // O Claude aceita o número na abertura, sem mudar nada na tela. Assim a sessão
                // pode entrar na tarefa depois. As outras só mostram o número a pedido.
                let known = original.is_some() || (cmd["picker"] == true && agent.id == "claude");
                let ask = measured || joins || copying || board.is_some() || agent.id == "claude";
                let probe = if ask && !known {
                    counts::Probe::launch(agent.id, &mut args, &folder)
                } else {
                    None
                };
                // Sem jeito de saber o número da cópia, ela não abre. O menu do Claude é a exceção:
                // a ajuda dele não diz se aceita o número junto.
                let number = probe.as_ref().and_then(|v| v.identity.get());
                if copying && !known {
                    let same = number.is_some() && number == origin.from;
                    if probe.is_none() || same {
                        return Err(opening::NO_PROOF.into());
                    }
                }
                let guard = copying.then(|| opening::Guard {
                    from: origin.from.clone(),
                    opened: probe.as_ref().map_or_else(runs::now, |v| v.opened),
                    watch,
                    confirmed: false,
                    doubted: false,
                    alive: Default::default(),
                });
                let check = copying && agent.id == "codex";
                let metering = measured && probe.is_some();
                if joins {
                    let native = original
                        .clone()
                        .or_else(|| probe.as_ref().and_then(|v| v.identity.get()));
                    board = Some(self.tasks.add(
                        p,
                        agent.id,
                        native.as_deref(),
                        edit,
                        runs::now(),
                        origin.clone(),
                    )?);
                }
                if agent.id == "claude" && self.store.claude_bell {
                    args.push_str(CLAUDE_BELL);
                }
                let sid = self.next;
                self.next += 1;
                let (px, px2) = (self.proxy.clone(), self.proxy.clone());
                let edit_guard = edition::reserve(
                    edit,
                    self.sessions.values().find_map(|s| s.edit_guard.as_ref()),
                )?;
                let mut vars = Vec::new();
                if blocked && agent.id == "claude" {
                    vars.extend(pty::CLAUDE_PRIVACY);
                }
                vars.extend(memory::no_handoff(agent.id, memory::chosen()));
                if colab.is_some() {
                    vars.extend(colab::NO_KEYS);
                }
                let label = colab.as_ref().map(|c| c.label.clone()).or(label);
                let colab = colab.map(|c| c.card);
                let pty = pty::Pty::launch_filtered(
                    path,
                    &args,
                    &folder,
                    &vars,
                    move |buf| {
                        let _ = px.send_event(Action::Bytes(sid, buf));
                    },
                    move |code| {
                        let _ = px2.send_event(Action::Done(sid, code));
                    },
                )
                .map_err(|e| format!("Falha ao iniciar {}. {e}", agent.name))?;
                self.sessions.insert(
                    sid,
                    Session {
                        probe,
                        fresh: p.active_run().is_some_and(|r| r.live.is_none())
                            && role.is_some()
                            && serde_json::to_value(p.team.stage)
                                .ok()
                                .as_ref()
                                .and_then(Value::as_str)
                                == role,
                        agent: agent.id,
                        tuning: requested.clone().unwrap_or_default(),
                        original: original.clone(),
                        project: id,
                        folder,
                        edit,
                        measured,
                        link: None,
                        origin: origin.clone(),
                        unknown: false,
                        retry_at: 0,
                        pty,
                        edit_guard,
                        guard,
                        colab: colab.clone(),
                    },
                );
                if let Some(guard) = self.sessions.get(&sid).and_then(|s| s.guard.as_ref()) {
                    if let Some(seen) = guard.watch.clone() {
                        let proxy = self.proxy.clone();
                        opening::patrol(
                            seen,
                            std::sync::Arc::downgrade(&guard.alive),
                            std::time::Duration::from_secs(1),
                            move || proxy.send_event(Action::Touched(sid)).is_ok(),
                        );
                    }
                }
                // O número novo do Claude já é conhecido. Os outros entram quando a CLI disser.
                let born = match &original {
                    Some(id) => Some(id.clone()).filter(|id| self.tasks.born(id)),
                    None => number.filter(|_| agent.id == "claude"),
                };
                if let Some(id) = born {
                    let base = board.as_ref().map_or(&self.tasks, |(board, _)| board);
                    if let Ok(marked) = base.born_here(&id) {
                        match &mut board {
                            Some((board, _)) => *board = marked,
                            // Sem gravar, ela só volta a ser protegida depois.
                            None if marked != self.tasks => drop(self.keep_tasks(marked)),
                            None => {}
                        }
                    }
                }
                // A sessão já está aberta. Um vínculo que não gravou vira aviso, não falha.
                if let Some((board, link)) = board {
                    let kept = self.keep_tasks(board);
                    if let Some(s) = self.sessions.get_mut(&sid).filter(|_| kept.is_ok()) {
                        s.link = Some(link);
                        s.unknown = s.probe.is_some() && self.tasks.owes(link, s.conversation().as_deref());
                    }
                    self.show_tasks(view, kept.err());
                }
                push(
                    view,
                    json!({"type":"started","sid":sid,"id":id,"agent":text,"edit":edit,"blocked":blocked,"label":label,"original":original,"copy":origin.from.is_some(),"apart":apart,"check":check,"role":role,"requested":requested,"metering":metering,"order":cmd["order"] == true,"handoff":cmd["handoff"].as_u64(),"colab":colab}),
                );
                return Ok(());
            }
            "stop" => {
                if let Some(s) = self.sessions.get_mut(&id) {
                    s.pty.close();
                }
                return Ok(());
            }
            _ => return Err("Comando inválido.".into()),
        }
        if matches!(a, "claude_forget" | "remove") {
            next.sync_library()?
        }
        if matches!(a, "add" | "import" | "claude_import") {
            self.policy.check_transition(
                &self.policy,
                &self.store,
                &next,
                self.sessions.values().map(|s| (s.project, s.agent)),
            )?;
        }
        save_catalog(&next, &self.file, view)?;
        if a == "remove" {
            self.reports.retain(|_, (project, _)| *project != id)
        }
        if a == "claude_import" {
            self.preview = None;
        }
        if matches!(a, "import" | "group_remove") {
            self.scan = None;
        }
        if let Some(r) = attachment {
            if let Some(s) = self.sessions.get_mut(&r.sid) {
                s.fresh = false;
            }
            self.readings.insert(id, r);
        } else if a == "remove"
            || (a == "team"
                && matches!(
                    text,
                    "record" | "blocked" | "interrupt" | "abandon" | "assist"
                ))
        {
            self.readings.remove(&id);
        }
        self.store = next;
        self.state(view);
        if a == "team" && text == "verdict" {
            let project = self.store.get(id)?;
            if let Some(tested) = project.last_check() {
                self.read_version(project.path.clone(), move |path| {
                    Some(Action::Tested(id, tested, version::fingerprint(path?)?))
                });
            }
        }
        Ok(())
    }
    /// A leitura corre fora da tela. Uma raiz inválida nunca é percorrida.
    fn read_version(
        &self,
        path: PathBuf,
        read: impl FnOnce(Option<&Path>) -> Option<Action> + Send + 'static,
    ) {
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            if let Some(action) = read(validate(&path).ok().map(|_| path.as_path())) {
                let _ = proxy.send_event(action);
            }
        });
    }
    fn keep_version(&mut self, id: u64, tested: runs::Tested, value: String, view: &WebView) {
        let mut next = self.store.clone();
        let sealed = next.projects.iter_mut().find(|p| p.id == id);
        // Sem a impressão o relatório diz que não dá para conferir. Nada mais se perde.
        if sealed.is_some_and(|p| p.seal_check(tested, value))
            && save_catalog(&next, &self.file, view).is_ok()
        {
            self.store = next;
            self.state(view);
        }
    }
}
fn resource(path: &str) -> (&'static str, &'static [u8]) {
    match path {
        "/" => (
            "text/html; charset=utf-8",
            include_bytes!("../web/index.html"),
        ),
        "/app.js" => ("text/javascript", include_bytes!("../web/app.js")),
        "/library.js" => ("text/javascript", include_bytes!("../web/library.js")),
        "/team.js" => ("text/javascript", include_bytes!("../web/team.js")),
        "/assist.js" => ("text/javascript", include_bytes!("../web/assist.js")),
        "/strategy.js" => ("text/javascript", include_bytes!("../web/strategy.js")),
        "/colab.js" => ("text/javascript", include_bytes!("../web/colab.js")),
        "/usage.js" => ("text/javascript", include_bytes!("../web/usage.js")),
        "/reports.js" => ("text/javascript", include_bytes!("../web/reports.js")),
        "/policy.js" => ("text/javascript", include_bytes!("../web/policy.js")),
        "/evidence.js" => ("text/javascript", include_bytes!("../web/evidence.js")),
        "/tasks.js" => ("text/javascript", include_bytes!("../web/tasks.js")),
        "/card.js" => ("text/javascript", include_bytes!("../web/card.js")),
        "/changes.js" => ("text/javascript", include_bytes!("../web/changes.js")),
        "/next.js" => ("text/javascript", include_bytes!("../web/next.js")),
        "/copies.js" => ("text/javascript", include_bytes!("../web/copies.js")),
        "/home.js" => ("text/javascript", include_bytes!("../web/home.js")),
        "/exchanges.js" => ("text/javascript", include_bytes!("../web/exchanges.js")),
        "/attention.js" => ("text/javascript", include_bytes!("../web/attention.js")),
        "/pass.js" => ("text/javascript", include_bytes!("../web/pass.js")),
        "/backup.js" => ("text/javascript", include_bytes!("../web/backup.js")),
        "/orders.js" => ("text/javascript", include_bytes!("../web/orders.js")),
        "/icons.js" => ("text/javascript", include_bytes!("../web/icons.js")),
        "/xterm.js" => ("text/javascript", include_bytes!("../web/xterm.js")),
        "/addon-fit.js" => ("text/javascript", include_bytes!("../web/addon-fit.js")),
        "/xterm.css" => ("text/css", include_bytes!("../web/xterm.css")),
        "/style.css" => ("text/css", include_bytes!("../web/style.css")),
        "/planet.svg" => ("image/svg+xml", include_bytes!("../web/planet.svg")),
        _ => ("text/plain", b""),
    }
}
fn save_catalog(store: &Store, file: &Path, view: &WebView) -> Result<(), String> {
    if !store.save(file)? {
        push(
            view,
            json!({"type":"error","text":"Cadastro salvo. A cópia de recuperação pode estar desatualizada. Confira o espaço em disco e as permissões."}),
        );
    }
    Ok(())
}
fn main() {
    if bridge::helper() || colab_watch::helper() {
        return;
    }
    if let Err(e) = run() {
        msg(&format!("Não foi possível iniciar o Órbita.\n{e}")).show();
    }
}
fn run() -> Result<(), String> {
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
        System::Threading::CreateMutexW,
    };
    // Single owner of the catalog and editing locks in this desktop session.
    unsafe {
        let lock = CreateMutexW(std::ptr::null(), 0, wide(edition::CURRENT.lock).as_ptr());
        if lock.is_null() {
            return Err(err(std::io::Error::last_os_error()));
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let title = edition::CURRENT.title;
            return Err(format!(
                "O {title} já está aberto. Use Alt + Tab para voltar à janela."
            ));
        }
    }
    let dir = home().join(r"AppData\Local").join(edition::CURRENT.folder);
    std::fs::create_dir_all(&dir).map_err(err)?;
    let file = dir.join(store::CATALOG_FILE);
    let store = Store::open_catalog_with_notice(
        &dir,
        |source| {
            let question = if source == store::CATALOG_FILE {
                "Restaurar o cadastro principal v10 a partir da cópia v10?"
            } else {
                "Criar o cadastro v10 a partir da cópia da versão anterior? Os arquivos dessa versão serão preservados."
            };
            msg(&format!("O arquivo {source} está ausente ou ilegível. A cópia local protegida abriu corretamente.\n\n{question} A cópia pode não incluir as últimas alterações. Nenhuma sessão ou comando será iniciado. Cancelar mantém os arquivos como estão."))
                .set_buttons(MessageButtons::OkCancel).show() == MessageDialogResult::Ok
        },
        |warning| {
            msg(warning).show();
        },
    )?;
    let policy_file = dir.join("politica-v1.dat");
    let (policy, warning) = policy::Policy::open(&policy_file);
    if let Some(text) = warning {
        msg(&text).show();
    }
    let places = backup::Places {
        profile: home(),
        own: dir.clone(),
        skip: ["claude", "codex"]
            .into_iter()
            .filter(|agent| counts::profile(agent).is_none())
            .collect(),
    };
    let events = EventLoopBuilder::<Action>::with_user_event().build();
    let colab_events = events.create_proxy();
    let mut app = App {
        readings: HashMap::new(),
        ticket: 0,
        store,
        policy,
        policy_file,
        exchanges: exchanges::Log::open(&dir.join("trocas-v1.dat")),
        exchanges_file: dir.join("trocas-v1.dat"),
        tasks: tasks::Board::open(&dir.join("tarefas-v1.dat")),
        tasks_file: dir.join("tarefas-v1.dat"),
        copies: copies_app::Copies::open(&dir),
        orders: orders_app::Desk::open(dir.join("rodada-v1.dat")),
        ring: None,
        file,
        scan: None,
        preview: None,
        generation: 0,
        checking: Default::default(),
        meter: None,
        reports: HashMap::new(),
        agents: detect(),
        backup: backup::desk::Desk::new(dir.join("backup-v1.dat"), places),
        sessions: HashMap::new(),
        next: 1,
        colab: colab::Colab::new(&dir, move |event| {
            let _ = colab_events.send_event(Action::Colab(event));
        }),
        proxy: events.create_proxy(),
    };
    let sender = events.create_proxy();
    let icon = tao::window::Icon::from_rgba(include_bytes!("../icon.rgba").to_vec(), 64, 64).ok();
    let screen = events
        .primary_monitor()
        .map(|m| m.size().to_logical::<f64>(m.scale_factor()))
        .unwrap_or(LogicalSize::new(1360., 930.));
    let window = WindowBuilder::new()
        .with_title(edition::CURRENT.title)
        .with_window_icon(icon)
        .with_theme(Some(Theme::Dark))
        .with_inner_size(LogicalSize::new(
            (screen.width - 56.).clamp(800., 1320.),
            (screen.height - 110.).clamp(560., 830.),
        ))
        .with_min_inner_size(LogicalSize::new(800., 560.))
        .with_visible(false)
        .build(&events)
        .map_err(err)?;
    if let Some(area) = screen::work_area() {
        let size = window.outer_size();
        let (x, y) = screen::centered(area, size.width, size.height);
        window.set_outer_position(PhysicalPosition::new(x, y));
    }
    window.set_visible(true);
    let clicks = events.create_proxy();
    let notice = notice::Notice::new(window.hwnd(), move |id| {
        let _ = clicks.send_event(Action::Notice(id));
    });
    let mut context = wry::WebContext::new(Some(dir.join("WebView")));
    let allowed = |url: &str| {
        matches!(
            url,
            "http://orbita.localhost/" | "orbita://localhost/" | "orbita://localhost"
        )
    };
    let view=WebViewBuilder::new_with_web_context(&mut context)
   .with_background_color((14,16,21,255)).with_devtools(false).with_incognito(true)
   .with_browser_accelerator_keys(false).with_default_context_menus(false)
   .with_navigation_handler(move|url|allowed(&url)).with_new_window_req_handler(|_,_|wry::NewWindowResponse::Deny)
   .with_custom_protocol("orbita".into(),move|_,req|{
       let (mime,bytes)=resource(req.uri().path());
       Response::builder().header("Content-Type",mime).header("Cache-Control","no-store")
        .header("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        .body(std::borrow::Cow::Borrowed(bytes)).unwrap()
    })
   .with_ipc_handler(move|req|{if allowed(&req.uri().to_string()){let _=sender.send_event(Action::Cmd(req.into_body()));}})
   .with_url("orbita://localhost/").build(&window).map_err(err)?;
    let mut leaving=false;
    events.run(move|event,_,flow|{
    *flow=ControlFlow::Wait;
    match event{
        Event::UserEvent(Action::MeterBytes(id,buf))=>if app.meter.as_ref().is_some_and(|meter|meter.id==id){
            push(&view,json!({"type":"meter","id":id,"bytes":buf}))
        },
        Event::UserEvent(Action::MeterDone(id))=>if app.meter.as_ref().is_some_and(|meter|meter.id==id){
            app.meter=None;
            push(&view,json!({"type":"meter_done","id":id}))
        },
        Event::UserEvent(Action::Quota(agent,result))=>{
            app.checking.remove(agent);
            match result{
                Ok(data)=>push(&view,json!({"type":"quota","agent":agent,"data":data})),
                Err(e)=>push(&view,json!({"type":"quota","agent":agent,"error":e}))
            }
        },
        Event::UserEvent(Action::Backup(news))=>push(&view,app.backup.receive(news)),
        Event::UserEvent(Action::Refresh(generation,result))=>if generation==app.generation {
            let result=result.and_then(|changes|{
                let mut next=app.store.clone();
                let counts=next.refresh_chats(&changes)?;
                save_catalog(&next, &app.file, &view)?;
                app.store=next;
                Ok(counts)
            });
            match result{
              Ok((found,changed))=>{
                app.state(&view);
                push(&view,json!({"type":"claude_refreshed","found":found,"changed":changed}));
              }
              Err(e)=>push(&view,json!({"type":"error","text":e}))
            }
        },
        Event::UserEvent(Action::Preview(generation,result))=>if generation==app.generation {
            match result{
                Ok(preview)=>{
                    push(&view,json!({"type":"claude_preview","scan":preview}));
                    app.preview=Some(preview);
                },
                Err(e)=>push(&view,json!({"type":"error","text":e}))
            }
        },
        Event::UserEvent(Action::Counted(id,ticket,request,result))=>{
            if let Some(reading)=app.readings.get_mut(&id).filter(|v|v.ticket==ticket){
                let (counts,evidence)=result.clone().unzip();
                reading.result=result;
                push(&view,json!({"type":"counted","id":id,"ticket":ticket,"request":request,"counts":counts,"evidence":evidence}));
            }
        },
        Event::UserEvent(Action::Tested(id,tested,value))=>app.keep_version(id,tested,value,&view),
        Event::UserEvent(Action::Version(id,request,(run,at),comparison))=>{
            let (value,files)=comparison.map(|c|(Some(c.value),c.files)).unwrap_or_default();
            push(&view,json!({"type":"version","id":id,"request":request,"run":run,"at":at,"value":value,"files":files}))
        },
        Event::UserEvent(Action::Changed(id,request,seen))=>{
            let (seen,error)=match seen { Ok(v)=>(v,None), Err(e)=>(Value::Null,Some(e)) };
            push(&view,json!({"type":"changes","id":id,"request":request,"seen":seen,"error":error}))
        },
        // A janela já está saindo. Nada novo abre, e o segundo clique em fechar não faz nada.
        Event::UserEvent(Action::Cmd(_))|Event::WindowEvent{event:WindowEvent::CloseRequested,..} if leaving=>{}
        Event::UserEvent(Action::Leave)=>{ app.sessions.clear();*flow=ControlFlow::Exit }
        Event::UserEvent(Action::Copies(done))=>app.copies_done(done,&view),
        Event::UserEvent(Action::Cmd(s))=>if let Err(e)={app.learn_all(&view);app.command(&s,&view)}{
            if let Some(m)=serde_json::from_str::<Value>(&s).ok().filter(|m|m["op"]=="draft_input"){
                push(&view,json!({"type":"draft_failed","sid":m["id"],"request":m["request"],"text":e}))
            } else { push(&view,json!({"type":"error","text":e})) }
        } else if let Some((id,title))=app.ring.take() {
            window.request_user_attention(Some(tao::window::UserAttentionType::Informational));
            if app.store.windows_notices {
                if let Some(text)=title { notice.show(id,&text) }
            }
        } else if !app.store.windows_notices {
            notice.close();
        },
        Event::UserEvent(Action::Notice(id))=>if app.store.windows_notices && notice.take(id) {
            window.set_minimized(false);
            window.set_focus();
            push(&view,json!({"type":"notice","id":id}));
        },
        Event::LoopDestroyed=>notice.close(),
        Event::UserEvent(Action::Bytes(id,buf))=>if app.sessions.contains_key(&id){
            // Encode raw bytes directly. xterm owns incremental UTF-8 decoding.
            if let Ok(bytes)=serde_json::to_string(&buf){
                let _=view.evaluate_script(&format!("window.terminalBytes({id},{bytes})"));
            }
            app.learn(id,&view);
        },
        Event::UserEvent(Action::Orders(id,heard))=>app.orders_heard(id,heard,&view),
        Event::UserEvent(Action::Colab(event))=>if let Some(data)=app.colab.event(event) { push(&view,data) },
        Event::UserEvent(Action::Touched(id))=>app.touched(id,&view),
        Event::UserEvent(Action::Unproven(id))=>if app.sessions.get(&id).and_then(|s|s.guard.as_ref()).is_some_and(|g|!g.confirmed) {
            app.halt(id,"A CLI continuou mostrando o número da conversa original, e não o de uma cópia. Encerrei a sessão por segurança.",&view);
        },
        Event::UserEvent(Action::Done(id,code))=>{
            if let Some(s) = app.sessions.get_mut(&id) { s.retry_at = 0; }
            app.learn_all(&view);
            // A CLI pode gravar ao sair, depois da última ronda.
            if app.sessions.get(&id).and_then(|s|s.guard.as_ref()?.watch.as_ref()).is_some_and(|w|w.changed()) {
                app.touched(id,&view);
            }
            if let Some(s)=app.sessions.remove(&id){
                push(&view,json!({"type":"done","sid":id,"code":code}));
                if s.origin.copy.is_some() { app.count_copies() }
            }
            app.order_gone(id,&view);
            if leaving && app.sessions.is_empty() { *flow=ControlFlow::Exit }
        },
        Event::WindowEvent{event:WindowEvent::CloseRequested,..}=>{
            for s in app.sessions.values_mut() { s.retry_at = 0; }
            app.learn_all(&view);
            let colab=app.colab.closing().map(|text|format!("\n\n{text}"));
            if app.sessions.values().all(|s|s.pty.closing())&&colab.is_none()||msg(&format!("Encerrar todas as sessões e sair? Trabalhos em andamento serão interrompidos.{}",colab.unwrap_or_default())).set_parent(&window).set_buttons(MessageButtons::OkCancel).show()==MessageDialogResult::Ok{
                app.meter=None;
                if app.sessions.is_empty() { *flow=ControlFlow::Exit; return }
                leaving=true;
                window.set_title(&format!("{} · Encerrando sessões…",edition::CURRENT.title));
                for s in app.sessions.values_mut() { s.pty.close(); }
                let late=app.proxy.clone();
                std::thread::spawn(move||{ std::thread::sleep(pty::LEAVE); let _=late.send_event(Action::Leave); });
            }
        }
        _=>{}
    }
 })
}
#[cfg(test)]
mod tests;
