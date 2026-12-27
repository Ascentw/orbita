//! Uma tarefa por pasta, com as conversas das três IAs e quem responde por ela agora.
//!
//! Guarda só o nome digitado, datas e o identificador que cada CLI usa para retomar.
//! Nenhum texto de conversa ou de repasse entra aqui. O arquivo é próprio, como o das
//! IAs permitidas: uma versão que não o conhece também não o apaga.
use crate::{
    claude::uuid,
    counts, err,
    library::name as checked,
    policy,
    store::{crypt, key, patient, publish, Project, Store},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, fs, io::ErrorKind, path::Path};

const LINKS: usize = 24;
/// Quantas conversas nascidas aqui são lembradas. A mais antiga sai e passa a ser protegida.
const BORN: usize = 4096;
const NO_TASK: &str = "Este projeto não tem uma tarefa aberta.";
const NO_LINK: &str = "Essa conversa não está mais na tarefa.";
const BAD_ID: &str = "O identificador da conversa não é válido.";
const SAME: &str = "A cópia mostrou o número de outra conversa. A lista ficou como estava.";
pub const CHOOSE: &str = "Escolha como continuar a conversa.";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Link {
    pub id: u64,
    pub agent: String,
    /// Identificador da conversa na própria CLI. Sem ele não há retomada direta.
    pub native: Option<String>,
    pub edit: bool,
    pub opened: u64,
    /// Última vez que foi aberta pelo Órbita.
    pub at: u64,
    #[serde(flatten)]
    pub origin: Origin,
}
/// De onde veio a conversa. Um arquivo antigo não diz, e aí vale o lado seguro: é antiga.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Origin {
    /// Conversa de que esta é cópia, pelo número na própria CLI.
    #[serde(default)]
    pub from: Option<String>,
    /// Retoma com um clique: nasceu no Órbita ou a pessoa já escolheu continuar a original.
    /// Não separa os dois casos, então não libera uma original protegida. Isso é `Board::born`.
    #[serde(default)]
    pub direct: bool,
    /// Cópia separada em que a conversa aconteceu. A CLI a guarda por essa pasta.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy: Option<u64>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Task {
    pub title: String,
    pub created: u64,
    /// Conversa responsável. Zero quando ninguém foi escolhido.
    pub owner: u64,
    pub links: Vec<Link>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Board {
    next: u64,
    /// Pela pasta. O número do projeto pode ser reaproveitado.
    tasks: BTreeMap<String, Task>,
    /// Números das conversas que nasceram no Órbita, cópias inclusive. Uma versão anterior que
    /// regrave o arquivo perde a lista, e aí elas voltam a ser protegidas.
    #[serde(default)]
    born: Vec<String>,
    /// O arquivo existe e não abriu. Nada é gravado por cima dele.
    #[serde(skip)]
    broken: bool,
}
#[derive(Debug, PartialEq, Serialize)]
pub struct View<'a> {
    pub broken: bool,
    pub items: BTreeMap<u64, &'a Task>,
    /// Das conversas que a tela mostra, as que nasceram no Órbita.
    pub born: Vec<&'a str>,
}
impl Board {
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
                "Não foi possível ler as tarefas salvas. O arquivo ficou como está.".into(),
            );
        }
        Ok(())
    }
    /// Põe de lado um arquivo que não abre, para poder começar de novo sem apagá-lo.
    pub fn set_aside(&self, file: &Path) -> Result<Self, String> {
        if !self.broken {
            return Err("As tarefas estão legíveis. Nada foi mudado.".into());
        }
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;
        // MoveFileW nunca substitui um destino criado por outra instância.
        for i in 0..1000 {
            let backup = if i == 0 {
                file.with_extension("ilegivel")
            } else {
                file.with_extension(format!("ilegivel.{i}"))
            };
            let moved = patient(|| {
                if unsafe { MoveFileW(crate::wide(file).as_ptr(), crate::wide(&backup).as_ptr()) }
                    == 0
                {
                    Err(std::io::Error::last_os_error())
                } else {
                    Ok(())
                }
            });
            match moved {
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                other => return other.map(|_| Self::default()).map_err(err),
            }
        }
        Err("Não há nome livre para guardar as tarefas ilegíveis.".into())
    }
    pub fn view<'a>(&'a self, store: &'a Store) -> View<'a> {
        let task = |p: &Project| Some((p.id, self.get(p)?));
        let items: BTreeMap<_, _> = store.projects.iter().filter_map(task).collect();
        let links = items.values().flat_map(|t| &t.links);
        let shown = links
            .filter_map(|l| l.native.as_deref())
            .chain(store.chats.iter().map(|c| c.uuid.as_str()));
        let known: std::collections::HashSet<_> = self.born.iter().map(String::as_str).collect();
        let born = shown.filter(|id| known.contains(id) || self.proven(id));
        View {
            broken: self.broken,
            born: born.collect(),
            items,
        }
    }
    /// Nasceu no Órbita? Na dúvida, não: aí ela é tratada como original.
    pub fn born(&self, native: &str) -> bool {
        self.born.iter().any(|id| id == native) || self.proven(native)
    }
    /// Links de antes desta lista. Só vale o que tem prova: a cópia do Claude recebeu o número
    /// do Órbita, e o do Codex traz a hora em que a conversa nasceu. Aberta mais de uma vez, a
    /// do Codex pode ter sido escolhida no histórico, e aí não dá para distinguir.
    fn proven(&self, native: &str) -> bool {
        let mut links = self.tasks.values().flat_map(|t| &t.links);
        links.any(|l| {
            l.native.as_deref() == Some(native)
                && l.origin.direct
                && match l.agent.as_str() {
                    "claude" => l.origin.from.is_some(),
                    "codex" => l.at == l.opened && counts::made_since(native, l.opened),
                    _ => false,
                }
        })
    }
    pub fn born_here(&self, native: &str) -> Result<Self, String> {
        self.readable()?;
        if !uuid(native) {
            return Err(BAD_ID.into());
        }
        let mut board = self.clone();
        board.remember(native);
        Ok(board)
    }
    fn remember(&mut self, native: &str) {
        if self.born.iter().any(|id| id == native) {
            return;
        }
        self.born.push(native.to_owned());
        let extra = self.born.len().saturating_sub(BORN);
        self.born.drain(..extra);
    }
    /// A CLI mostrou uma conversa mais velha que a sessão: a pessoa trocou por dentro.
    pub fn doubt(&self, id: u64) -> Self {
        let mut board = self.clone();
        let mut links = board.tasks.values_mut().flat_map(|t| &mut t.links);
        if let Some(link) = links.find(|l| l.id == id) {
            link.origin.direct = false;
        }
        board
    }
    pub fn get(&self, p: &Project) -> Option<&Task> {
        self.tasks.get(&folder(p))
    }
    /// A conversa aberta por outro caminho, como a biblioteca, já está na tarefa?
    pub fn known(&self, p: &Project, agent: &str, native: &str) -> Option<u64> {
        let mut links = self.get(p)?.links.iter();
        Some(links.find(|l| l.is(agent, Some(native)))?.id)
    }
    pub fn holds(&self, p: &Project, id: u64) -> bool {
        self.get(p)
            .is_some_and(|t| t.links.iter().any(|l| l.id == id))
    }
    /// Um rascunho pode sobreviver à conclusão da tarefa ou à retirada da origem.
    pub fn check_source(&self, p: &Project, source: &serde_json::Value) -> Result<(), String> {
        if self.get(p).is_some_and(|t| {
            Some(t.created) == source["created"].as_u64()
                && source["link"].as_u64().is_some_and(|id| self.holds(p, id))
        }) {
            return Ok(());
        }
        Err("A tarefa ou a conversa de origem mudou. Confira o repasse de novo.".into())
    }
    /// Muda uma cópia. Quem chama grava antes de adotar.
    fn change<T>(
        &self,
        p: &Project,
        run: impl FnOnce(&mut Task) -> Result<T, String>,
    ) -> Result<(Self, T), String> {
        self.readable()?;
        let mut board = self.clone();
        let out = run(board.tasks.get_mut(&folder(p)).ok_or(NO_TASK)?)?;
        Ok((board, out))
    }
    pub fn create(&self, p: &Project, title: &str, at: u64) -> Result<Self, String> {
        self.readable()?;
        if self.get(p).is_some() {
            return Err("Este projeto já tem uma tarefa. Conclua antes de criar outra.".into());
        }
        let task = Task {
            title: checked(title)?,
            created: at,
            owner: 0,
            links: vec![],
        };
        let mut board = self.clone();
        board.tasks.insert(folder(p), task);
        Ok(board)
    }
    pub fn rename(&self, p: &Project, title: &str) -> Result<Self, String> {
        let title = checked(title)?;
        let (board, ()) = self.change(p, |task| {
            task.title = title;
            Ok(())
        })?;
        Ok(board)
    }
    /// Retira os vínculos. As conversas continuam nas CLIs.
    pub fn finish(&self, p: &Project) -> Result<Self, String> {
        self.readable()?;
        let mut board = self.clone();
        board.tasks.remove(&folder(p)).ok_or(NO_TASK)?;
        Ok(board)
    }
    /// Inclui uma conversa que já existia fora do Órbita.
    pub fn link(
        &self,
        p: &Project,
        agent: &str,
        native: Option<&str>,
        edit: bool,
        at: u64,
    ) -> Result<(Self, u64), String> {
        self.add(p, agent, native, edit, at, Origin::default())
    }
    /// Inclui uma conversa. A que já está na lista só ganha data e modo novos.
    pub fn add(
        &self,
        p: &Project,
        agent: &str,
        native: Option<&str>,
        edit: bool,
        at: u64,
        origin: Origin,
    ) -> Result<(Self, u64), String> {
        policy::name(agent).ok_or("Agente inválido.")?;
        let from = origin.from.as_deref();
        if [native, from].into_iter().flatten().any(|id| !uuid(id)) {
            return Err(BAD_ID.into());
        }
        if from.is_some() && from == native {
            return Err(SAME.into());
        }
        let id = self.next + 1;
        let (mut board, used) = self.change(p, |task| {
            let known = |l: &&mut Link| native.is_some() && l.is(agent, native);
            if let Some(link) = task.links.iter_mut().find(known) {
                (link.edit, link.at) = (edit, at);
                link.origin.direct |= origin.direct;
                return Ok(link.id);
            }
            if task.links.len() >= LINKS {
                return Err(format!(
                    "A tarefa já reúne {LINKS} conversas. Retire uma para incluir outra."
                ));
            }
            // Só a primeira assume sozinha, e nunca uma cópia. Depois, trocar é sempre uma escolha.
            if task.links.is_empty() && origin.from.is_none() {
                task.owner = id;
            }
            task.links.push(Link {
                id,
                agent: agent.to_owned(),
                native: native.map(str::to_owned),
                edit,
                opened: at,
                at,
                origin,
            });
            Ok(id)
        })?;
        board.next = board.next.max(used);
        Ok((board, used))
    }
    /// A mesma conversa foi aberta de novo. No histórico da CLI a pessoa pode escolher uma
    /// conversa antiga, então `direct` volta a ser falso.
    pub fn reopen(
        &self,
        p: &Project,
        id: u64,
        edit: bool,
        direct: bool,
        at: u64,
    ) -> Result<Self, String> {
        let (board, ()) = self.change(p, |task| {
            let link = task.links.iter_mut().find(|l| l.id == id).ok_or(NO_LINK)?;
            (link.edit, link.at, link.origin.direct) = (edit, at, direct);
            Ok(())
        })?;
        Ok(board)
    }
    /// Falta gravar o número desta conversa. A CLI pode dizer qual é enquanto o vínculo ainda
    /// está indo para o disco. O que vale para retomar é o gravado, não o ouvido.
    pub fn owes(&self, id: u64, heard: Option<&str>) -> bool {
        let mut links = self.tasks.values().flat_map(|t| &t.links);
        heard.is_none() || links.any(|l| l.id == id && l.native.is_none())
    }
    /// A CLI informou o identificador depois de aberta. Se outra linha já tinha o mesmo,
    /// fica a da sessão atual, com a data de abertura e a responsabilidade da antiga.
    pub fn identify(&self, id: u64, native: &str) -> Result<Self, String> {
        self.readable()?;
        if !uuid(native) {
            return Err(BAD_ID.into());
        }
        let mut board = self.clone();
        let has = |task: &&mut Task| task.links.iter().any(|l| l.id == id);
        let task = board.tasks.values_mut().find(has).ok_or(NO_LINK)?;
        let new = task.links.iter().position(|l| l.id == id).ok_or(NO_LINK)?;
        match task.links[new].native.as_deref() {
            Some(old) if old == native => return Ok(board),
            Some(_) => return Err("A CLI trocou de conversa. A tarefa manteve a primeira.".into()),
            None => task.links[new].native = Some(native.to_owned()),
        }
        let agent = task.links[new].agent.clone();
        // Uma cópia nunca toma o lugar da original nem de outra linha.
        let copy = task.links[new].origin.from.clone();
        if copy.as_deref() == Some(native) {
            return Err(SAME.into());
        }
        // Número mais velho que a abertura: a pessoa trocou para uma conversa antiga na CLI.
        if agent == "codex" && !counts::made_since(native, task.links[new].opened) {
            task.links[new].origin.direct = false;
        }
        // Sem número até agora, `direct` só pode querer dizer que a sessão é nova ou é cópia.
        let mut fresh = task.links[new].origin.direct;
        let twin = |l: &Link| l.id != id && l.is(&agent, Some(native));
        if let Some(old) = task.links.iter().position(twin) {
            if copy.is_some() {
                return Err(SAME.into());
            }
            fresh = false;
            let old = task.links.remove(old);
            if task.owner == old.id {
                task.owner = id;
            }
            if let Some(link) = task.links.iter_mut().find(|l| l.id == id) {
                (link.opened, link.origin) = (old.opened, old.origin);
            }
        }
        if fresh {
            board.remember(native);
        }
        Ok(board)
    }
    pub fn assign(&self, p: &Project, id: u64) -> Result<Self, String> {
        let (board, ()) = self.change(p, |task| {
            task.links.iter().find(|l| l.id == id).ok_or(NO_LINK)?;
            task.owner = id;
            Ok(())
        })?;
        Ok(board)
    }
    /// Se era a responsável, a tarefa fica sem ninguém. Promover outra seria um palpite.
    pub fn unlink(&self, p: &Project, id: u64) -> Result<Self, String> {
        let (board, ()) = self.change(p, |task| {
            let i = task.links.iter().position(|l| l.id == id).ok_or(NO_LINK)?;
            task.links.remove(i);
            if task.owner == id {
                task.owner = 0;
            }
            Ok(())
        })?;
        Ok(board)
    }
}
impl Link {
    fn is(&self, agent: &str, native: Option<&str>) -> bool {
        self.agent == agent && self.native.as_deref() == native
    }
}
/// Argumentos para a própria CLI reabrir a conversa, sem escolher a mais recente.
pub fn resume_args(agent: &str, args: &str, id: &str) -> Result<String, String> {
    if !uuid(id) {
        return Err(BAD_ID.into());
    }
    Ok(match agent {
        "claude" => format!("{args} --resume {id}"),
        "codex" => format!("resume {args} {id}"),
        "agy" => format!("{args} --conversation {id}"),
        _ => return Err("Agente inválido.".into()),
    })
}
/// Argumentos para a própria CLI abrir uma conversa nova com o contexto desta. Conferidos em
/// `claude --help` 2.1.356 e `codex fork --help` 0.177.4. O `agy --help` 1.6.2 não tem equivalente.
pub fn copy_args(agent: &str, args: &str, id: &str) -> Result<String, String> {
    if !uuid(id) {
        return Err(BAD_ID.into());
    }
    Ok(match agent {
        "claude" => format!("{args} --resume {id} --fork-session"),
        "codex" => format!("fork {args} {id}"),
        "agy" => return Err("O Antigravity não tem comando para abrir uma cópia.".into()),
        _ => return Err("Agente inválido.".into()),
    })
}
/// O pedido fala em cópia ou original? Só vale para uma conversa já escolhida, fora do
/// histórico da CLI e de uma etapa da equipe.
pub fn choice(cmd: &Value) -> Result<Option<bool>, String> {
    let Some(fork) = cmd.get("fork") else {
        return Ok(None);
    };
    let fork = fork.as_bool().ok_or(CHOOSE)?;
    let chosen = cmd.get("link").is_some() != cmd.get("resume").is_some();
    if !chosen || cmd["picker"] == true || cmd.get("role").is_some() {
        return Err(
            "Escolha uma conversa para copiar, fora do histórico da CLI e de uma etapa.".into(),
        );
    }
    Ok(Some(fork))
}
fn folder(p: &Project) -> String {
    key(&p.path).to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Scratch;
    use std::path::PathBuf;

    const A: &str = "0198a000-0000-7000-8000-00000000000a";
    const B: &str = "0198a000-0000-7000-8000-00000000000b";
    fn project(id: u64, path: &str) -> Project {
        Project::new(id, PathBuf::from(path), 0)
    }
    fn shop() -> Project {
        project(1, r"D:\Exemplo\Loja")
    }
    fn started() -> Board {
        Board::default()
            .create(&shop(), "  Filtros do portal ", 10)
            .unwrap()
    }
    /// Claude, Codex e Antigravity na mesma tarefa.
    fn full() -> (Board, [u64; 3]) {
        let mut board = started();
        let mut ids = [0; 3];
        for (i, agent) in ["claude", "codex", "agy"].into_iter().enumerate() {
            (board, ids[i]) = board
                .link(&shop(), agent, None, false, 20 + i as u64)
                .unwrap();
        }
        (board, ids)
    }
    fn agents(board: &Board) -> Vec<&str> {
        let task = board.get(&shop()).unwrap();
        task.links.iter().map(|l| l.agent.as_str()).collect()
    }

    #[test]
    fn one_task_per_folder_with_a_checked_name() {
        let board = started();
        let task = board.get(&shop()).unwrap();
        assert_eq!(
            (task.title.as_str(), task.created, task.owner),
            ("Filtros do portal", 10, 0)
        );
        assert!(board.create(&shop(), "Outra", 11).is_err());
        for bad in ["", "   ", "a\nb", &"x".repeat(66)] {
            assert!(Board::default().create(&shop(), bad, 1).is_err(), "{bad:?}");
            assert!(board.rename(&shop(), bad).is_err());
        }
        let renamed = board.rename(&shop(), "Busca").unwrap();
        assert_eq!(renamed.get(&shop()).unwrap().title, "Busca");
        assert!(board
            .rename(&project(2, r"D:\Exemplo\Agenda"), "Busca")
            .is_err());
    }
    #[test]
    fn follows_the_folder_and_not_the_reused_number() {
        let (board, _) = full();
        assert!(board.get(&project(1, r"D:\Exemplo\Agenda")).is_none());
        assert!(board.get(&project(9, r"d:\exemplo\LOJA")).is_some());
        let mut store = Store::default();
        store.projects = vec![
            project(9, r"D:\Exemplo\Loja"),
            project(1, r"D:\Exemplo\Agenda"),
        ];
        let view = board.view(&store);
        assert_eq!(view.items.keys().copied().collect::<Vec<_>>(), [9]);
    }
    #[test]
    fn first_conversation_answers_and_only_an_explicit_choice_changes_it() {
        let (board, [claude, codex, agy]) = full();
        assert_eq!(agents(&board), ["claude", "codex", "agy"]);
        assert_eq!(board.get(&shop()).unwrap().owner, claude);
        let board = board.assign(&shop(), codex).unwrap();
        assert_eq!(board.get(&shop()).unwrap().owner, codex);
        assert_eq!(agents(&board).len(), 3, "trocar não perde conversa");
        assert!(board.assign(&shop(), 999).is_err());
        assert!(board
            .assign(&project(2, r"D:\Exemplo\Agenda"), agy)
            .is_err());
    }
    #[test]
    fn removing_the_responsible_never_promotes_another_in_silence() {
        let (board, [claude, codex, _]) = full();
        let board = board.unlink(&shop(), claude).unwrap();
        assert_eq!(
            (board.get(&shop()).unwrap().owner, agents(&board)),
            (0, vec!["codex", "agy"])
        );
        assert!(board.unlink(&shop(), claude).is_err());
        let kept = board.assign(&shop(), codex).unwrap();
        let (kept, again) = kept.link(&shop(), "claude", None, true, 40).unwrap();
        assert!(
            again > codex && again != claude,
            "número nunca é reaproveitado"
        );
        assert_eq!(kept.get(&shop()).unwrap().owner, codex);
    }
    #[test]
    fn handoff_requires_the_original_task_and_link() {
        let (board, [link, ..]) = full();
        let p = shop();
        let source = serde_json::json!({"link":link, "created":board.get(&p).unwrap().created});
        assert!(board.check_source(&p, &source).is_ok());
        assert!(board
            .unlink(&p, link)
            .unwrap()
            .check_source(&p, &source)
            .is_err());
        let new = board.finish(&p).unwrap().create(&p, "Outra", 90).unwrap();
        assert!(new.check_source(&p, &source).is_err());
    }
    #[test]
    fn same_native_conversation_is_never_listed_twice() {
        let (board, [_, codex, _]) = full();
        let board = board.identify(codex, A).unwrap();
        // Reaberta: a mesma linha, com a data e o modo novos.
        let (board, same) = board.link(&shop(), "codex", Some(A), true, 50).unwrap();
        let link = board
            .get(&shop())
            .unwrap()
            .links
            .iter()
            .find(|l| l.id == same)
            .unwrap();
        assert_eq!(
            (same, link.at, link.opened, link.edit),
            (codex, 50, 21, true)
        );
        assert_eq!(agents(&board).len(), 3);
        // Descoberta depois de aberta: a linha nova fica, com a data e o papel da antiga.
        let board = board.assign(&shop(), codex).unwrap();
        let (board, late) = board.link(&shop(), "codex", None, false, 60).unwrap();
        let board = board.identify(late, A).unwrap();
        let task = board.get(&shop()).unwrap();
        assert_eq!((task.owner, task.links.len()), (late, 3));
        assert_eq!(task.links.iter().find(|l| l.id == late).unwrap().opened, 21);
        // O mesmo número em outra IA é outra conversa.
        let (board, _) = board.link(&shop(), "claude", Some(A), false, 70).unwrap();
        assert_eq!(agents(&board).len(), 4);
    }
    #[test]
    fn a_number_heard_before_the_link_was_saved_still_has_to_be_kept() {
        let (board, [_, codex, agy]) = full();
        assert!(board.owes(agy, None), "a CLI ainda não disse");
        assert!(board.owes(agy, Some(A)), "disse cedo, e o vínculo ficou sem número");
        let board = board.identify(agy, A).unwrap();
        assert!(!board.owes(agy, Some(A)));
        assert!(board.owes(codex, Some(B)), "cada vínculo responde por si");
        assert!(!board.owes(999, Some(A)), "vínculo que não existe não prende a sessão");
    }
    #[test]
    fn a_conversation_is_recognized_by_agent_folder_and_number() {
        let (board, [claude, codex, _]) = full();
        assert_eq!(board.known(&shop(), "claude", A), None);
        let board = board.identify(claude, A).unwrap();
        assert_eq!(board.known(&shop(), "claude", A), Some(claude));
        assert_eq!(board.known(&shop(), "codex", A), None);
        assert_eq!(board.known(&shop(), "claude", B), None);
        assert!(board.holds(&shop(), codex));
        assert!(!board.unlink(&shop(), codex).unwrap().holds(&shop(), codex));
        assert!(!Board::default().holds(&shop(), codex));
    }
    #[test]
    fn reopening_only_updates_that_conversation() {
        let (board, [claude, codex, _]) = full();
        let again = board.reopen(&shop(), codex, true, true, 80).unwrap();
        let task = again.get(&shop()).unwrap();
        assert_eq!((task.owner, task.links.len()), (claude, 3));
        let link = &task.links[1];
        assert_eq!(
            (link.id, link.edit, link.opened, link.at),
            (codex, true, 21, 80)
        );
        assert_eq!(task.links[0], board.get(&shop()).unwrap().links[0]);
        assert!(board.reopen(&shop(), 999, false, true, 80).is_err());
    }
    #[test]
    fn identity_is_checked_and_a_later_switch_keeps_the_first() {
        let (board, [_, codex, _]) = full();
        for bad in ["", "abc", "../../x", &A.replace('a', "g")] {
            assert!(board.identify(codex, bad).is_err());
            assert!(board.link(&shop(), "codex", Some(bad), false, 1).is_err());
        }
        assert!(board.identify(999, A).is_err());
        assert!(board.link(&shop(), "outra", None, false, 1).is_err());
        let board = board.identify(codex, A).unwrap();
        assert_eq!(board.identify(codex, A).unwrap(), board);
        assert!(board.identify(codex, B).is_err());
    }
    #[test]
    fn list_is_bounded_and_finishing_only_touches_that_folder() {
        let other = project(2, r"D:\Exemplo\Agenda");
        let mut board = started().create(&other, "Lembretes", 12).unwrap();
        for i in 0..LINKS {
            board = board
                .link(&shop(), "claude", None, false, i as u64)
                .unwrap()
                .0;
        }
        assert!(board.link(&shop(), "claude", None, false, 99).is_err());
        let board = board.finish(&shop()).unwrap();
        assert!(board.get(&shop()).is_none() && board.get(&other).is_some());
        assert!(board.finish(&shop()).is_err());
        assert!(board.link(&shop(), "claude", None, false, 99).is_err());
    }
    #[test]
    fn survives_reopening_protected_and_without_conversation_text() {
        let temp = Scratch::new();
        let file = temp.0.join("tarefas-v1.dat");
        assert_eq!(Board::open(&file), Board::default());
        let (board, [claude, ..]) = full();
        let board = board.identify(claude, A).unwrap();
        board.save(&file).unwrap();
        assert_eq!(Board::open(&file), board);
        let raw = fs::read(&file).unwrap();
        let has = |s: &str| raw.windows(s.len()).any(|w| w == s.as_bytes());
        assert!(!has("Filtros") && !has(A) && !has("Loja"));
    }
    #[test]
    fn unreadable_file_is_kept_until_someone_asks() {
        let temp = Scratch::new();
        let file = temp.0.join("tarefas-v1.dat");
        fs::write(&file, b"estragado").unwrap();
        let board = Board::open(&file);
        assert!(board.view(&Store::default()).broken);
        assert!(board.save(&file).is_err());
        assert!(board.create(&shop(), "Busca", 1).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"estragado");
        let fresh = board.set_aside(&file).unwrap();
        assert_eq!(fresh, Board::default());
        assert!(!file.exists());
        assert_eq!(
            fs::read(temp.0.join("tarefas-v1.ilegivel")).unwrap(),
            b"estragado"
        );
        fs::write(&file, b"segundo").unwrap();
        Board::open(&file).set_aside(&file).unwrap();
        assert_eq!(
            fs::read(file.with_extension("ilegivel.1")).unwrap(),
            b"segundo"
        );
        assert_eq!(
            fs::read(file.with_extension("ilegivel")).unwrap(),
            b"estragado"
        );
        fresh
            .create(&shop(), "Busca", 1)
            .unwrap()
            .save(&file)
            .unwrap();
        // Um arquivo bom nunca é posto de lado.
        assert!(Board::open(&file).set_aside(&file).is_err());
        assert!(file.exists());
    }
    fn copy_of(id: &str) -> Origin {
        Origin {
            from: Some(id.into()),
            direct: true,
            copy: None,
        }
    }
    fn link_of(board: &Board, id: u64) -> Link {
        let task = board.get(&shop()).unwrap();
        task.links.iter().find(|l| l.id == id).unwrap().clone()
    }
    #[test]
    fn a_copy_is_a_new_line_and_the_original_stays_as_it_was() {
        let (board, [_, codex, _]) = full();
        let board = board.identify(codex, A).unwrap();
        let board = board.assign(&shop(), codex).unwrap();
        let before = link_of(&board, codex);
        let (board, copy) = board
            .add(&shop(), "codex", None, false, 90, copy_of(A))
            .unwrap();
        // Se a tela da CLI mostrar o número da original, nada é trocado.
        assert!(board.identify(copy, A).is_err());
        let board = board.identify(copy, B).unwrap();
        assert_eq!(link_of(&board, codex), before);
        assert_eq!(board.get(&shop()).unwrap().owner, codex);
        let new = link_of(&board, copy);
        assert_eq!(
            (new.native.as_deref(), new.origin),
            (Some(B), copy_of(A)),
            "a cópia guarda o número dela e de onde veio"
        );
        assert_eq!(agents(&board).len(), 4);
        // Nem o número de uma terceira conversa da lista.
        let (board, other) = board
            .add(&shop(), "codex", None, false, 91, copy_of(A))
            .unwrap();
        assert!(board.identify(other, B).is_err());
        assert!(board
            .add(&shop(), "claude", Some(A), false, 1, copy_of(A))
            .is_err());
        assert!(board
            .add(&shop(), "claude", None, false, 1, copy_of("--last"))
            .is_err());
    }
    #[test]
    fn a_copy_never_becomes_responsible_by_itself() {
        let (board, copy) = started()
            .add(&shop(), "claude", Some(B), false, 20, copy_of(A))
            .unwrap();
        assert_eq!(board.get(&shop()).unwrap().owner, 0);
        let board = board.assign(&shop(), copy).unwrap();
        assert_eq!(board.get(&shop()).unwrap().owner, copy);
    }
    #[test]
    fn only_what_was_born_here_or_already_chosen_resumes_in_one_click() {
        let born = || Origin {
            from: None,
            direct: true,
            copy: None,
        };
        let (board, old) = started()
            .link(&shop(), "claude", Some(A), false, 1)
            .unwrap();
        assert!(!link_of(&board, old).origin.direct);
        let board = board.reopen(&shop(), old, false, true, 2).unwrap();
        assert!(link_of(&board, old).origin.direct);
        // Incluir de novo pela biblioteca não desfaz a escolha.
        let (board, _) = board.link(&shop(), "claude", Some(A), false, 3).unwrap();
        assert!(link_of(&board, old).origin.direct);

        // Sessão nova em que a pessoa trocou para uma conversa antiga dentro do Codex.
        let day = counts::stamp(A).unwrap();
        for (opened, direct) in [(day, true), (day + 60_000, false)] {
            let (board, id) = started()
                .add(&shop(), "codex", None, false, opened, born())
                .unwrap();
            let board = board.identify(id, A).unwrap();
            assert_eq!(link_of(&board, id).origin.direct, direct);
        }
        // Se essa conversa já estava na lista, vale o que se sabia dela.
        let (board, _) = started().link(&shop(), "agy", Some(A), false, 1).unwrap();
        let (board, late) = board.add(&shop(), "agy", None, false, 5, born()).unwrap();
        let board = board.identify(late, A).unwrap();
        assert!(!link_of(&board, late).origin.direct);
    }
    #[test]
    fn a_choice_made_before_is_not_the_same_as_being_born_here() {
        let now = counts::stamp(A).unwrap();
        let direct = || Origin {
            from: None,
            direct: true,
            copy: None,
        };
        // Sessão nova: quando a CLI diz o número, ele entra na lista do que nasceu aqui.
        let (board, id) = started()
            .add(&shop(), "agy", None, false, 5, direct())
            .unwrap();
        assert!(!board.born(A));
        let board = board.identify(id, A).unwrap();
        assert!(board.born(A) && !board.born(B));
        // Tirar da tarefa e concluir não apagam isso.
        let board = board.unlink(&shop(), id).unwrap().finish(&shop()).unwrap();
        assert!(board.born(A));

        // Conversa antiga em que a pessoa escolheu retomar direto: continua antiga.
        for agent in ["claude", "codex", "agy"] {
            let late = now + 60_000;
            let (board, old) = started()
                .link(&shop(), agent, Some(A), false, late)
                .unwrap();
            let board = board.reopen(&shop(), old, false, true, late).unwrap();
            assert!(
                link_of(&board, old).origin.direct && !board.born(A),
                "{agent}"
            );
            let (board, _) = board
                .add(&shop(), agent, Some(A), false, late, direct())
                .unwrap();
            assert!(!board.born(A), "{agent}");
        }
        // No Codex, a pessoa trocou para uma antiga dentro da sessão nova.
        let (board, id) = started()
            .add(&shop(), "codex", None, false, now + 60_000, direct())
            .unwrap();
        assert!(!board.identify(id, A).unwrap().born(A));
    }
    #[test]
    fn links_saved_before_say_so_only_when_there_is_proof() {
        let saved = |agent: &str, opened, from: Option<&str>, direct, again| {
            let link = Link {
                id: 1,
                agent: agent.into(),
                native: Some(A.into()),
                edit: false,
                opened,
                at: opened + again,
                origin: Origin {
                    from: from.map(str::to_owned),
                    direct,
                    copy: None,
                },
            };
            let mut board = started();
            board.tasks.get_mut(&folder(&shop())).unwrap().links = vec![link];
            board.born(A)
        };
        let now = counts::stamp(A).unwrap();
        // Cópia do Claude: o número foi o Órbita que deu.
        assert!(saved("claude", now, Some(B), true, 9));
        // No Codex o próprio número diz quando a conversa nasceu.
        assert!(saved("codex", now, None, true, 0) && saved("codex", now, Some(B), true, 0));
        assert!(!saved("codex", now + 60_000, None, true, 0));
        assert!(!saved("codex", now + 60_000, Some(B), true, 0));
        // O resto não dá para distinguir.
        assert!(
            !saved("codex", now, None, true, 9),
            "pode ter sido escolhida depois"
        );
        assert!(!saved("claude", now, None, true, 0) && !saved("agy", now, None, true, 0));
        assert!(!saved("agy", now, Some(B), true, 0));
        assert!(!saved("claude", now, Some(B), false, 0) && !saved("codex", now, None, false, 0));
    }
    #[test]
    fn the_list_of_what_was_born_here_is_saved_bounded_and_optional() {
        let temp = Scratch::new();
        let file = temp.0.join("tarefas-v1.dat");
        let board = Board::default().born_here(A).unwrap();
        assert_eq!(board.born_here(A).unwrap(), board, "sem repetir");
        assert!(board.born_here("--last").is_err());
        board.save(&file).unwrap();
        assert!(Board::open(&file).born(A));
        let mut many = board;
        for n in 0..BORN {
            many = many
                .born_here(&format!("0198a000-0000-7000-8000-{n:012}"))
                .unwrap();
        }
        assert!(
            many.born.len() == BORN && !many.born(A),
            "sai a mais antiga"
        );
        // A tela só recebe as que ela mostra.
        let mut store = Store::default();
        store.projects = vec![shop()];
        assert!(many.view(&store).born.is_empty());
        let (board, id) = started()
            .add(
                &shop(),
                "agy",
                None,
                false,
                5,
                Origin {
                    from: None,
                    direct: true,
                    copy: None,
                },
            )
            .unwrap();
        let board = board.identify(id, A).unwrap();
        assert_eq!(board.view(&store).born, [A]);
    }
    #[test]
    fn a_file_from_before_the_copies_still_opens_and_counts_as_old() {
        let temp = Scratch::new();
        let file = temp.0.join("tarefas-v1.dat");
        let (board, _) = started().link(&shop(), "codex", Some(A), true, 5).unwrap();
        let mut old = serde_json::to_value(&board).unwrap();
        for task in old["tasks"].as_object_mut().unwrap().values_mut() {
            let link = task["links"][0].as_object_mut().unwrap();
            assert!(link.remove("from").is_some() && link.remove("direct").is_some());
        }
        let bytes = crypt(&mut serde_json::to_vec(&old).unwrap(), true).unwrap();
        fs::write(&file, bytes).unwrap();
        assert_eq!(Board::open(&file), board);
    }
    #[test]
    fn each_cli_copies_the_exact_conversation_or_refuses() {
        let args = |agent| copy_args(agent, "-x plan", A);
        assert_eq!(
            args("claude").unwrap(),
            format!("-x plan --resume {A} --fork-session")
        );
        assert_eq!(args("codex").unwrap(), format!("fork -x plan {A}"));
        assert!(args("agy").unwrap_err().contains("Antigravity"));
        assert!(args("outra").is_err());
        for bad in ["", "--last", &format!("{A} --yolo")] {
            assert!(copy_args("codex", "", bad).is_err());
            assert!(copy_args("claude", "", bad).is_err());
        }
    }
    #[test]
    fn copying_needs_one_chosen_conversation() {
        use serde_json::json;
        assert_eq!(choice(&json!({"edit":true})), Ok(None));
        assert_eq!(
            choice(&json!({"link":1,"fork":true,"edit":true})),
            Ok(Some(true))
        );
        assert_eq!(choice(&json!({"resume":A,"fork":false})), Ok(Some(false)));
        for bad in [
            json!({"fork":true}),
            json!({"fork":"sim","link":1}),
            json!({"fork":null,"link":1}),
            json!({"fork":true,"link":1,"resume":A}),
            json!({"fork":true,"link":1,"picker":true}),
            json!({"fork":true,"resume":A,"role":"lead"}),
            json!({"fork":true,"picker":true}),
        ] {
            assert!(choice(&bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn each_cli_reopens_the_exact_conversation() {
        let args = |agent| resume_args(agent, "-x plan", A).unwrap();
        assert_eq!(args("claude"), format!("-x plan --resume {A}"));
        assert_eq!(args("codex"), format!("resume -x plan {A}"));
        assert_eq!(args("agy"), format!("-x plan --conversation {A}"));
        // Edição no Antigravity não tem argumento de modo.
        assert_eq!(
            resume_args("agy", "", A).unwrap(),
            format!(" --conversation {A}")
        );
        assert!(resume_args("outra", "", A).is_err());
        for bad in ["", "--last", &format!("{A} --yolo")] {
            assert!(resume_args("codex", "", bad).is_err());
        }
    }
}
