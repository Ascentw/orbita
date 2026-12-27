//! Programas que o Modelo no Colab usa: o Python do PC, o ambiente próprio e a ponte.
//! Tudo passa pela ponte (`colab/ponte.py`), que responde uma linha de JSON. A resposta é dado:
//! tem limite de tamanho e de tempo, e só os campos esperados são lidos.
use serde_json::Value;
use std::{
    fs,
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

pub const PACKAGE: &str = "google-colab-cli==0.8.1";
const BRIDGE: &str = include_str!("../colab/ponte.py");
const REMOTE: &str = include_str!("../colab/remoto.py");
const NO_WINDOW: u32 = 0x08000000;
const MOST: u64 = 64 * 1024;

/// Motivo de uma falha, sempre desta lista. O texto do programa nunca chega à tela.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    SignIn,
    NoRoom,
    Refused,
    Limit,
    Denied,
    Uncertain,
    Gone,
    Network,
    NoSsh,
    Slow,
    Other,
}
impl Fault {
    fn from_code(code: &str) -> Self {
        match code {
            "sem_login" => Self::SignIn,
            "sem_vaga" => Self::NoRoom,
            "recusada" => Self::Refused,
            "limite" => Self::Limit,
            "sem_permissao" => Self::Denied,
            "incerto" => Self::Uncertain,
            "sumiu" => Self::Gone,
            "rede" => Self::Network,
            "sem_ssh" => Self::NoSsh,
            _ => Self::Other,
        }
    }
    pub fn text(self) -> &'static str {
        match self {
            Self::SignIn => "O login do Google não vale mais. Entre de novo.",
            Self::NoRoom => "Sem vaga para esta placa agora.",
            Self::Refused => "O Google não liberou esta placa para a sua conta.",
            Self::Limit => "O Google recusou: há máquinas demais abertas ou um limite temporário.",
            Self::Denied => {
                "O Google negou o acesso. Confira a conta em colab.research.google.com."
            }
            Self::Uncertain => "O pedido falhou no meio e não deu para saber se a placa ligou.",
            Self::Gone => "O Google desligou a placa.",
            Self::Network => "Sem conexão com o Colab. Confira a internet.",
            Self::NoSsh => "O Windows está sem o cliente OpenSSH. Ative em Recursos opcionais.",
            Self::Slow => "O Colab demorou demais para responder.",
            Self::Other => "O Colab respondeu algo que o Órbita não reconhece.",
        }
    }
}

