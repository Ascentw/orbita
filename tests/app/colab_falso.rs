// Python de mentira para os ensaios do Colab. Faz o papel do Python do PC, do ambiente e da
// ponte: nenhuma rede, nenhuma conta, nenhum crédito. O ensaio manda por arquivos em COLAB_FALSO.
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
struct Lab(PathBuf);
impl Lab {
    fn text(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.0.join(name)).ok()
    }
    fn put(&self, name: &str, text: &str) {
        std::fs::write(self.0.join(name), text).unwrap();
    }
    /// Escolha do ensaio, em `cenario.txt`, uma por linha: chave=valor.
    fn say(&self, key: &str) -> Option<String> {
        let all = self.text("cenario.txt")?;
        let line = all.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix('='));
        line.map(str::to_owned)
    }
    fn log(&self, line: &str) {
        let file = std::fs::OpenOptions::new().create(true).append(true).open(self.0.join("registro.log"));
        let _ = file.unwrap().write_all(format!("{line}\n").as_bytes());
    }
    fn tally(&self, name: &str) -> usize {
        let n = self.text(name).and_then(|t| t.parse().ok()).unwrap_or(0) + 1;
        self.put(name, &n.to_string());
        n
    }
    /// nome, endereço e placa da máquina ligada.
    fn machine(&self) -> Option<Vec<String>> {
        Some(self.text("maquina.txt")?.split(' ').map(str::to_owned).collect())
    }
}
fn serve(port: &str, lab: Lab) {
    let Ok(door) = std::net::TcpListener::bind(format!("127.0.0.1:{port}")) else {
        return;
    };
    std::thread::spawn(move || {
        for s in door.incoming().flatten() {
            let mut s = s;
            let mut data = [0; 4096];
            let _ = s.read(&mut data);
            let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 15\r\nConnection: close\r\n\r\n{\"status\":\"ok\"}");
        }
    });
    std::thread::spawn(|| {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
        std::process::exit(0);
    });
    // Cai quando o ensaio manda ou quando a máquina some.
    while lab.machine().is_some() && std::fs::remove_file(lab.0.join("derruba")).is_err() {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let lab = Lab(std::env::var_os("COLAB_FALSO").expect("COLAB_FALSO").into());
    let arg = |i: usize| args.get(i).map(String::as_str).unwrap_or_default();
    match (arg(1), arg(2)) {
        ("-c", _) => return println!("orbita 64"),
        ("-m", "venv") => {
            lab.log("venv");
            let bin = Path::new(arg(3)).join("Scripts");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::copy(std::env::current_exe().unwrap(), bin.join("python.exe")).unwrap();
            return;
        }
        ("-m", "pip") => {
            lab.log(&args[2..].join(" "));
            std::process::exit(lab.say("pip").is_some() as i32);
        }
        _ => {}
    }
    // -I ponte.py PASTA COMANDO ...
    let command = arg(3);
    let rest: Vec<&str> = args.iter().skip(4).map(String::as_str).collect();
    lab.log(&format!("{command} {}", rest.join(" ")));
    let error = |code: &str| {
        println!(r#"{{"erro":"{code}"}}"#);
        std::process::exit(1)
    };
    if command == "entrar" {
        print!("Cole o código aqui e aperte Enter: ");
        let _ = std::io::stdout().flush();
        let mut line = String::new();
        let _ = std::io::stdin().lock().read_line(&mut line);
        if line.trim().starts_with("4/") {
            lab.put("login", "sim");
            println!("Pronto.");
        }
        return;
    }
    if let Some(code) = lab.say(&format!("erro_{command}")) {
        if code == "lixo" {
            return print!("{}", "[colab] texto solto ".repeat(9000));
        }
        error(&code);
    }
    let signed = lab.text("login").is_some();
    if !signed && !matches!(command, "conta" | "sair" | "chave") {
        error("sem_login");
    }
    let on = lab.machine();
    let price = || lab.say("preco").unwrap_or("2.73".into());
    match command {
        "conta" => println!(r#"{{"entrou":{signed}}}"#),
        "sair" => {
            let _ = std::fs::remove_file(lab.0.join("login"));
            println!(r#"{{"saiu":true}}"#)
        }
        "saldo" => println!(
            r#"{{"saldo":{},"por_hora":{},"maquinas":0}}"#,
            lab.say("saldo").unwrap_or("599.5".into()),
            if on.is_some() { price() } else { "0.0".into() }
        ),
        "ligar" => {
            let tries = lab.tally("pedidos");
            if let Some(ms) = lab.say("demora") {
                std::thread::sleep(std::time::Duration::from_millis(ms.parse().unwrap()));
            }
            // vaga=3: só o terceiro pedido encontra placa. vaga=nunca: nenhum.
            let from = lab.say("vaga").map_or(1, |v| v.parse().unwrap_or(usize::MAX));
            if tries < from {
                error("sem_vaga");
            }
            let gpu = lab.say("veio").unwrap_or(rest[1].into());
            lab.put("maquina.txt", &format!("{} gpu-falsa-{tries} {gpu}", rest[0]));
            println!(r#"{{"ponto":"gpu-falsa-{tries}","placa":"{gpu}"}}"#)
        }
        "devolver" => {
            if lab.say("devolver").as_deref() == Some("presa") {
                return println!(r#"{{"devolvida":false}}"#);
            }
            if on.is_some_and(|m| m[0] == rest[0]) {
                let _ = std::fs::remove_file(lab.0.join("maquina.txt"));
            }
            println!(r#"{{"devolvida":true}}"#)
        }
        "viva" => println!(r#"{{"viva":{}}}"#, on.is_some_and(|m| m[1] == rest[1])),
        "iniciar" => println!(r#"{{"iniciou":true}}"#),
        "fase" => {
            let which = r#""modelo":"gpt-oss-20b","contexto":131072"#;
            let step = lab.tally("fases");
            match (step, lab.say("falha")) {
                (1, _) => println!(r#"{{"fase":"motor"}}"#),
                (2, Some(why)) => println!(r#"{{"fase":"falhou","motivo":"{why}"}}"#),
                (2, _) => println!(r#"{{"fase":"baixando","pct":40,{which}}}"#),
                (3, _) => println!(r#"{{"fase":"carregando",{which}}}"#),
                _ => println!(r#"{{"fase":"pronto",{which}}}"#),
            }
        }
        "chave" => println!(r#"{{"chave":true}}"#),
        "tunel" => match lab.say("tunel").as_deref() {
            Some("fechado") => {}
            Some("so-o-primeiro") if rest[3] == "forcar" => {}
            _ => serve(rest[1], lab),
        },
        _ => error("outro"),
    }
}
