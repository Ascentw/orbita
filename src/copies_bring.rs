//! Trazer para o projeto o que a IA fez na cópia: tudo ou nada, sem gravar versão nem trocar de
//! ramo. Os originais saem para uma pasta dentro do `.git`, no mesmo disco, e só são apagados
//! depois que tudo entrou. Um diário permite desfazer até se o app cair no meio.
use crate::{
    changes::clean,
    copies::{calm, contents, differs, drop_file, print, seal, through_link, wipe, Copy, Git, Print},
    store::{patient, publish},
    wide,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::MoveFileW;

const DIARY: &str = "diario.json";
pub const STUCK: &str = "Uma troca anterior não terminou de voltar. Confira a pasta .git\\orbita-troca do projeto antes de continuar.";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Op {
    pub name: String,
    /// Como o arquivo está no projeto e como vai ficar.
    pub old: Print,
    pub new: Print,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Clash {
    pub name: String,
    pub why: &'static str,
}
#[derive(Clone, Debug, Default)]
pub struct Plan {
    pub ops: Vec<Op>,
    pub clash: Vec<Clash>,
    /// Já está igual no projeto. Conta como trazido.
    pub same: Vec<(String, Print)>,
    /// Existe na cópia e não vai junto.
    pub left: Vec<String>,
    pub token: String,
}
impl Plan {
    pub fn view(&self) -> serde_json::Value {
        let files: Vec<_> = self.ops.iter().map(|op| {
            let kind = match (&op.old, &op.new) {
                (None, _) => "new",
                (_, None) => "gone",
                _ => "changed",
            };
            serde_json::json!({"name":clean(&op.name),"state":kind})
        }).collect();
        let clash: Vec<_> = self.clash.iter().map(|c| Clash { name: clean(&c.name), why: c.why }).collect();
        let left: Vec<_> = self.left.iter().map(|n| clean(n)).collect();
        serde_json::json!({"files":files,"clash":clash,"left":left,"token":self.token})
    }
}

/// O que entraria no projeto agora, e o que impede. Não escreve no projeto.
pub fn plan(copy: &Copy) -> Result<Plan, String> {
    copy.check()?;
    let git = Git::open(&copy.project)?;
    calm(&git)?;
    if room(&copy.project).exists() {
        return Err(STUCK.into());
    }
    let inside = contents(&git, copy)?;
    // Os nomes em que o projeto já não é a versão de partida: gravado, mexido ou preparado.
    let mut moved: HashSet<_> = differs(&git, &copy.base, &copy.holder().join("indice-projeto"))?.into_iter().collect();
    let staged = git.text(&["diff", "--cached", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", &copy.base, "--"], None)?;
    let staged: HashSet<_> = staged.split_terminator('\0').collect();
    let known: HashSet<_> = inside.known.iter().map(String::as_str).collect();

    let mut out = Plan { left: inside.odd.into_iter().chain(inside.ignored).collect(), ..Default::default() };
    let mut names: Vec<_> = inside.changed.keys().chain(copy.brought.keys()).collect();
    names.sort_unstable();
    names.dedup();
    for name in names {
        let new = match inside.changed.get(name) {
            Some(new) => new.clone(),
            // Foi trazido antes e agora voltou ao que era na cópia.
            None => print(&copy.folder.join(name))?,
        };
        let earlier = copy.brought.get(name);
        if earlier == Some(&new) {
            continue;
        }
        let mut stop = |why| out.clash.push(Clash { name: name.clone(), why });
        let dest = copy.project.join(name);
        if through_link(&copy.project, name) {
            stop("passa por um atalho no projeto");
            continue;
        }
        if dest.is_dir() {
            stop("é uma pasta no projeto");
            continue;
        }
        let old = print(&dest)?;
        if old == new {
            out.same.push((name.clone(), new));
            continue;
        }
        let expected = match earlier {
            Some(earlier) => old == *earlier,
            None if known.contains(name.as_str()) => !moved.remove(name),
            None => old.is_none(),
        };
        if !expected {
            stop(if known.contains(name.as_str()) || earlier.is_some() { "também mudou no projeto" } else { "já existe no projeto" });
        } else if staged.contains(name.as_str()) {
            stop("está preparado para gravar no Git do projeto");
        } else {
            out.ops.push(Op { name: name.clone(), old, new });
        }
    }
    // Apagar primeiro abre lugar para uma pasta com o nome de um arquivo que saiu.
    out.ops.sort_by_key(|op| op.new.is_some());
    let none = String::from("-");
    out.token = seal(out.ops.iter().flat_map(|op| [&op.name, op.old.as_ref().unwrap_or(&none), op.new.as_ref().unwrap_or(&none)]).map(String::as_str));
    Ok(out)
}

/// Aplica exatamente o que a pessoa viu. Devolve o que passa a contar como trazido.
pub fn bring(copy: &Copy, token: &str) -> Result<Vec<(String, Print)>, String> {
    let plan = plan(copy)?;
    if let Some(c) = plan.clash.first() {
        return Err(format!("Nada foi trazido. {} {}.", clean(&c.name), c.why));
    }
    if plan.token != token {
        return Err("A cópia ou o projeto mudou depois da conferência. Nada foi trazido. Confira de novo.".into());
    }
    if !plan.ops.is_empty() {
        apply(copy, &plan.ops)?;
    }
    Ok(plan.ops.into_iter().map(|op| (op.name, op.new)).chain(plan.same).collect())
}

/// Fica dentro do `.git` por ser o mesmo disco e não aparecer para ninguém que lê o projeto.
fn room(project: &Path) -> PathBuf {
    project.join(".git").join("orbita-troca")
}
#[derive(Serialize, Deserialize)]
struct Diary {
    ops: Vec<Op>,
    /// Pastas que esta troca cria, da mais rasa para a mais funda.
    dirs: Vec<String>,
}
fn apply(copy: &Copy, ops: &[Op]) -> Result<(), String> {
    let room = room(&copy.project);
    fs::create_dir(&room).map_err(|_| STUCK)?;
    let ready = stage(copy, ops, &room);
    if let Err(e) = ready {
        // Nada saiu do lugar ainda.
        let _ = wipe(&room);
        return Err(format!("Nada foi trazido. {e}"));
    }
    #[cfg(test)]
    if tests::stops(0) == Some(tests::Stop::Crash) {
        return Err("queda".into());
    }
    let moved = swap(&copy.project, ops, &room);
    #[cfg(test)]
    if moved.as_ref().is_err_and(|e| e == "queda") {
        return moved;
    }
    if let Err(e) = moved {
        return Err(match recover(&copy.project) {
            Ok(_) => format!("Nada foi trazido, e o projeto voltou ao que era. {e}"),
            Err(back) => format!("{e} {back}"),
        });
    }
    // Sem o diário, a troca valeu. O resto é só limpeza.
    if drop_file(&room.join(DIARY)).is_err() {
        return Err(match recover(&copy.project) {
            Ok(_) => "Nada foi trazido, e o projeto voltou ao que era. Tente de novo.".into(),
            Err(back) => back,
        });
    }
    let _ = wipe(&room);
    Ok(())
}
fn stage(copy: &Copy, ops: &[Op], room: &Path) -> Result<(), String> {
    let full = "Falta espaço em disco ou permissão para preparar a troca.";
    for part in ["novo", "antes"] {
        fs::create_dir(room.join(part)).map_err(|_| full)?;
    }
    let mut dirs = vec![];
    for (i, op) in ops.iter().enumerate().filter(|(_, op)| op.new.is_some()) {
        let file = room.join("novo").join(i.to_string());
        // Só o conteúdo. Atributos e permissões vêm da pasta do projeto.
        let bytes = patient(|| fs::File::open(copy.folder.join(&op.name)));
        let written = bytes.and_then(|mut from| {
            let mut to = fs::File::create_new(&file)?;
            std::io::copy(&mut from, &mut to)?;
            to.sync_all()
        });
        written.map_err(|_| full)?;
        if print(&file)? != op.new {
            return Err("A cópia mudou durante a leitura. Confira de novo.".into());
        }
        let parents: Vec<_> = op.name.match_indices('/').map(|(at, _)| &op.name[..at]).collect();
        for dir in parents {
            let gone = !copy.project.join(dir).is_dir();
            if gone && !dirs.iter().any(|d| d == dir) {
                dirs.push(dir.to_owned());
            }
        }
    }
    let diary = serde_json::to_vec(&Diary { ops: ops.to_vec(), dirs }).map_err(crate::err)?;
    publish(&room.join(DIARY), &diary)
}
fn swap(project: &Path, ops: &[Op], room: &Path) -> Result<(), String> {
    for (i, op) in ops.iter().enumerate() {
        #[cfg(test)]
        match tests::stops(i + 1) {
            Some(tests::Stop::Crash) => return Err("queda".into()),
            Some(tests::Stop::Fail) => return Err("falha".into()),
            None => {}
        }
        let dest = project.join(&op.name);
        let stuck = || format!("Não deu para trocar {}. Feche o programa que usa esse arquivo e tente de novo.", clean(&op.name));
        let late = || format!("{} mudou no projeto durante a troca.", clean(&op.name));
        if through_link(project, &op.name) {
            return Err(late());
        }
        if op.old.is_some() {
            let kept = room.join("antes").join(i.to_string());
            shift(&dest, &kept).map_err(|_| stuck())?;
            // Conferido depois de sair do lugar: ninguém mais o altera pelo nome.
            if print(&kept)? != op.old {
                return Err(late());
            }
        }
        if op.new.is_some() {
            fs::create_dir_all(dest.parent().unwrap_or(project)).map_err(|_| stuck())?;
            shift(&room.join("novo").join(i.to_string()), &dest).map_err(|_| stuck())?;
        }
    }
    for op in ops {
        if print(&project.join(&op.name))? != op.new {
            return Err(format!("{} não ficou como na cópia.", clean(&op.name)));
        }
    }
    Ok(())
}
/// Muda de lugar no mesmo disco e nunca substitui o que estiver no destino.
fn shift(from: &Path, to: &Path) -> std::io::Result<()> {
    patient(|| match unsafe { MoveFileW(wide(long(from)).as_ptr(), wide(long(to)).as_ptr()) } {
        0 => Err(std::io::Error::last_os_error()),
        _ => Ok(()),
    })
}
/// O Windows só aceita caminho comprido nesta forma.
fn long(path: &Path) -> PathBuf {
    let text = path.to_string_lossy().replace('/', "\\");
    if text.len() < 240 || text.starts_with(r"\\") { text.into() } else { format!(r"\\?\{text}").into() }
}
/// Desfaz uma troca que não terminou. Também roda ao abrir o app. `false` quando não havia nada.
/// Um arquivo que alguém mexeu depois não é substituído: a versão anterior fica guardada.
pub fn recover(project: &Path) -> Result<bool, String> {
    let room = room(project);
    if !room.exists() {
        return Ok(false);
    }
    if through_link(project, ".git/orbita-troca") {
        return Err(STUCK.into());
    }
    let bytes = match patient(|| fs::read(room.join(DIARY))) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            // Nada tinha começado, ou tudo já tinha terminado.
            return wipe(&room).map(|_| true).map_err(|_| STUCK.into());
        }
        Err(_) => return Err(STUCK.into()),
    };
    let diary: Diary = serde_json::from_slice(&bytes).map_err(|_| STUCK)?;
    let mut whole = true;
    for (i, op) in diary.ops.iter().enumerate().rev() {
        whole &= restore(project, &room, i, op).is_ok();
    }
    for dir in diary.dirs.iter().rev() {
        // Só sai se estiver vazia.
        if !through_link(project, dir) {
            let _ = fs::remove_dir(project.join(dir));
        }
    }
    if !whole {
        return Err(STUCK.into());
    }
    drop_file(&room.join(DIARY)).map_err(|_| STUCK)?;
    let _ = wipe(&room);
    Ok(true)
}
fn restore(project: &Path, room: &Path, i: usize, op: &Op) -> Result<(), String> {
    crate::copies::safe_name(&op.name)?;
    let (kept, fresh) = (room.join("antes").join(i.to_string()), room.join("novo").join(i.to_string()));
    let dest = project.join(&op.name);
    if through_link(project, &op.name) {
        return Err(STUCK.into());
    }
    // O novo saiu da sala de espera, então o que está no destino foi posto por esta troca.
    if op.new.is_some() && !fresh.exists() && dest.exists() {
        if print(&dest)? != op.new {
            return Err(STUCK.into());
        }
        shift(&dest, &fresh).map_err(|_| STUCK)?;
    }
    if kept.exists() {
        shift(&kept, &dest).map_err(|_| STUCK)?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::copies::tests::{photo, run, Lab};
    use std::{cell::Cell, os::windows::fs::OpenOptionsExt};

    #[derive(Clone, Copy, PartialEq)]
    pub enum Stop {
        Fail,
        /// Como se o app tivesse sido encerrado: ninguém desfaz.
        Crash,
    }
    thread_local!(static STOP: Cell<Option<(usize, Stop)>> = const { Cell::new(None) });
    pub fn stops(step: usize) -> Option<Stop> {
        STOP.get().filter(|(at, _)| *at == step).map(|s| s.1)
    }
    fn text(root: &Path, name: &str) -> String {
        fs::read_to_string(root.join(name)).unwrap()
    }
    fn names(plan: &Plan) -> Vec<&str> {
        plan.ops.iter().map(|op| op.name.as_str()).collect()
    }
    /// Uma cópia em que a IA mudou, criou e apagou. O projeto tem uma mudança em outro arquivo.
    fn worked() -> (Lab, Copy) {
        let mut lab = Lab::new();
        fs::write(lab.root.join("-rf"), "da pessoa\n").unwrap();
        let copy = lab.copy();
        fs::write(copy.folder.join("web/filtro.js"), "um\nDOIS\n").unwrap();
        fs::create_dir_all(copy.folder.join("nova pasta/fundo")).unwrap();
        fs::write(copy.folder.join("nova pasta/fundo/ã.bin"), [0, 159, 146, 150]).unwrap();
        fs::write(copy.folder.join("-novo.txt"), "x\n").unwrap();
        fs::remove_file(copy.folder.join("velho.txt")).unwrap();
        fs::write(copy.folder.join("ruido.log"), "x").unwrap();
        (lab, copy)
    }
    #[test]
    fn brings_everything_as_unsaved_changes_without_commit_or_staging() {
        let (lab, copy) = worked();
        // A IA pode gravar versões no ramo dela. Continuam sendo mudanças.
        run(&copy.folder, &["add", "--", "."]);
        run(&copy.folder, &["commit", "-qm", "da IA"]);
        let git = photo(&lab.root.join(".git"), &[]);
        let plan = plan(&copy).unwrap();
        assert_eq!(names(&plan), ["velho.txt", "-novo.txt", "nova pasta/fundo/ã.bin", "web/filtro.js"]);
        assert_eq!((plan.clash.len(), plan.left.as_slice()), (0, &["ruido.log".to_string()][..]));
        assert_eq!(photo(&lab.root.join(".git"), &[]), git, "conferir escreveu");
        let done = bring(&copy, &plan.token).unwrap();
        assert_eq!(done.len(), 4);
        assert_eq!(photo(&lab.root.join(".git"), &[]), git, "trazer mexeu no Git do projeto");
        assert_eq!((text(&lab.root, "web/filtro.js").as_str(), text(&lab.root, "-rf").as_str()), ("um\nDOIS\n", "da pessoa\n"));
        assert_eq!(fs::read(lab.root.join("nova pasta/fundo/ã.bin")).unwrap(), [0, 159, 146, 150]);
        assert!(!lab.root.join("velho.txt").exists() && !lab.root.join("ruido.log").exists());
    }
    #[test]
    fn a_second_round_brings_only_what_is_new_and_undoes_what_the_copy_undid() {
        let (_lab, mut copy) = worked();
        copy.brought.extend(bring(&copy, &plan(&copy).unwrap().token).unwrap());
        assert!(plan(&copy).unwrap().ops.is_empty());
        fs::write(copy.folder.join("web/filtro.js"), "três\n").unwrap();
        fs::remove_file(copy.folder.join("-novo.txt")).unwrap();
        let again = plan(&copy).unwrap();
        assert_eq!(names(&again), ["-novo.txt", "web/filtro.js"]);
        copy.brought.extend(bring(&copy, &again.token).unwrap());
        assert_eq!(text(&copy.project, "web/filtro.js"), "três\n");
        assert!(!copy.project.join("-novo.txt").exists());
        // Mexido depois no projeto: a próxima vez não passa por cima.
        fs::write(copy.project.join("web/filtro.js"), "da pessoa\n").unwrap();
        fs::write(copy.folder.join("web/filtro.js"), "quatro\n").unwrap();
        assert_eq!(plan(&copy).unwrap().clash[0].name, "web/filtro.js");
    }
    #[test]
    fn any_conflict_stops_everything_and_names_the_file() {
        type Case = (&'static str, &'static str, fn(&Path));
        let cases: [Case; 6] = [
            ("web/filtro.js", "também mudou", |r| fs::write(r.join("web/filtro.js"), "outra\n").unwrap()),
            ("velho.txt", "também mudou", |r| fs::write(r.join("velho.txt"), "ainda uso\n").unwrap()),
            ("-novo.txt", "já existe", |r| fs::write(r.join("-novo.txt"), "meu\n").unwrap()),
            ("nova pasta/fundo/ã.bin", "é uma pasta", |r| fs::create_dir_all(r.join("nova pasta/fundo/ã.bin")).unwrap()),
            ("web/filtro.js", "também mudou", |r| {
                fs::write(r.join("web/filtro.js"), "versão nova\n").unwrap();
                run(r, &["commit", "-qam", "nova"]);
            }),
            ("web/filtro.js", "preparado", |r| {
                let old = fs::read(r.join("web/filtro.js")).unwrap();
                fs::write(r.join("web/filtro.js"), "preparada\n").unwrap();
                run(r, &["add", "web/filtro.js"]);
                fs::write(r.join("web/filtro.js"), old).unwrap();
            }),
        ];
        for (name, why, change) in cases {
            let (lab, copy) = worked();
            change(&lab.root);
            let before = photo(&lab.root, &[]);
            let plan = plan(&copy).unwrap();
            assert!(plan.clash.iter().any(|c| c.name == name && c.why.contains(why)), "{name}: {:?}", plan.clash);
            assert!(bring(&copy, &plan.token).unwrap_err().contains("Nada foi trazido"));
            assert_eq!(photo(&lab.root, &[]), before, "{name}");
        }
    }
    #[test]
    fn a_merge_in_the_project_or_a_change_after_the_preview_stops_it() {
        let (lab, copy) = worked();
        let seen = plan(&copy).unwrap();
        fs::write(copy.folder.join("-novo.txt"), "depois\n").unwrap();
        let before = photo(&lab.root, &[]);
        assert!(bring(&copy, &seen.token).unwrap_err().contains("mudou depois da conferência"));
        assert_eq!(photo(&lab.root, &[]), before);
        fs::write(lab.root.join(".git/MERGE_HEAD"), "x").unwrap();
        assert!(plan(&copy).unwrap_err().contains("junção"));
    }
    #[test]
    fn failing_at_any_step_returns_the_project_byte_for_byte() {
        let (lab, copy) = worked();
        let before = photo(&lab.root, &[]);
        let token = plan(&copy).unwrap().token;
        for step in 1..=4 {
            STOP.set(Some((step, Stop::Fail)));
            assert!(bring(&copy, &token).unwrap_err().contains("voltou ao que era"));
            assert_eq!(photo(&lab.root, &[]), before, "passo {step}");
            assert!(!lab.root.join("nova pasta").exists());
        }
        STOP.set(None);
        // Falha de verdade: outro programa segura o arquivo e não deixa trocar.
        let held = fs::File::options().read(true).share_mode(1).open(lab.root.join("web/filtro.js")).unwrap();
        assert!(bring(&copy, &token).unwrap_err().contains("web/filtro.js"));
        drop(held);
        assert_eq!(photo(&lab.root, &[]), before);
        bring(&copy, &token).unwrap();
    }
    #[test]
    fn a_crash_at_any_step_is_undone_on_the_next_start() {
        for step in 0..=4 {
            let (lab, copy) = worked();
            let before = photo(&lab.root, &[]);
            let token = plan(&copy).unwrap().token;
            STOP.set(Some((step, Stop::Crash)));
            assert_eq!(bring(&copy, &token).unwrap_err(), "queda");
            STOP.set(None);
            assert!(plan(&copy).is_err(), "seguiu com uma troca pela metade");
            assert_eq!(recover(&lab.root), Ok(true));
            assert_eq!(photo(&lab.root, &[]), before, "passo {step}");
            assert_eq!(recover(&lab.root), Ok(false));
            bring(&copy, &plan(&copy).unwrap().token).unwrap();
        }
    }
    #[test]
    fn recovery_never_overwrites_what_someone_changed_later() {
        let (lab, copy) = worked();
        let old = fs::read(lab.root.join("web/filtro.js")).unwrap();
        let token = plan(&copy).unwrap().token;
        // Para depois de trocar tudo menos o último, e a pessoa mexe num já trocado.
        STOP.set(Some((4, Stop::Crash)));
        bring(&copy, &token).unwrap_err();
        STOP.set(None);
        fs::write(lab.root.join("-novo.txt"), "da pessoa\n").unwrap();
        assert_eq!(recover(&lab.root).unwrap_err(), STUCK);
        assert_eq!(text(&lab.root, "-novo.txt"), "da pessoa\n");
        assert_eq!(fs::read(lab.root.join("web/filtro.js")).unwrap(), old);
        assert!(lab.root.join("velho.txt").exists());
        assert!(room(&lab.root).exists());
    }
    #[test]
    fn a_junction_in_the_way_is_never_followed() {
        let (lab, copy) = worked();
        let away = lab.tmp.dir("fora");
        let link = lab.root.join("nova pasta");
        let made = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(&link).arg(&away).output().unwrap();
        assert!(made.status.success());
        let seen = plan(&copy).unwrap();
        assert!(seen.clash.iter().any(|c| c.why.contains("atalho")));
        assert!(bring(&copy, &seen.token).is_err());
        assert_eq!(fs::read_dir(&away).unwrap().count(), 0);
        fs::remove_dir(link).unwrap();
    }
}