#[derive(Clone)]
pub struct Tools {
    pub dir: PathBuf,
    /// Pastas em que cada subpasta `Python3xx` é uma instalação.
    pub roots: Vec<PathBuf>,
    /// Só os testes usam.
    pub vars: Vec<(String, String)>,
}
/// Nome de máquina que vai para argumento e volta do Google.
pub fn plain(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 160
        && !text.starts_with('-')
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
pub struct Balance {
    pub left: f64,
    pub rate: f64,
}
/// Ligação aberta. Soltar fecha: a ponte encerra o ssh quando a entrada dela termina.
pub struct Tunnel(Child);
impl Tunnel {
    pub fn alive(&mut self) -> bool {
        matches!(self.0.try_wait(), Ok(None))
    }
}
impl Drop for Tunnel {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let end = Instant::now() + Duration::from_secs(3);
        while self.alive() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
impl Tools {
    pub fn new(data: &Path) -> Self {
        let mut roots = vec![crate::home().join(r"AppData\Local\Programs\Python")];
        roots.extend(std::env::var_os("ProgramFiles").map(PathBuf::from));
        Self {
            dir: data.join("Colab"),
            roots,
            vars: vec![],
        }
    }
    pub fn python(&self) -> PathBuf {
        self.dir.join(r"ambiente\Scripts\python.exe")
    }
    pub fn bridge(&self) -> PathBuf {
        self.dir.join("ponte.py")
    }
    pub fn remote(&self) -> PathBuf {
        self.dir.join("remoto.py")
    }
    pub fn key(&self) -> PathBuf {
        self.dir.join("chave")
    }
    fn mark(&self) -> PathBuf {
        self.dir.join("ambiente.txt")
    }
    pub fn installed(&self) -> bool {
        self.python().is_file() && fs::read_to_string(self.mark()).is_ok_and(|v| v == PACKAGE)
    }
    fn command(&self, exe: &Path) -> Command {
        let mut command = Command::new(exe);
        command
            .current_dir(&self.dir)
            .envs(self.vars.iter().map(|(k, v)| (k, v)))
            .creation_flags(NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    }
    /// O Python 3.13 é o do ensaio. Depois dele, o mais novo a partir do 3.12.
    /// O da loja da Microsoft fica de fora: ele troca a pasta de dados por outra.
    pub fn find_python(&self) -> Option<PathBuf> {
        let mut found: Vec<(u32, PathBuf)> = self
            .roots
            .iter()
            .filter_map(|root| fs::read_dir(root).ok())
            .flat_map(|items| items.flatten())
            .filter_map(|item| {
                let name = item.file_name().to_string_lossy().to_lowercase();
                let minor: u32 = name.strip_prefix("python3")?.parse().ok()?;
                let exe = item.path().join("python.exe");
                ((12..100).contains(&minor) && exe.is_file()).then_some((minor, exe))
            })
            .collect();
        found.sort_by_key(|(minor, _)| (*minor != 13, std::cmp::Reverse(*minor)));
        fs::create_dir_all(&self.dir).ok()?;
        const CHECK: &str = "import struct,venv,ensurepip;print('orbita',struct.calcsize('P')*8)";
        found.into_iter().map(|(_, exe)| exe).find(|exe| {
            let mut command = self.command(exe);
            command.args(["-I", "-c", CHECK]);
            read(command, Duration::from_secs(20)).is_ok_and(|v| v.trim_ascii() == b"orbita 64")
        })
    }
    /// Cria o ambiente do zero. A marca só é gravada quando a ponte responde de lá.
    pub fn install(&self) -> Result<(), String> {
        const FAILED: &str = "Não deu para baixar o programa do Google. Confira a internet e o espaço em disco e tente de novo.";
        let python = self
            .find_python()
            .ok_or("Não encontrei o Python 3.12 ou mais novo neste PC.")?;
        let _ = fs::remove_file(self.mark());
        let place = self.dir.join("ambiente");
        if place.symlink_metadata().is_ok() {
            if !crate::claude::dirs(&place) {
                return Err(
                    "A pasta do ambiente do Colab virou um atalho. Confira antes de instalar."
                        .into(),
                );
            }
            fs::remove_dir_all(&place).map_err(|_| {
                "O ambiente antigo do Colab está em uso. Feche o Órbita e tente de novo."
            })?;
        }
        let mut create = self.command(&python);
        create.args(["-I", "-m", "venv"]).arg(&place);
        read(create, Duration::from_secs(240))
            .map_err(|_| "O Python não conseguiu criar o ambiente do Colab.")?;
        let mut pip = self.command(&self.python());
        // Só pacotes prontos e só do endereço oficial. Nenhuma configuração do pip da pessoa entra.
        pip.args([
            "-I",
            "-m",
            "pip",
            "install",
            "--isolated",
            "--no-input",
            "--quiet",
        ])
        .args(["--disable-pip-version-check", "--only-binary", ":all:"])
        .args(["--index-url", "https://pypi.org/simple", PACKAGE]);
        read(pip, Duration::from_secs(900)).map_err(|_| FAILED)?;
        self.ask(&["conta"], 60).map_err(|_| FAILED)?;
        fs::write(self.mark(), PACKAGE).map_err(|_| FAILED.into())
    }
    /// Os roteiros vêm dentro do app. Uma cópia alterada no disco é refeita antes de cada uso.
    fn files(&self) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        for (path, text) in [(self.bridge(), BRIDGE), (self.remote(), REMOTE)] {
            if !fs::read(&path).is_ok_and(|old| old == text.as_bytes()) {
                fs::write(path, text)?;
            }
        }
        Ok(())
    }
    fn bridged(&self, args: &[&str]) -> Command {
        let mut command = self.command(&self.python());
        command
            .arg("-I")
            .arg(self.bridge())
            .arg(&self.dir)
            .args(args);
        command
    }
    fn ask(&self, args: &[&str], seconds: u64) -> Result<Value, Fault> {
        self.files().map_err(|_| Fault::Other)?;
        reply(&read(self.bridged(args), Duration::from_secs(seconds))?)
    }
    /// Argumentos do login no terminal. Só caminhos do app, entre aspas.
    pub fn login(&self) -> Result<(PathBuf, String), String> {
        self.files().map_err(crate::err)?;
        let args = format!(
            "-I \"{}\" \"{}\" entrar",
            self.bridge().display(),
            self.dir.display()
        );
        Ok((self.python(), args))
    }
    pub fn signed(&self) -> Result<bool, Fault> {
        self.ask(&["conta"], 60)?["entrou"]
            .as_bool()
            .ok_or(Fault::Other)
    }
    pub fn sign_out(&self) -> Result<(), Fault> {
        flag(self.ask(&["sair"], 60)?, "saiu")
    }
    pub fn balance(&self) -> Result<Balance, Fault> {
        let v = self.ask(&["saldo"], 90)?;
        let number = |key: &str| {
            let n = v[key]
                .as_f64()
                .filter(|n| n.is_finite() && *n >= 0. && *n < 1e7);
            n.ok_or(Fault::Other)
        };
        Ok(Balance {
            left: number("saldo")?,
            rate: number("por_hora")?,
        })
    }
    /// Devolve o endereço da máquina e a placa que veio de verdade.
    pub fn power_on(&self, name: &str, gpu: &str, shape: &str) -> Result<(String, String), Fault> {
        // Cortar o pedido no meio deixaria a dúvida se ligou. O programa desiste antes disto.
        let v = self.ask(&["ligar", name, gpu, shape], 700)?;
        let field = |key: &str| v[key].as_str().filter(|s| plain(s)).map(str::to_owned);
        match (field("ponto"), field("placa")) {
            (Some(point), Some(gpu)) => Ok((point, gpu)),
            _ => Err(Fault::Uncertain),
        }
    }
    /// Verdadeiro só quando a lista do Google não tem mais a máquina.
    pub fn give_back(&self, name: &str, point: &str) -> Result<bool, Fault> {
        let mut args = vec!["devolver", name];
        if !point.is_empty() {
            args.push(point);
        }
        self.ask(&args, 240)?["devolvida"]
            .as_bool()
            .ok_or(Fault::Other)
    }
    pub fn there(&self, name: &str, point: &str) -> Result<bool, Fault> {
        self.ask(&["viva", name, point], 90)?["viva"]
            .as_bool()
            .ok_or(Fault::Other)
    }
    pub fn begin(&self, name: &str, model: &str, seconds: u64) -> Result<(), Fault> {
        let script = self.remote();
        let script = script.to_str().ok_or(Fault::Other)?;
        let v = self.ask(&["iniciar", name, script, model, &seconds.to_string()], 240)?;
        flag(v, "iniciou")
    }
    pub fn stage(&self, name: &str) -> Result<Value, Fault> {
        self.ask(&["fase", name], 90)
    }
    pub fn make_key(&self) -> Result<(), Fault> {
        let key = self.key();
        flag(
            self.ask(&["chave", key.to_str().ok_or(Fault::Other)?], 90)?,
            "chave",
        )
    }
    pub fn tunnel(&self, name: &str, port: u16, force: bool) -> Result<Tunnel, Fault> {
        self.files().map_err(|_| Fault::Other)?;
        let (key, port) = (self.key(), port.to_string());
        let key = key.to_str().ok_or(Fault::Other)?;
        let mode = if force { "forcar" } else { "normal" };
        let mut command = self.bridged(&["tunel", name, &port, key, mode]);
        command.stdin(Stdio::piped());
        command.spawn().map(Tunnel).map_err(|_| Fault::Other)
    }
}
fn flag(v: Value, key: &str) -> Result<(), Fault> {
    (v[key] == true).then_some(()).ok_or(Fault::Other)
}
/// Uma linha, um objeto. Qualquer coisa fora disso é uma resposta desconhecida.
pub fn reply(bytes: &[u8]) -> Result<Value, Fault> {
    let v: Value = serde_json::from_slice(bytes).map_err(|_| Fault::Other)?;
    if !v.is_object() {
        return Err(Fault::Other);
    }
    match v.get("erro") {
        Some(code) => Err(Fault::from_code(code.as_str().unwrap_or_default())),
        None => Ok(v),
    }
}
/// A saída inteira, com limite. Um código de saída ruim ainda pode trazer o motivo na resposta.
fn read(mut command: Command, limit: Duration) -> Result<Vec<u8>, Fault> {
    let mut child = command
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| Fault::Other)?;
    let pipe = child.stdout.take().ok_or(Fault::Other)?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut pipe = pipe;
        let mut data = Vec::new();
        let ok = (&mut pipe).take(MOST + 1).read_to_end(&mut data).is_ok();
        // O resto é lido e descartado. Fechar antes travaria ou derrubaria o programa.
        let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        let _ = tx.send((ok && data.len() as u64 <= MOST).then_some(data));
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < limit => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Fault::Slow);
            }
        }
    };
    let data = rx.recv_timeout(Duration::from_secs(5)).ok().flatten();
    let data = data.ok_or(Fault::Other)?;
    if !status.success() && !matches!(reply(&data), Err(fault) if fault != Fault::Other) {
        return Err(Fault::Other);
    }
    Ok(data)
}
/// O motor responde do outro lado do túnel?
pub fn healthy(port: u16) -> bool {
    let ask = || -> std::io::Result<bool> {
        let place = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        let mut s = std::net::TcpStream::connect_timeout(&place, Duration::from_secs(2))?;
        s.set_read_timeout(Some(Duration::from_secs(5)))?;
        s.write_all(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")?;
        let mut head = [0; 12];
        s.read_exact(&mut head)?;
        Ok(head.starts_with(b"HTTP/1.") && head.ends_with(b" 200"))
    };
    ask().unwrap_or(false)
}
/// Porta livre neste instante, só na própria máquina.
pub fn free_port() -> Option<u16> {
    let probe = std::net::TcpListener::bind(("127.0.0.1", 0)).ok()?;
    probe.local_addr().ok().map(|a| a.port())
}
