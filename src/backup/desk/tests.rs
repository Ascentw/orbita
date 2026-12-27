use super::*;
use crate::tests::Scratch;
use std::sync::mpsc::{channel, Receiver};

const A: &str = "0198a000-0000-7000-8000-00000000000a";
struct Lab {
    temp: Scratch,
    desk: Desk,
    news: Option<Receiver<News>>,
}
impl Lab {
    fn new() -> Self {
        let temp = Scratch::new();
        let chats = temp.dir(r"perfil\.claude\projects\D--Loja");
        fs::write(chats.join(format!("{A}.jsonl")), "{}\n".repeat(400_000)).unwrap();
        temp.dir(r"perfil\AppData\Local\OrbitaDesktop");
        temp.dir("disco");
        let desk = Self::desk(&temp);
        Lab {
            temp,
            desk,
            news: None,
        }
    }
    fn desk(temp: &Scratch) -> Desk {
        let profile = temp.0.join("perfil");
        let own = profile.join(r"AppData\Local\OrbitaDesktop");
        Desk::new(
            own.join("backup-v1.dat"),
            Places {
                profile,
                own,
                skip: vec![],
            },
        )
    }
    fn path(&self, name: &str) -> Value {
        json!({"path": self.temp.0.join(name)})
    }
    fn ask(&mut self, op: &str, cmd: Value) -> Result<Value, String> {
        let (tx, rx) = channel();
        let out = self.desk.command(op, &cmd, move |n| {
            let _ = tx.send(n);
        });
        if out.as_ref().is_ok_and(|v| v["job"].is_object()) && self.news.is_none() {
            self.news = Some(rx);
        }
        out
    }
    /// Espera o trabalho acabar, passando cada notícia como a janela faria.
    fn finish(&mut self) -> Value {
        let rx = self.news.take().unwrap();
        loop {
            let news = rx.recv().unwrap();
            let done = matches!(news, News::Done(..));
            let v = self.desk.receive(news);
            if done {
                assert!(v["job"].is_null());
                return v;
            }
            assert!(v["job"]["stage"].is_string());
        }
    }
    fn started(&mut self) -> String {
        let v = self.ask("start", self.path("disco")).unwrap();
        let code = v["code"].as_str().unwrap().to_owned();
        self.ask("confirm", json!({"saved": true})).unwrap();
        self.finish();
        code
    }
    fn holds(&self, text: &str) -> bool {
        fn walk(dir: &Path, text: &[u8]) -> bool {
            fs::read_dir(dir)
                .unwrap()
                .flatten()
                .any(|e| match e.path() {
                    p if p.is_dir() => walk(&p, text),
                    p => fs::read(p).unwrap().windows(text.len()).any(|w| w == text),
                })
        }
        walk(&self.temp.0, text.as_bytes())
    }
}

