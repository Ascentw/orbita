//! Retirar uma cópia. Só sai o que a pessoa viu na lista, e nunca algo fora da pasta do app.
//! O que o app não sabe explicar bloqueia a retirada, sem opção de insistir.
use crate::{
    changes::clean,
    copies::{contents, linked, print, release, seal, wipe, Copy, Git},
    store::patient,
};
use std::{collections::HashSet, fs, path::Path, time::UNIX_EPOCH};

const DOUBT: &str = "Há algo na cópia que o Órbita não sabe conferir. Ela ficou como está.";
const USED: &str = "Algum programa ainda usa a pasta da cópia. Feche-o e tente de novo. Nada foi apagado.";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Farewell {
    /// Mudança que não foi trazida para o projeto.
    pub pending: Vec<String>,
    pub ignored: Vec<String>,
    /// Bloqueia: atalho, repositório dentro da cópia ou arquivo sem explicação.
    pub doubts: Vec<String>,
    /// Versões gravadas no ramo da cópia. O ramo fica no projeto.
    pub commits: usize,
    pub token: String,
}
impl Farewell {
    /// Nada se perde: dá para retirar sem mostrar uma lista.
    pub fn clear(&self) -> bool {
        self.pending.is_empty() && self.ignored.is_empty() && self.doubts.is_empty()
    }
    pub fn view(&self) -> serde_json::Value {
        let list = |v: &[String]| v.iter().map(|n| clean(n)).collect::<Vec<_>>();
        serde_json::json!({"pending":list(&self.pending),"ignored":list(&self.ignored),"doubts":list(&self.doubts),"commits":self.commits,"clear":self.clear(),"token":self.token})
    }
}

/// O que há na cópia agora e o que se perderia ao apagar. Só leitura.
pub fn check(copy: &Copy) -> Result<Farewell, String> {
    copy.check()?;
    let git = Git::open(&copy.project)?;
    let twin = git.twin(copy);
    let inside = contents(&git, copy)?;
    let rows = walk(&copy.folder)?;
    let mut out = Farewell { doubts: inside.odd.clone(), ignored: inside.ignored.clone(), ..Default::default() };
    for (name, new) in &inside.changed {
        // Já trazido, ou o projeto tem exatamente o mesmo conteúdo.
        let there = copy.brought.get(name) == Some(new) || print(&copy.project.join(name)).is_ok_and(|now| now == *new);
        if !there {
            out.pending.push(name.clone());
        }
    }
    // Trazido antes e desfeito depois na cópia: a diferença também ainda não foi levada.
    for (name, was) in copy.brought.iter().filter(|(name, _)| !inside.changed.contains_key(*name)) {
        if print(&copy.folder.join(name))? != *was {
            out.pending.push(name.clone());
        }
    }
    let low = |s: &str| s.to_lowercase();
    let known: HashSet<_> = inside.known.iter().chain(inside.changed.keys()).map(|n| low(n)).collect();
    let (dirs, files): (Vec<_>, Vec<_>) = inside.ignored.iter().map(|n| low(n)).partition(|n| n.ends_with('/'));
    for row in &rows {
        let name = low(&row.name);
        let explained = known.contains(&name) || files.contains(&name) || dirs.iter().any(|d| name.starts_with(d.as_str()));
        if row.odd || !(explained || name == ".git") {
            out.doubts.push(row.name.clone());
        }
    }
    // Trocar de ramo ou soltar a cópia do ramo pode deixar versões sem nome nenhum.
    let loose = twin.text(&["rev-list", "--count", "HEAD", "--not", "--branches", "--tags", "--remotes"], None)?;
    if loose.trim() != "0" {
        out.doubts.push("versões gravadas fora de qualquer ramo".into());
    }
    let range = format!("{}..refs/heads/{}", copy.base, copy.branch);
    match git.text(&["rev-list", "--count", &range, "--"], None) {
        Ok(n) => out.commits = n.trim().parse().map_err(|_| DOUBT)?,
        Err(_) => out.doubts.push("o ramo da cópia sumiu".into()),
    }
    for list in [&mut out.pending, &mut out.doubts] {
        list.sort_unstable();
        list.dedup();
    }
    out.token = token(&rows);
    Ok(out)
}
/// Apaga a cópia. `accepted` diz que a pessoa viu a lista do que se perde.
pub fn leave(copy: &Copy, seen: &str, accepted: bool) -> Result<(), String> {
    let away = copy.leaving();
    let git = Git::open(&copy.project)?;
    // Uma retirada já aprovada parou no meio. A pasta só ganha esse nome depois da conferência.
    if !away.exists() {
        let now = check(copy)?;
        if !now.doubts.is_empty() {
            return Err(DOUBT.into());
        }
        if !now.clear() && !accepted {
            return Err("A cópia tem algo que ainda não foi trazido. Confira a lista antes.".into());
        }
        if now.token != seen {
            return Err("A cópia mudou depois da conferência. Nada foi apagado. Confira de novo.".into());
        }
        // Falha se algum programa estiver com a pasta aberta.
        patient(|| fs::rename(&copy.folder, &away)).map_err(|_| USED)?;
        if walk(&away).map(|rows| token(&rows)) != Ok(now.token) {
            let _ = fs::rename(&away, &copy.folder);
            return Err("A cópia mudou durante a retirada. Nada foi apagado. Confira de novo.".into());
        }
    }
    let holder = copy.holder();
    let own = holder.file_name().is_some_and(|n| n.to_string_lossy() == copy.id.to_string());
    if !own || copy.folder.exists() || crate::store::validate(&away).is_err() {
        return Err(DOUBT.into());
    }
    wipe(&away).map_err(|_| "Parte da cópia não pôde ser apagada. Feche os programas que a usam e retire de novo.")?;
    release(copy, &git);
    // A pasta do app só sai se tiver apenas o que ele pôs nela.
    // Um arquivo de trabalho só sobra se o app caiu no meio de uma leitura.
    for entry in fs::read_dir(holder).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let own = [".ai-memory.toml", "indice", "indice-projeto"].contains(&name.as_str())
            || name.starts_with("indice.")
            || name.starts_with("indice-projeto.");
        if own && entry.file_type().is_ok_and(|t| t.is_file()) {
            let _ = fs::remove_file(entry.path());
        }
    }
    let _ = fs::remove_dir(holder);
    Ok(())
}

