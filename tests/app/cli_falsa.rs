// CLI de mentira para os ensaios com o app real. Não usa rede nem conta.
// Registra cada abertura e cada linha recebida, para provar o destino do que foi digitado.
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
fn find(dir: &Path, end: &str) -> Option<PathBuf> {
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find(&path, end) {
                return Some(found);
            }
        } else if entry.file_name().to_string_lossy().ends_with(end) {
            return Some(path);
        }
    }
    None
}
/// Ao fechar o terminal com calma, registra o fim e sai. Depois de `/surda`, ignora o aviso.
static DEAF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
extern "system" {
    fn SetConsoleCtrlHandler(handler: Option<unsafe extern "system" fn(u32) -> i32>, add: i32) -> i32;
}
unsafe extern "system" fn on_close(event: u32) -> i32 {
    if event != 2 {
        return 0;
    }
    while DEAF.load(std::sync::atomic::Ordering::SeqCst) {
        std::thread::sleep(std::time::Duration::from_secs(60));
    }
    std::thread::sleep(std::time::Duration::from_millis(300));
    let exe = std::env::current_exe().unwrap();
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(exe.with_file_name("registro.log")) {
        let name = exe.file_stem().unwrap().to_string_lossy();
        let _ = f.write_all(format!("fechou\t{}\t{name}\t\n", std::process::id()).as_bytes());
    }
    std::process::exit(0)
}
/// Ano, mês e dia em UTC, para a pasta em que o Codex guarda a conversa.
fn day(ms: u128) -> String {
    let z = (ms / 86_400_000) as i64 + 719_468;
    let (era, doe) = (z / 146_097, z % 146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}/{month:02}/{:02}", doy - (153 * mp + 2) / 5 + 1)
}
/// Cópia como a das CLIs: arquivo novo com o contexto da original, que só é lida.
fn copy(name: &str, args: &[String]) -> Option<(String, PathBuf)> {
    let after = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1));
    let home = PathBuf::from(std::env::var_os("USERPROFILE")?);
    let (old, id, source, file);
    if name == "claude" && args.iter().any(|a| a == "--fork-session") {
        old = after("--resume")?.clone();
        id = after("--session-id")?.clone();
        source = find(&home.join(".claude/projects"), &format!("{old}.jsonl"))?;
        file = source.with_file_name(format!("{id}.jsonl"));
    } else if name == "codex" && args.get(1).map(String::as_str) == Some("fork") {
        old = args.iter().find(|a| a.len() == 36 && a.matches('-').count() == 4)?.clone();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?;
        let ms = now.as_millis();
        id = format!("{:08x}-{:04x}-7000-8000-{:012x}", ms >> 16, ms & 0xffff, std::process::id());
        let root = home.join(".codex/sessions");
        source = find(&root, &format!("-{old}.jsonl"))?;
        file = root.join(day(ms)).join(format!("rollout-x-{id}.jsonl"));
    } else {
        return None;
    }
    std::fs::create_dir_all(file.parent()?).ok()?;
    std::fs::write(&file, std::fs::read_to_string(source).ok()?.replace(&old, &id)).ok()?;
    Some((id, file))
}
/// Rodada com mandante. Só age assim quando o ensaio deixa um roteiro ao lado do executável.
/// Responde na ordem do arquivo, grava como a CLI de verdade e mantém o número da conversa.
struct Actor {
    name: String,
    id: String,
    file: PathBuf,
}
fn quoted(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n"))
}
impl Actor {
    fn new(name: &str, args: &[String]) -> Option<Self> {
        let after = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned();
        let home = PathBuf::from(std::env::var_os("USERPROFILE")?);
        let cwd = std::env::current_dir().ok()?.to_string_lossy().to_string();
        let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
        let new = |v: u8| format!("{:08x}-{:04x}-{v}000-8000-{:012x}", ms >> 16, ms & 0xffff, std::process::id());
        let (id, file) = match name {
            "claude" => {
                let id = after("--session-id").or_else(|| after("--resume"))?;
                let dir: String = cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
                let file = home.join(".claude/projects").join(dir).join(format!("{id}.jsonl"));
                (id, file)
            }
            "codex" => {
                let root = home.join(".codex/sessions");
                let old = args.iter().find(|a| a.len() == 36 && a.matches('-').count() == 4);
                match old.and_then(|id| Some((id.clone(), find(&root, &format!("-{id}.jsonl"))?))) {
                    Some(known) => known,
                    None => {
                        let id = new(7);
                        let file = root.join(day(ms)).join(format!("rollout-x-{id}.jsonl"));
                        (id, file)
                    }
                }
            }
            _ => {
                let id = after("--conversation").unwrap_or_else(|| new(4));
                let dir = home.join(".gemini/antigravity-cli/brain").join(&id);
                (id, dir.join(".system_generated/logs/transcript.jsonl"))
            }
        };
        std::fs::create_dir_all(file.parent()?).ok()?;
        let actor = Self { name: name.into(), id, file };
        if name == "codex" && !actor.file.exists() {
            let (id, cwd) = (&actor.id, quoted(&cwd));
            actor.save(&format!(
                r#"{{"type":"session_meta","payload":{{"id":"{id}","cwd":{cwd},"cli_version":"0.150.2"}}}}"#
            ));
        }
        if name == "agy" {
            actor.tell(args);
        }
        Some(actor)
    }
    /// O Antigravity informa a conversa pelo comando de estado, aberto pelo cmd.exe.
    fn tell(&self, args: &[String]) {
        use std::os::windows::process::CommandExt;
        let all = args.join(" ");
        let Some((_, rest)) = all.split_once(r#""command":""#) else { return };
        let command = rest.split('"').next().unwrap_or("").replace("\\\\", "\\");
        let child = std::process::Command::new("cmd")
            .raw_arg(format!("/d /c \"{command}\""))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn();
        if let Ok(mut child) = child {
            let _ = write!(child.stdin.take().unwrap(), r#"{{"conversation_id":"{}"}}"#, self.id);
            let _ = child.wait();
        }
    }
    fn save(&self, rows: &str) {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.file) {
            let _ = writeln!(f, "{rows}");
        }
    }
    fn heard(&self, line: &str) {
        let (id, text) = (&self.id, quoted(line));
        self.save(&match self.name.as_str() {
            "claude" => format!(r#"{{"type":"user","sessionId":"{id}","uuid":"u","message":{{"role":"user","content":{text}}}}}"#),
            "codex" => format!("{}\n{}", r#"{"type":"event_msg","payload":{"type":"task_started","turn_id":"t"}}"#,
                format!(r#"{{"type":"event_msg","payload":{{"type":"user_message","message":{text}}}}}"#)),
            _ => format!(r#"{{"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":0,"status":"DONE","content":{}}}"#,
                quoted(&format!("<USER_REQUEST>\n{line}\n</USER_REQUEST>"))),
        });
    }
    fn said(&self, n: usize, reply: &str) {
        let (id, text) = (&self.id, quoted(reply));
        self.save(&match self.name.as_str() {
            "claude" => format!(r#"{{"type":"assistant","sessionId":"{id}","uuid":"a{n}","message":{{"id":"m{n}","role":"assistant","content":[{{"type":"text","text":{text}}}],"stop_reason":"end_turn"}}}}"#),
            "codex" => format!(r#"{{"type":"event_msg","payload":{{"type":"task_complete","turn_id":"t{n}","last_agent_message":{text}}}}}"#),
            _ => format!(r#"{{"type":"PLANNER_RESPONSE","source":"MODEL","step_index":{n},"status":"DONE","content":{text}}}"#),
        });
    }
    /// Campo de mensagem perto do fim da tela e, no Codex, o número da conversa no rodapé.
    fn screen(&self) {
        let foot = if self.name == "codex" { format!("{} · modelo-a", self.id) } else { "modelo-a".into() };
        print!("\x1b[2J\x1b[999;1H{foot}\x1b[3A\r> ");
        let _ = std::io::stdout().flush();
    }
    fn run(&self, script: &Path, log: impl Fn(&str, &str)) {
        let pause = |ms| std::thread::sleep(std::time::Duration::from_millis(ms));
        // O app ajusta o tamanho do terminal logo depois de abrir.
        pause(900);
        self.screen();
        let turn = script.with_extension("vez");
        let mut menu = false;
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if std::mem::take(&mut menu) || line.trim().is_empty() {
                self.screen();
                continue;
            }
            self.heard(&line);
            log("recebeu", &line);
            let code = line.rsplit_once("[[/ORBITA ").and_then(|(_, r)| r.split_once("]]")).map_or("", |(c, _)| c);
            print!("\r\ntrabalhando (esc to interrupt)");
            let _ = std::io::stdout().flush();
            pause(600);
            // Outra abertura da mesma CLI continua o roteiro de onde parou.
            let n: usize = std::fs::read_to_string(&turn).ok().and_then(|s| s.parse().ok()).unwrap_or(0);
            let _ = std::fs::write(&turn, (n + 1).to_string());
            let all = std::fs::read_to_string(script).unwrap_or_default().replace("\r\n", "\n");
            let reply = all.split("\n===\n").nth(n).unwrap_or("Sem roteiro para esta vez.");
            menu = reply.starts_with("@menu\n");
            let reply = reply.trim_start_matches("@menu\n").trim_end().replace("{CODE}", code);
            println!("\r\n{reply}");
            self.said(n, &reply);
            if menu {
                print!("\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n");
                let _ = std::io::stdout().flush();
            } else {
                self.screen();
            }
        }
    }
}
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let exe = std::env::current_exe().unwrap();
    let name = exe.file_stem().unwrap().to_string_lossy().to_string();
    let pid = std::process::id();
    let log = |kind: &str, text: &str| {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(exe.with_file_name("registro.log"))
        {
            let _ = f.write_all(format!("{kind}\t{pid}\t{name}\t{text}\n").as_bytes());
        }
    };
    log("abriu", &args[1..].join(" "));
    // Consulta de cota, no formato de cada CLI. O saldo vem de um arquivo escrito pelo ensaio.
    let quota = || std::fs::read_to_string(exe.with_file_name(format!("cota-{name}.json")));
    if args.get(1).map(String::as_str) == Some("app-server") {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if line.contains(r#""method":"initialize""#) {
                println!(r#"{{"id":1,"result":{{}}}}"#);
            } else if line.contains("account/rateLimits/read") {
                println!(r#"{{"id":2,"result":{}}}"#, quota().unwrap_or("{}".into()));
            }
        }
        return;
    }
    if args.get(1).map(String::as_str) == Some("usage") {
        println!("{}", quota().unwrap_or("{}".into()));
        return;
    }
    let script = exe.with_file_name(format!("roteiro-{name}.txt"));
    if script.exists() {
        if let Some(actor) = Actor::new(&name, &args) {
            return actor.run(&script, log);
        }
    }
    let copied = copy(&name, &args);
    if let Some((id, _)) = &copied {
        log("copiou", id);
    }
    unsafe { SetConsoleCtrlHandler(Some(on_close), 1) };
    // Como o Claude Code de verdade: num terminal que ele não conhece, só toca se pedirem.
    let silent = name == "claude"
        && !args.windows(2).any(|w| {
            w[0] == "--settings" && w[1] == r#"{"preferredNotifChannel":"terminal_bell"}"#
        });
    println!("{name} de mentira\r\n");
    print!("> ");
    let _ = std::io::stdout().flush();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if let Some((id, file)) = &copied {
            if let Ok(mut f) = std::fs::OpenOptions::new().append(true).open(file) {
                let _ = writeln!(f, r#"{{"type":"user","sessionId":"{id}","text":{line:?}}}"#);
            }
        }
        // Depois da gravação: o ensaio usa esta linha como sinal de que terminou.
        log("recebeu", &line);
        match line.trim() {
            "/exit" => return,
            "/surda" => DEAF.store(true, std::sync::atomic::Ordering::SeqCst),
            "/sino" => {
                // Dá tempo de a pessoa ir para outra sessão, como numa tarefa de verdade.
                std::thread::sleep(std::time::Duration::from_millis(700));
                print!("Posso continuar? {}", if silent { "" } else { "\x07" });
            }
            // Link clicável como o do Claude Code: o endereço vai escondido atrás do texto.
            other if other.starts_with("/link ") => {
                print!("\x1b[2J\x1b[3;5H\x1b]8;;{}\x1b\\abrir a página\x1b]8;;\x1b\\\r\n", &other[6..]);
            }
            // Altera um arquivo da pasta em que a CLI foi aberta, como uma IA editando.
            other if other.starts_with("/grava ") => {
                let mut parts = other[7..].splitn(2, ' ');
                let (file, text) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
                println!("{}", if std::fs::write(file, format!("{text}\n")).is_ok() { "gravou" } else { "não gravou" });
            }
            "/titulo" => print!("\x1b]0;trabalhando\x07"),
            "/muito" => {
                for i in 1..=2000 {
                    println!("linha {i} com acentos: ação, coração, órbita");
                }
            }
            // Cores, linha longa, linha reescrita e tela alternativa, como as CLIs de verdade.
            "/cores" => {
                for i in 1..=600 {
                    println!("\x1b[38;5;{}m{i:>4} \x1b[1;4mação\x1b[0m {}", i % 256, "─órbita─".repeat(i % 40));
                    print!("\rtrabalhando {i}%\x1b[K\r");
                }
                print!("\x1b[?1049h\x1b[2J\x1b[Hmenu\x1b[?1049l");
                println!("cores prontas");
            }
            _ => println!("Recebido: {line}"),
        }
        print!("> ");
        let _ = std::io::stdout().flush();
    }
}
