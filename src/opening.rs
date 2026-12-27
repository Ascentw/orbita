//! O que vai ser aberto, decidido antes de qualquer processo. Aqui fica a trava que protege
//! as conversas que não nasceram no Órbita: com ela ligada, só abre uma cópia ou nada.
use crate::{
    claude, codex_picker, counts, models, runs,
    store::{Agent, Project, Store},
    tasks::{self, Board, Origin},
};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const PROTECTED: &str =
    "Esta conversa não nasceu no Órbita e está protegida. Continue numa cópia. A original não foi aberta.";
pub const NO_COPY: &str =
    "O Antigravity não tem comando de cópia, então esta conversa antiga está protegida. Abra uma nova sessão e use Passar para levar o contexto.";
pub const NO_PROOF: &str =
    "Não deu para confirmar que seria uma cópia. Nada foi aberto, e a original ficou como estava.";
const OPEN: &str = "Esta conversa já está aberta no Órbita. Se você acabou de fechar, espere alguns segundos.";

/// O que o app sabe na hora do pedido.
pub struct Place<'a> {
    pub store: &'a Store,
    /// Onde a sessão vai trabalhar, e a cópia separada a que essa pasta pertence.
    pub folder: &'a Path,
    pub copy: Option<u64>,
    pub board: &'a Board,
    /// Pasta do usuário, quando a CLI guarda os registros no lugar conhecido.
    pub profile: Option<PathBuf>,
    pub is_open: &'a dyn Fn(&str, &str) -> bool,
    /// Esta linha da tarefa já tem sessão?
    pub in_use: &'a dyn Fn(u64) -> bool,
}
/// Um pedido aceito. Montar isto não abre nem grava nada.
#[derive(Debug)]
pub struct Opening {
    pub args: String,
    pub label: Option<String>,
    /// Conversa que a sessão continua, quando não é nova nem cópia.
    pub original: Option<String>,
    pub origin: Origin,
    pub requested: Option<models::Tuning>,
    /// Tarefa já mudada e a linha desta sessão nela.
    pub board: Option<(Board, u64)>,
    /// Entra na tarefa como outra linha.
    pub joins: bool,
    /// Com a proteção ligada, abre uma cópia que o app ainda vai conferir.
    pub copying: bool,
    /// Registro da original antes de abrir a cópia.
    pub watch: Option<Seen>,
}
impl Place<'_> {
    pub fn open(
        &self,
        p: &Project,
        agent: &Agent,
        cmd: &Value,
        mut args: String,
    ) -> Result<Opening, String> {
        let id = p.id;
        let protects = self.store.protects();
        let edit = cmd["edit"] == true;
        let mut requested = None;
        let role = cmd.get("role").and_then(Value::as_str);
        let picker = cmd["picker"] == true;
        let choice = tasks::choice(cmd)?;
        // Não abrir a original é a regra. Só passa o que nasceu aqui, ou com a proteção desligada.
        let allowed = |native: &str| !protects || self.board.born(native);
        let refusal = || {
            String::from(if agent.id == "agy" {
                NO_COPY
            } else {
                PROTECTED
            })
        };
        if picker && agent.id == "claude" {
            if edit || cmd.get("role").is_some() || cmd.get("resume").is_some() {
                return Err("Abra o histórico do Claude em revisão, fora de uma etapa.".into());
            }
            args.push_str(" --resume");
            if protects {
                args.push_str(" --fork-session");
            }
        } else if picker {
            args = codex_picker(
                &args,
                agent.id,
                edit,
                cmd.get("role").is_some() || cmd.get("resume").is_some(),
                protects,
            )?;
        }
        let mut menu = picker;
        if cmd.get("role").is_some() {
            // Antes de abrir o processo, e não só ao vincular a etapa.
            if let Some(run) = p.active_run() {
                run.check_cap()?;
            }
            if cmd.get("resume").is_some() {
                return Err("Para usar outro modelo, abra uma nova sessão pelo mapa.".into());
            }
            let tuning = p
                .team
                .plan
                .requested(role.ok_or("Etapa inválida.")?, agent.id, edit)?;
            args.push_str(&tuning.args(agent.id)?);
            requested = Some(tuning);
        }
        let mut original = None;
        // Conversa que serve de base para a cópia. Ela mesma não é aberta.
        let mut from = None;
        let copy_label = |uuid: &str| {
            let title = Some(uuid).filter(|_| agent.id == "claude");
            let title = title.and_then(|uuid| self.store.chat_title(id, uuid));
            format!("Cópia · {}", title.unwrap_or(agent.name))
        };
        let mut label = picker.then(|| {
            let what = if protects { "Cópia" } else { "Retomar" };
            format!("{} · {what}", agent.name)
        });
        if let Some(value) = cmd.get("resume") {
            let uuid = value.as_str().ok_or("Conversa inválida.")?;
            if choice != Some(true) && !allowed(uuid) {
                return Err(refusal());
            }
            let fork = choice.ok_or(tasks::CHOOSE)?;
            let profile = match &self.profile {
                Some(profile) => profile.clone(),
                None => claude::profile()?,
            };
            let (suffix, title) = self.store.resume(&profile, id, agent.id, uuid, fork)?;
            if fork {
                from = Some(uuid.to_owned());
            } else if (self.is_open)(agent.id, uuid) {
                return Err(OPEN.into());
            } else {
                original = Some(uuid.to_owned());
            }
            args.push_str(&suffix);
            label = Some(if fork { copy_label(uuid) } else { title });
        }
        let mut board = None;
        if let Some(value) = cmd.get("link") {
            if picker || role.is_some() || cmd.get("resume").is_some() {
                return Err("Retome a conversa da tarefa fora de uma etapa.".into());
            }
            let task = self.board.get(p);
            let link = task
                .and_then(|t| t.links.iter().find(|l| Some(l.id) == value.as_u64()))
                .filter(|l| l.agent == agent.id)
                .ok_or("Essa conversa não está mais na tarefa.")?;
            let native = link.native.as_deref();
            let fork = choice == Some(true);
            // A cópia não grava na original, então ela pode seguir aberta.
            if !fork
                && (native.is_some_and(|id| (self.is_open)(agent.id, id)) || (self.in_use)(link.id))
            {
                return Err(OPEN.into());
            }
            if let Some(native) = native {
                let profile = self
                    .profile
                    .as_ref()
                    .ok_or("O histórico desta CLI usa outra pasta. Retome por ela.")?;
                if !counts::resumable(agent.id, profile, self.folder, native) {
                    return Err(format!(
                        "Não encontrei o registro desta conversa do {} nesta pasta. Abra uma nova sessão na tarefa ou use o histórico da CLI.",
                        agent.name
                    ));
                }
                if fork {
                    args = tasks::copy_args(agent.id, &args, native)?;
                    label = Some(copy_label(native));
                    from = Some(native.to_owned());
                } else if !allowed(native) {
                    return Err(refusal());
                } else if choice.is_none() && !link.origin.direct && !self.board.born(native) {
                    // Retomar grava na conversa. Numa antiga, só com a escolha explícita.
                    return Err(tasks::CHOOSE.into());
                } else {
                    args = tasks::resume_args(agent.id, &args, native)?;
                    label = link.origin.from.as_deref().map(copy_label);
                    original = Some(native.to_owned());
                }
            } else if fork {
                return Err("Falta o número desta conversa. Sem ele não dá para copiar.".into());
            } else if agent.id == "codex" {
                // Sem o número, a própria CLI mostra as conversas desta pasta.
                args = codex_picker(&args, agent.id, edit, false, protects)?;
                menu = true;
            } else {
                return Err(
                    "Falta o identificador desta conversa. Abra uma nova sessão na tarefa.".into(),
                );
            }
            if !fork {
                // Do menu protegido sai sempre uma cópia, que nasce aqui.
                let direct = original.is_some() || (menu && protects);
                let changed = self.board.reopen(p, link.id, edit, direct, runs::now())?;
                board = Some((changed, link.id));
            }
        }
        if let Some(native) = original.as_deref().filter(|_| board.is_none()) {
            if let Some(link) = self.board.known(p, agent.id, native) {
                let changed = self.board.reopen(p, link, edit, true, runs::now())?;
                board = Some((changed, link));
            }
        }
        if let Some(source) = cmd.get("taskSource") {
            self.board.check_source(p, source)?;
        }
        let copying = protects && (from.is_some() || menu);
        // A que nasceu aqui pode estar em uso enquanto a cópia abre. Só a protegida é vigiada.
        let watch = match from.as_deref().filter(|id| protects && !allowed(id)) {
            Some(native) => {
                let file = self.profile.as_ref();
                let file = file.and_then(|dir| counts::record(agent.id, dir, self.folder, native));
                Some(file.and_then(Seen::of).ok_or(NO_PROOF)?)
            }
            None => None,
        };
        // A cópia de uma conversa da tarefa entra nela como outra linha.
        let copied = from.as_deref();
        let copied = copied.is_some_and(|id| self.board.known(p, agent.id, id).is_some());
        if protects {
            gate(self.board, agent.id, &args)?;
        }
        Ok(Opening {
            joins: board.is_none() && (cmd["task"] == true || copied),
            origin: Origin {
                // No histórico da CLI a pessoa pode escolher uma conversa antiga.
                direct: (!menu || protects)
                    && (original.is_some() || cmd.get("link").is_none() || from.is_some() || menu),
                from,
                copy: self.copy,
            },
            args,
            label,
            original,
            requested,
            board,
            copying,
            watch,
        })
    }
}
/// Última porta: olha o comando pronto, venha do caminho que vier. Só passa sessão nova, cópia
/// ou uma conversa que nasceu aqui. O Claude aceita `--resume` sem número, e aí é o menu dele.
pub fn gate(board: &Board, agent: &str, args: &str) -> Result<(), String> {
    let words: Vec<&str> = args.split_whitespace().collect();
    let has = |names: &[&str]| {
        words.iter().position(|w| {
            let name = w.split('=').next().unwrap_or(w);
            names.contains(&name)
        })
    };
    let at = match agent {
        "claude" if has(&["--fork-session"]).is_some() => None,
        "claude" => has(&[
            "--resume",
            "-r",
            "--continue",
            "-c",
            "--from-pr",
            "--teleport",
        ]),
        "codex" => has(&["resume"]).filter(|&i| i == 0),
        "agy" => has(&["--conversation", "--continue", "-c"]),
        _ => return Err("Agente inválido.".into()),
    };
    let Some(at) = at else {
        return Ok(());
    };
    let native = match agent {
        "codex" => words.last(),
        _ => words.get(at + 1),
    };
    if native.is_some_and(|id| claude::uuid(id) && board.born(id)) {
        return Ok(());
    }
    Err(if agent == "agy" { NO_COPY } else { PROTECTED }.into())
}
/// O número que a CLI mostrou é mesmo de uma conversa nova?
pub fn is_new(from: Option<&str>, shown: &str, opened: u64) -> bool {
    from != Some(shown) && counts::made_since(shown, opened)
}
/// Tamanho e data de um registro. O conteúdo nunca é lido.
#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    path: PathBuf,
    size: u64,
    at: std::time::SystemTime,
}
impl Seen {
    pub fn of(path: PathBuf) -> Option<Self> {
        let meta = path.metadata().ok()?;
        Some(Self {
            size: meta.len(),
            at: meta.modified().ok()?,
            path,
        })
    }
    /// Sumiu também conta como mudança.
    pub fn changed(&self) -> bool {
        self.again().as_ref() != Some(self)
    }
    pub fn again(&self) -> Option<Self> {
        Self::of(self.path.clone())
    }
}
/// Conferência de uma cópia aberta com a proteção ligada. Some junto com a sessão.
pub struct Guard {
    pub from: Option<String>,
    pub opened: u64,
    pub watch: Option<Seen>,
    /// A CLI já mostrou um número novo. Depois disso, trocar é ação da pessoa no terminal.
    pub confirmed: bool,
    pub doubted: bool,
    pub alive: std::sync::Arc<()>,
}
/// Olha o registro da original de tempos em tempos, enquanto a cópia existir.
pub fn patrol(
    first: Seen,
    alive: std::sync::Weak<()>,
    every: std::time::Duration,
    tell: impl Fn() -> bool + Send + 'static,
) {
    std::thread::spawn(move || {
        let mut seen = Some(first);
        while alive.strong_count() > 0 {
            let now = seen.as_ref().and_then(Seen::again);
            if now != seen {
                if !tell() {
                    return;
                }
                seen = now;
            }
            if seen.is_none() {
                return;
            }
            std::thread::sleep(every);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{store, tests::Scratch};
    use serde_json::json;
    use std::fs;

    const OLD: &str = "0198a000-0000-7000-8000-00000000000a";
    const AGENTS: [&str; 3] = ["claude", "codex", "agy"];

    /// Projeto inventado, com o registro de uma conversa antiga em cada CLI.
    struct Lab {
        temp: Scratch,
        store: Store,
        board: Board,
        open: Vec<String>,
        /// Cópia separada, quando a sessão não é na pasta do projeto.
        folder: Option<PathBuf>,
    }
    fn lab() -> Lab {
        let temp = Scratch::new();
        let path = temp.dir("Loja");
        let mut store = Store::default();
        store.add(path.clone()).unwrap();
        let board = Board::default()
            .create(&store.projects[0], "Vitrine", 10)
            .unwrap();
        let lab = Lab {
            temp,
            store,
            board,
            open: vec![],
            folder: None,
        };
        for agent in AGENTS {
            lab.record(agent, OLD);
        }
        lab.imported(OLD)
    }
    impl Lab {
        fn project(&self) -> &Project {
            &self.store.projects[0]
        }
        fn record(&self, agent: &str, id: &str) -> PathBuf {
            let path = self.folder.as_ref().unwrap_or(&self.project().path);
            let plain = |c: char| if c.is_ascii_alphanumeric() { c } else { '-' };
            let folder: String = path.to_string_lossy().chars().map(plain).collect();
            let day = |id| counts::day(counts::stamp(id).unwrap()).unwrap();
            let (dir, name) = match agent {
                "claude" => (format!(r".claude\projects\{folder}"), format!("{id}.jsonl")),
                "codex" => (
                    format!(r".codex\sessions\{}", day(id).display()),
                    format!("rollout-x-{id}.jsonl"),
                ),
                _ => (
                    format!(r".gemini\antigravity-cli\brain\{id}\.system_generated\logs"),
                    "transcript.jsonl".into(),
                ),
            };
            let file = self.temp.dir(&dir).join(name);
            let row = json!({"type":"session_meta","payload":{"id":id,"cwd":path}});
            fs::write(&file, format!("{row}\n")).unwrap();
            file
        }
        /// Como a biblioteca guarda o atalho de uma conversa.
        fn imported(mut self, id: &str) -> Self {
            let mut raw = json!(self.store);
            raw["chats"] = json!([{"uuid":id,"title":"Antiga","at":1,"project":self.project().id,"archived":false,"parent":null}]);
            self.store = serde_json::from_value(raw).unwrap();
            self
        }
        /// Põe a conversa na tarefa com a marca `direct` de quem já escolheu a original.
        fn chosen(&mut self, agent: &str, id: &str) -> u64 {
            let (board, link) = self
                .board
                .link(self.project(), agent, Some(id), false, runs::now())
                .unwrap();
            let p = self.store.projects[0].clone();
            self.board = board.reopen(&p, link, false, true, runs::now()).unwrap();
            link
        }
        fn ask(&self, agent: &str, cmd: Value) -> Result<Opening, String> {
            let agent = store::detect().into_iter().find(|a| a.id == agent).unwrap();
            let edit = cmd["edit"] == true;
            let args = if edit { agent.edit } else { agent.review };
            Place {
                store: &self.store,
                folder: self.folder.as_deref().unwrap_or(&self.project().path),
                copy: self.folder.as_ref().map(|_| 1),
                board: &self.board,
                profile: Some(self.temp.0.clone()),
                is_open: &|_, id| self.open.iter().any(|v| v == id),
                in_use: &|_| false,
            }
            .open(self.project(), &agent, &cmd, args.to_owned())
        }
        fn refused(&self, agent: &str, cmd: Value) -> String {
            match self.ask(agent, cmd.clone()) {
                Ok(o) => panic!("{agent} {cmd} abriu: {}", o.args),
                Err(e) => e,
            }
        }
    }

    #[test]
    fn a_conversation_of_a_copy_is_looked_up_in_the_copy() {
        for agent in ["claude", "codex"] {
            let mut lab = lab();
            let id = "0198b000-0000-7000-8000-00000000000c";
            lab.folder = Some(lab.temp.dir("copias/1/Loja"));
            lab.record(agent, id);
            let asked = lab.ask(agent, json!({"task":true,"edit":true})).unwrap();
            assert_eq!((asked.joins, asked.origin.copy), (true, Some(1)));
            let (board, link) = lab
                .board
                .add(lab.project(), agent, Some(id), true, 5, asked.origin)
                .unwrap();
            lab.board = board.born_here(id).unwrap();
            let again = lab.ask(agent, json!({"link":link})).unwrap();
            assert_eq!(again.original.as_deref(), Some(id));
            assert!(again.args.contains(id));
            // Na pasta do projeto a CLI não a encontraria. Nada abre no lugar.
            lab.folder = None;
            assert!(lab
                .refused(agent, json!({"link":link}))
                .contains("Não encontrei o registro"));
        }
    }
    #[test]
    fn library_never_opens_the_original() {
        let mut lab = lab();
        for edit in [false, true] {
            let e = lab.refused("claude", json!({"resume":OLD,"fork":false,"edit":edit}));
            assert_eq!(e, PROTECTED);
            assert_eq!(
                lab.refused("claude", json!({"resume":OLD,"edit":edit})),
                PROTECTED
            );
        }
        // Nem com a escolha antiga gravada na tarefa.
        lab.chosen("claude", OLD);
        lab.refused("claude", json!({"resume":OLD,"fork":false}));
        let copy = lab
            .ask("claude", json!({"resume":OLD,"fork":true}))
            .unwrap();
        assert!(copy
            .args
            .ends_with(&format!("--resume {OLD} --fork-session")));
        assert!(copy.original.is_none() && copy.watch.is_some());
    }
    #[test]
    fn task_line_never_opens_the_original_even_when_chosen_before() {
        for agent in AGENTS {
            for edit in [false, true] {
                let mut lab = lab();
                let link = lab.chosen(agent, OLD);
                let expected = if agent == "agy" { NO_COPY } else { PROTECTED };
                // Sem escolha, com a escolha pela original e com lixo no lugar dela.
                for cmd in [
                    json!({"link":link,"edit":edit}),
                    json!({"link":link,"edit":edit,"fork":false}),
                ] {
                    assert_eq!(lab.refused(agent, cmd), expected);
                }
                lab.refused(agent, json!({"link":link,"edit":edit,"fork":"não"}));
                lab.refused(agent, json!({"link":link,"edit":edit,"fork":null}));
            }
        }
    }
    #[test]
    fn antigravity_has_no_copy_so_it_stays_closed() {
        let mut lab = lab();
        let link = lab.chosen("agy", OLD);
        for fork in [true, false] {
            lab.refused("agy", json!({"link":link,"fork":fork}));
        }
        assert!(NO_COPY.contains("Antigravity"));
    }
    #[test]
    fn a_team_stage_never_carries_a_conversation() {
        let mut lab = lab();
        for agent in ["claude", "codex"] {
            let link = lab.chosen(agent, OLD);
            for cmd in [
                json!({"role":"lead","link":link}),
                json!({"role":"lead","link":link,"fork":false}),
                json!({"role":"lead","resume":OLD}),
                json!({"role":"lead","resume":OLD,"fork":false}),
                json!({"role":"lead","picker":true}),
            ] {
                lab.refused(agent, cmd);
            }
        }
    }
    #[test]
    fn cli_menus_open_only_as_a_copy() {
        let mut lab = lab();
        let claude = lab.ask("claude", json!({"picker":true})).unwrap();
        assert!(claude.args.ends_with(" --resume --fork-session"));
        let codex = lab.ask("codex", json!({"picker":true})).unwrap();
        assert!(codex.args.starts_with("fork -s read-only"));
        assert!(codex.copying && codex.original.is_none());
        lab.refused("agy", json!({"picker":true}));
        lab.refused("claude", json!({"picker":true,"resume":OLD}));
        lab.refused("claude", json!({"picker":true,"link":1}));
        // Linha do Codex sem número também cai no menu.
        let p = lab.store.projects[0].clone();
        let (board, link) = lab.board.link(&p, "codex", None, false, 5).unwrap();
        lab.board = board;
        let codex = lab.ask("codex", json!({"link":link})).unwrap();
        assert!(codex.args.starts_with("fork ") && codex.copying);
        // Sem a proteção, o menu volta a ser o de sempre.
        lab.store.open_originals = true;
        let args = |agent| lab.ask(agent, json!({"picker":true})).unwrap().args;
        assert!(args("codex").starts_with("resume "));
        assert!(args("claude").ends_with(" --resume"));
    }
    #[test]
    fn what_was_born_here_resumes_in_one_click() {
        let mut lab = lab();
        let p = lab.store.projects[0].clone();
        lab.board = lab.board.born_here(OLD).unwrap();
        for agent in AGENTS {
            let link = lab.chosen(agent, OLD);
            let out = lab.ask(agent, json!({"link":link})).unwrap();
            assert_eq!(out.original.as_deref(), Some(OLD));
        }
        let out = lab.ask("claude", json!({"resume":OLD,"fork":false}));
        assert_eq!(out.unwrap().original.as_deref(), Some(OLD));
        // Concluir a tarefa não faz esquecer que nasceu aqui.
        lab.board = lab.board.finish(&p).unwrap();
        assert!(lab
            .ask("claude", json!({"resume":OLD,"fork":false}))
            .is_ok());
    }
    #[test]
    fn without_a_record_to_compare_there_is_no_copy_and_no_original() {
        let mut lab = lab();
        let link = lab.chosen("codex", OLD);
        fs::remove_dir_all(lab.temp.0.join(".codex")).unwrap();
        lab.refused("codex", json!({"link":link,"fork":true}));
        fs::remove_dir_all(lab.temp.0.join(".claude")).unwrap();
        lab.refused("claude", json!({"resume":OLD,"fork":true}));
    }
    #[test]
    fn turning_it_off_brings_back_the_question() {
        let mut lab = lab();
        lab.store.open_originals = true;
        let p = lab.store.projects[0].clone();
        let (board, link) = lab
            .board
            .link(&p, "claude", Some(OLD), false, runs::now())
            .unwrap();
        lab.board = board;
        assert_eq!(
            lab.refused("claude", json!({"link":link})),
            crate::tasks::CHOOSE
        );
        let out = lab
            .ask("claude", json!({"link":link,"fork":false}))
            .unwrap();
        assert_eq!(out.original.as_deref(), Some(OLD));
    }
    #[test]
    fn the_last_gate_reads_the_real_command_line() {
        let gate = |agent, args: &str| gate(&Board::default(), agent, args);
        for (agent, args) in [
            ("claude", format!("--permission-mode plan --resume {OLD}")),
            ("claude", format!("--resume={OLD}")),
            ("claude", "--resume".into()),
            ("claude", "-r".into()),
            ("claude", "--continue".into()),
            ("claude", "-c".into()),
            ("claude", "--from-pr 1".into()),
            ("codex", format!("resume -s read-only {OLD}")),
            ("codex", "resume".into()),
            ("agy", format!("--mode plan --conversation {OLD}")),
            ("agy", "--continue".into()),
            ("agy", "-c".into()),
        ] {
            assert!(gate(agent, &args).is_err(), "{agent} {args}");
        }
        for (agent, args) in [
            ("claude", "--permission-mode plan".to_owned()),
            ("claude", format!("--resume {OLD} --fork-session")),
            ("codex", format!("fork -s read-only -c a=b {OLD}")),
            ("codex", "-s read-only -c resume=x".into()),
            ("agy", "--mode plan".into()),
        ] {
            assert_eq!(gate(agent, &args), Ok(()), "{agent} {args}");
        }
        let board = Board::default().born_here(OLD).unwrap();
        assert!(super::gate(&board, "claude", &format!("--resume {OLD}")).is_ok());
        assert!(super::gate(&board, "claude", "--resume").is_err());
    }
    #[test]
    fn a_touched_original_is_noticed_by_size_date_or_absence() {
        let lab = lab();
        let file = lab.record("claude", OLD);
        let seen = || Seen::of(file.clone()).unwrap();
        let first = seen();
        assert!(!first.changed());
        let when = fs::metadata(&file).unwrap().modified().unwrap();
        let date = |at| {
            let f = fs::File::options().write(true).open(&file).unwrap();
            f.set_modified(at).unwrap();
        };
        // Só a data.
        date(when + std::time::Duration::from_secs(5));
        assert!(first.changed());
        // Só o tamanho.
        let second = seen();
        fs::write(&file, b"outro tamanho").unwrap();
        date(when + std::time::Duration::from_secs(5));
        assert!(second.changed());
        let third = seen();
        fs::remove_file(&file).unwrap();
        assert!(third.changed());
        assert!(Seen::of(file).is_none());
    }
    #[test]
    fn a_copy_that_shows_an_old_number_is_not_a_copy() {
        let day = counts::stamp(OLD).unwrap();
        let other = "0198a000-0000-7000-8000-00000000000b";
        assert!(!is_new(Some(OLD), OLD, day), "número da própria original");
        assert!(is_new(Some(OLD), other, day));
        assert!(
            !is_new(None, other, day + 60_000),
            "mais velha que a abertura"
        );
        assert!(!is_new(None, "--last", day));
    }
    #[test]
    fn the_patrol_warns_while_the_copy_lives_and_then_stops() {
        use std::{sync::mpsc, sync::Arc, time::Duration};
        let lab = lab();
        let file = lab.record("claude", OLD);
        let (tx, rx) = mpsc::channel();
        let alive = Arc::new(());
        patrol(
            Seen::of(file.clone()).unwrap(),
            Arc::downgrade(&alive),
            Duration::from_millis(20),
            move || tx.send(()).is_ok(),
        );
        assert!(rx.recv_timeout(Duration::from_millis(150)).is_err());
        for text in ["um", "outro texto"] {
            fs::write(&file, text).unwrap();
            assert!(rx.recv_timeout(Duration::from_secs(5)).is_ok());
            while rx.recv_timeout(Duration::from_millis(100)).is_ok() {}
        }
        drop(alive);
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(5)),
            Err(mpsc::RecvTimeoutError::Disconnected)
        );
    }
}