struct Row {
    name: String,
    size: u64,
    at: u128,
    odd: bool,
}
/// Cada arquivo e pasta, sem entrar em atalho. Um que não abre interrompe tudo.
fn walk(root: &Path) -> Result<Vec<Row>, String> {
    let (mut rows, mut dirs) = (vec![], vec![root.to_owned()]);
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir).map_err(|_| DOUBT)? {
            let path = entry.map_err(|_| DOUBT)?.path();
            let meta = fs::symlink_metadata(&path).map_err(|_| DOUBT)?;
            let name = path.strip_prefix(root).ok().and_then(Path::to_str).ok_or(DOUBT)?.replace('\\', "/");
            let git = path.file_name().is_some_and(|n| n.eq_ignore_ascii_case(".git"));
            let odd = linked(&meta) || (git && name != ".git");
            if meta.is_dir() && !odd {
                dirs.push(path);
                continue;
            }
            let at = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
            rows.push(Row { name, size: if odd { 0 } else { meta.len() }, at, odd });
        }
    }
    rows.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    Ok(rows)
}
fn token(rows: &[Row]) -> String {
    let lines: Vec<_> = rows.iter().map(|r| format!("{}\0{}\0{}", r.name, r.size, r.at)).collect();
    seal(lines.iter().map(String::as_str))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{copies::tests::{photo, run, Lab}, copies_bring};
    use std::path::PathBuf;

    fn bring(copy: &mut Copy) {
        let token = copies_bring::plan(copy).unwrap().token;
        copy.brought.extend(copies_bring::bring(copy, &token).unwrap());
    }
    fn junction(link: &Path, to: &Path) {
        let made = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).args([link, to].map(|p| p.to_string_lossy().replace('/', "\\"))).output().unwrap();
        assert!(made.status.success());
    }
    #[test]
    fn a_copy_with_everything_brought_leaves_without_a_trace_outside() {
        let mut lab = Lab::new();
        let refs = run(&lab.root, &["for-each-ref"]);
        let mut copy = lab.copy();
        let other = lab.copy();
        fs::write(copy.folder.join("web/filtro.js"), "novo\n").unwrap();
        fs::write(copy.folder.join("só leitura.txt"), "x\n").unwrap();
        let mut mode = fs::metadata(copy.folder.join("só leitura.txt")).unwrap().permissions();
        mode.set_readonly(true);
        fs::set_permissions(copy.folder.join("só leitura.txt"), mode).unwrap();
        let seen = check(&copy).unwrap();
        assert_eq!(seen.pending, ["só leitura.txt", "web/filtro.js"]);
        assert!(leave(&copy, &seen.token, false).unwrap_err().contains("ainda não foi trazido"));
        assert!(copy.folder.exists());
        bring(&mut copy);
        let seen = check(&copy).unwrap();
        assert!(seen.clear(), "{seen:?}");
        fs::write(copy.holder().join("indice.9-9"), "de uma queda").unwrap();
        let (project, neighbour) = (photo(&lab.root, &[".git"]), photo(&other.folder, &[]));
        leave(&copy, &seen.token, false).unwrap();
        assert!(!copy.holder().exists());
        assert_eq!((photo(&lab.root, &[".git"]), photo(&other.folder, &[])), (project, neighbour));
        assert_eq!(other.state(), "ok");
        // O ramo sem versão nova sai junto. O da outra cópia fica.
        assert_eq!(run(&lab.root, &["for-each-ref"]).lines().count(), refs.lines().count() + 1);
        assert_eq!(run(&lab.root, &["worktree", "list"]).lines().count(), 2);
    }
    #[test]
    fn what_would_be_lost_needs_the_list_and_commits_stay_in_the_branch() {
        let mut lab = Lab::new();
        let copy = lab.copy();
        fs::write(copy.folder.join("velho.txt"), "da IA\n").unwrap();
        run(&copy.folder, &["commit", "-qam", "da IA"]);
        fs::create_dir(copy.folder.join("solto")).unwrap();
        fs::write(copy.folder.join("solto/a.txt"), "x").unwrap();
        let seen = check(&copy).unwrap();
        assert_eq!((seen.pending.as_slice(), seen.ignored.as_slice(), seen.commits), (&["velho.txt".to_string()][..], &["solto/".to_string()][..], 1));
        // Algo novo depois da lista: a confirmação não vale mais.
        fs::write(copy.folder.join("solto/b.txt"), "x").unwrap();
        assert!(leave(&copy, &seen.token, true).unwrap_err().contains("mudou depois"));
        leave(&copy, &check(&copy).unwrap().token, true).unwrap();
        assert!(!copy.holder().exists());
        assert_eq!(run(&lab.root, &["show", "orbita-copia-1:velho.txt"]), "da IA");
    }
    #[test]
    fn doubts_block_even_when_accepted_and_nothing_outside_is_touched() {
        let away = |lab: &Lab| -> PathBuf {
            let dir = lab.tmp.dir("fora");
            fs::write(dir.join("importante.txt"), "x").unwrap();
            dir
        };
        type Case = (&'static str, fn(&Copy, &Path));
        let cases: [Case; 4] = [
            ("junção", |c, out| junction(&c.folder.join("web/link"), out)),
            ("junção ignorada", |c, out| {
                fs::create_dir(c.folder.join("solto")).unwrap();
                junction(&c.folder.join("solto/link"), out);
            }),
            ("Git dentro", |c, _| {
                fs::create_dir(c.folder.join("outro")).unwrap();
                run(&c.folder.join("outro"), &["init", "-q"]);
                fs::write(c.folder.join("outro/a.txt"), "x").unwrap();
            }),
            ("versão solta", |c, _| {
                run(&c.folder, &["checkout", "-q", "--detach"]);
                run(&c.folder, &["commit", "-q", "--allow-empty", "-m", "solta"]);
            }),
        ];
        for (name, change) in cases {
            let mut lab = Lab::new();
            let out = away(&lab);
            let copy = lab.copy();
            change(&copy, &out);
            let seen = check(&copy).unwrap();
            assert!(!seen.doubts.is_empty(), "{name}");
            assert_eq!(leave(&copy, &seen.token, true).unwrap_err(), DOUBT, "{name}");
            assert!(copy.folder.exists() && out.join("importante.txt").exists(), "{name}");
            for link in ["web/link", "solto/link"] {
                let _ = fs::remove_dir(copy.folder.join(link));
            }
        }
    }
    #[test]
    fn a_forged_record_never_points_the_removal_elsewhere() {
        let mut lab = Lab::new();
        let copy = lab.copy();
        let token = check(&copy).unwrap().token;
        let victim = lab.tmp.dir("vitima/1/Loja");
        fs::write(victim.join("a.txt"), "x").unwrap();
        for folder in [victim.clone(), lab.root.clone(), lab.base.clone()] {
            let forged = Copy { folder, ..copy.clone() };
            assert!(leave(&forged, &token, true).is_err());
        }
        // A pasta da cópia trocada por uma junção.
        fs::rename(&copy.folder, lab.tmp.0.join("guardada")).unwrap();
        junction(&copy.folder, &victim);
        assert!(leave(&copy, &token, true).is_err());
        assert!(victim.join("a.txt").exists() && lab.root.join("velho.txt").exists());
        fs::remove_dir(&copy.folder).unwrap();
    }
    #[test]
    fn a_program_inside_blocks_and_an_interrupted_removal_can_finish() {
        let mut lab = Lab::new();
        let copy = lab.copy();
        let token = check(&copy).unwrap().token;
        let mut busy = std::process::Command::new("cmd").args(["/d", "/c", "pause"]).current_dir(copy.folder.join("web"))
            .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).spawn().unwrap();
        let result = leave(&copy, &token, false);
        busy.kill().unwrap();
        busy.wait().unwrap();
        assert_eq!(result.unwrap_err(), USED);
        assert_eq!(copy.state(), "ok");
        fs::rename(&copy.folder, copy.leaving()).unwrap();
        fs::remove_file(copy.leaving().join("velho.txt")).unwrap();
        assert_eq!(copy.state(), "leaving");
        leave(&copy, "", false).unwrap();
        assert!(!copy.holder().exists());
        assert_eq!(run(&lab.root, &["worktree", "list"]).lines().count(), 1);
    }
}