#[test]
fn the_code_is_shown_once_and_nothing_is_written_before_the_confirmation() {
    let mut lab = Lab::new();
    let v = lab.ask("start", lab.path("disco")).unwrap();
    let code = v["code"].as_str().unwrap().to_owned();
    assert_eq!(code.len(), 39);
    assert!(v["code_folder"]
        .as_str()
        .unwrap()
        .ends_with(r"disco\Backup do Órbita"));
    assert_eq!(
        v["same_disk"], true,
        "o perfil e o destino estão no mesmo disco"
    );
    assert!(!lab.temp.0.join(r"disco\Backup do Órbita").exists());
    assert!(
        lab.ask("confirm", json!({})).is_err(),
        "falta dizer que guardou"
    );
    assert!(!lab.temp.0.join(r"disco\Backup do Órbita").exists());
    // Fechar a janela joga o código fora. Depois disso confirmar não vale.
    lab.ask("forget", json!({})).unwrap();
    assert!(lab.ask("confirm", json!({"saved": true})).is_err());

    let again = lab.started();
    assert_ne!(again, code);
    let v = lab.ask("info", json!({})).unwrap();
    assert!(v["code"].is_null());
    assert_eq!(v["last"]["claude"], 1);
    assert_eq!(v["points"].as_array().unwrap().len(), 1);
    assert!(!lab.holds(&again) && !lab.holds(&again.replace('-', "")));
    // Na segunda vez já existe cofre: copia direto. Reabrir o app não esquece onde ele está.
    lab.desk = Lab::desk(&lab.temp);
    let v = lab.ask("start", json!({})).unwrap();
    assert!(v["code"].is_null());
    let v = lab.finish();
    assert_eq!(v["points"].as_array().unwrap().len(), 2);
    assert_eq!(v["done"]["kind"], "copy");
}
#[test]
fn check_and_restore_use_the_chosen_point_and_say_the_result() {
    let mut lab = Lab::new();
    lab.started();
    let v = lab.ask("info", json!({})).unwrap();
    let point = v["points"][0]["id"].clone();
    lab.ask("check", json!({"point": point})).unwrap();
    let v = lab.finish();
    // A conversa e o próprio backup-v1.dat.
    assert_eq!(v["done"]["result"]["files"], 2);
    assert_eq!(v["done"]["result"]["failed"], json!([]));
    assert_eq!(v["checked"]["made"], v["points"][0]["made"]);
    let mut cmd = lab.path("volta");
    cmd["point"] = point.clone();
    lab.ask("restore", cmd.clone()).unwrap();
    let v = lab.finish();
    assert_eq!(v["done"]["result"]["files"], 2);
    assert!(lab
        .temp
        .0
        .join(format!(r"volta\.claude\projects\D--Loja\{A}.jsonl"))
        .is_file());
    // De novo na mesma pasta: recusa antes de começar.
    assert!(lab.ask("restore", cmd).unwrap_err().contains("vazia"));
}
#[test]
fn another_windows_asks_for_the_code_and_only_restores() {
    let mut lab = Lab::new();
    let code = lab.started();
    let v = lab.ask("info", json!({})).unwrap();
    let mut cmd = lab.path("volta");
    cmd["point"] = v["points"][0]["id"].clone();
    // PC novo: o app começa sem saber de nada e a pessoa aponta para o cofre.
    let own = lab
        .temp
        .0
        .join(r"perfil\AppData\Local\OrbitaDesktop\backup-v1.dat");
    fs::remove_file(own).unwrap();
    lab.desk = Lab::desk(&lab.temp);
    assert!(lab.ask("use", lab.path("perfil")).is_err());
    lab.ask("use", lab.path("disco")).unwrap();
    vault::fault::NO_DPAPI.set(true);
    let v = lab.ask("restore", cmd.clone()).unwrap();
    assert_eq!(v["needs_code"], "restore");
    assert!(v["job"].is_null());
    cmd["code"] = json!("0000-0000-0000-0000-0000-0000-0000-0000");
    assert!(lab
        .ask("restore", cmd.clone())
        .unwrap_err()
        .contains("não abre"));
    assert!(lab
        .ask("start", json!({}))
        .unwrap_err()
        .contains("outro Windows"));
    cmd["code"] = json!(code);
    lab.ask("restore", cmd).unwrap();
    vault::fault::NO_DPAPI.set(false);
    assert_eq!(lab.finish()["done"]["result"]["files"], 2);
}
#[test]
fn one_job_at_a_time_and_cancel_stops_it() {
    let mut lab = Lab::new();
    lab.started();
    // Grande o bastante para o cancelar chegar no meio.
    let chat = lab
        .temp
        .0
        .join(format!(r"perfil\.claude\projects\D--Loja\{A}.jsonl"));
    fs::write(chat, vec![b'x'; 150 << 20]).unwrap();
    lab.ask("start", json!({})).unwrap();
    assert!(lab
        .ask("start", json!({}))
        .unwrap_err()
        .contains("andamento"));
    assert!(lab
        .ask("check", json!({}))
        .unwrap_err()
        .contains("andamento"));
    lab.ask("cancel", json!({})).unwrap();
    let v = lab.finish();
    assert_eq!(v["done"]["error"], CANCELLED);
    assert_eq!(v["points"].as_array().unwrap().len(), 1);
}
#[test]
fn a_disk_that_is_gone_is_said_and_never_becomes_a_new_vault() {
    let mut lab = Lab::new();
    assert!(lab.ask("start", json!({})).unwrap_err().contains("Escolha"));
    lab.started();
    fs::rename(lab.temp.0.join("disco"), lab.temp.0.join("fora")).unwrap();
    let v = lab.ask("info", json!({})).unwrap();
    assert_eq!(v["ready"], false);
    assert_eq!(
        v["last"]["claude"], 1,
        "o resultado anterior continua à vista"
    );
    assert!(lab
        .ask("start", json!({}))
        .unwrap_err()
        .contains("Não encontrei"));
    assert!(!lab.temp.0.join("disco").exists());
}
