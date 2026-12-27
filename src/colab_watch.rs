//! Placa ligada: o registro em disco, a vaga única e o vigia que devolve quando o Órbita some.
use crate::{
    colab_tools::{plain, Fault, Tools},
    runs, wide,
};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateMutexW, OpenProcess, WaitForSingleObject},
};

const SYNCHRONIZE: u32 = 0x0010_0000;
const FLAG: &str = "--orbita-colab-vigia";
const READY: &str = "orbita-vigia-pronto";
/// Uma placa por vez no PC, seja qual for a janela ou a edição do Órbita.
pub const SLOT: &str = r"Local\Orbita_placa_colab";
/// Depois disto, um pedido interrompido já terminou de um jeito ou de outro.
const IN_FLIGHT: u64 = 720_000;

/// Gravado antes do pedido, para nunca haver placa ligada sem registro. Sem segredo nenhum.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Card {
    pub name: String,
    pub gpu: String,
    /// Endereço que o Google deu à máquina. Vazio enquanto o pedido não voltou.
    #[serde(default)]
    pub point: String,
    pub asked: u64,
    /// Começo da conta, em milissegundos. Zero enquanto não ligou.
    #[serde(default)]
    pub since: u64,
    #[serde(default)]
    pub deadline: u64,
    #[serde(default)]
    pub price: f64,
    #[serde(default)]
    pub minutes: u64,
}
impl Card {
    pub fn file(dir: &Path) -> PathBuf {
        dir.join("ligada.json")
    }
    pub fn save(&self, dir: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec(self).map_err(crate::err)?;
        crate::store::publish(&Self::file(dir), &bytes)
    }
    pub fn read(dir: &Path) -> Result<Option<Self>, String> {
        let file = match fs::File::open(Self::file(dir)) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let mut data = Vec::new();
        file.take(8192).read_to_end(&mut data).map_err(crate::err)?;
        let card: Self = serde_json::from_slice(&data).map_err(crate::err)?;
        if !plain(&card.name) || !(card.point.is_empty() || plain(&card.point)) {
            return Err("registro inválido".into());
        }
        Ok(Some(card))
    }
    /// Apaga só o próprio registro. Outro nome é de uma placa mais nova.
    pub fn forget(&self, dir: &Path) {
        if matches!(Self::read(dir), Ok(Some(c)) if c.name == self.name) {
            let _ = fs::remove_file(Self::file(dir));
        }
    }
    /// Devolve e confirma. Um pedido sem resposta pode ligar mais tarde, então espera a certeza.
    pub fn give_back(&self, tools: &Tools) -> Result<bool, Fault> {
        let gone = tools.give_back(&self.name, &self.point)?;
        Ok(gone && !(self.point.is_empty() && self.pending()))
    }
    fn pending(&self) -> bool {
        self.asked > 0 && runs::now() < self.asked + IN_FLIGHT
    }
}

pub struct Slot(#[allow(dead_code)] OwnedHandle);
impl Slot {
    fn open(name: &str) -> Option<(Self, bool)> {
        unsafe {
            let raw = CreateMutexW(std::ptr::null(), 0, wide(name).as_ptr());
            if raw.is_null() {
                return None;
            }
            let existed = GetLastError() == ERROR_ALREADY_EXISTS;
            Some((Self(OwnedHandle::from_raw_handle(raw)), existed))
        }
    }
    /// O vigia da placa anterior ainda leva um instante para sair, daí a espera.
    pub fn take(name: &str, wait: Duration) -> Option<Self> {
        let end = Instant::now() + wait;
        loop {
            if let Some((slot, false)) = Self::open(name) {
                return Some(slot);
            }
            if Instant::now() >= end {
                return None;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

/// Como abrir o vigia. O app usa o próprio executável; os testes usam o binário de teste.
#[derive(Clone)]
pub struct Launcher {
    pub exe: PathBuf,
    pub before: Vec<OsString>,
    pub vars: Vec<(String, String)>,
}
impl Launcher {
    pub fn app() -> Option<Self> {
        Some(Self {
            exe: std::env::current_exe().ok()?,
            before: vec![],
            vars: vec![],
        })
    }
    /// Só volta depois que o vigia disse que está de olho neste processo.
    pub fn watch(&self, dir: &Path, slot: &str) -> Option<Child> {
        const NO_WINDOW: u32 = 0x0800_0000;
        const BREAKAWAY: u32 = 0x0100_0000;
        let spawn = |flags| {
            Command::new(&self.exe)
                .args(&self.before)
                .args([FLAG, &std::process::id().to_string()])
                .arg(dir)
                .arg(slot)
                .envs(self.vars.iter().map(|(k, v)| (k, v)))
                .current_dir(dir)
                .creation_flags(flags)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
        };
        // Fora do grupo de quem abriu o Órbita, para sobreviver a ele quando o Windows deixar.
        let mut child = spawn(NO_WINDOW | BREAKAWAY)
            .or_else(|_| spawn(NO_WINDOW))
            .ok()?;
        let out = child.stdout.take()?;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let lines = BufReader::new(out.take(8192)).lines().map_while(Result::ok);
            let _ = tx.send(lines.into_iter().any(|line| line.ends_with(READY)));
        });
        if rx.recv_timeout(Duration::from_secs(10)) == Ok(true) {
            return Some(child);
        }
        let _ = child.kill();
        let _ = child.wait();
        None
    }
}

pub struct Rounds {
    pub tick: Duration,
    /// Folga para o próprio Órbita devolver no limite.
    pub grace: u64,
    /// Espera depois da primeira falha. Dobra até um minuto.
    pub retry: Duration,
    pub most: Duration,
}
impl Default for Rounds {
    fn default() -> Self {
        Self {
            tick: Duration::from_secs(2),
            grace: 30_000,
            retry: Duration::from_secs(5),
            most: Duration::from_secs(6 * 3600),
        }
    }
}
/// Processo separado. Aberto pelo app com `--orbita-colab-vigia PID PASTA VAGA`.
pub fn helper() -> bool {
    let args: Vec<_> = std::env::args_os().collect();
    if args.get(1).is_none_or(|a| a != FLAG) {
        return false;
    }
    if let [_, _, pid, dir, slot] = &args[..] {
        let tools = Tools {
            dir: dir.into(),
            roots: vec![],
            vars: vec![],
        };
        let pid = pid.to_string_lossy().parse().unwrap_or(0);
        watch(
            pid,
            &tools,
            &slot.to_string_lossy(),
            &Rounds::default(),
            |text| {
                let text = text.to_owned();
                std::thread::spawn(move || crate::msg(&text).show());
            },
        );
    }
    true
}
pub const HOW_TO_STOP: &str = "Abra colab.research.google.com, clique em Ambiente de execução, depois em Gerenciar sessões, e encerre a máquina com placa.";

pub fn watch(owner: u32, tools: &Tools, slot: &str, rounds: &Rounds, tell: impl Fn(&str)) {
    let raw = unsafe { OpenProcess(SYNCHRONIZE, 0, owner) };
    if raw.is_null() {
        return;
    }
    let owner = unsafe { OwnedHandle::from_raw_handle(raw) };
    let dead = |wait: Duration| unsafe {
        WaitForSingleObject(owner.as_raw_handle(), wait.as_millis() as u32) == WAIT_OBJECT_0
    };
    let Ok(Some(first)) = Card::read(&tools.dir) else {
        return;
    };
    // Segura a vaga: outra janela não liga uma segunda placa enquanto esta não voltar.
    let _slot = Slot::open(slot);
    println!("\n{READY}");
    let _ = std::io::stdout().flush();
    let (mut fails, mut since) = (0u32, None);
    loop {
        let alone = dead(rounds.tick);
        if alone {
            // Com o dono morto a espera acima volta na hora.
            std::thread::sleep(rounds.tick);
        }
        let card = match Card::read(&tools.dir) {
            Ok(Some(card)) if card.name == first.name => card,
            Ok(_) => return,
            Err(_) => continue,
        };
        let late = card.deadline > 0 && runs::now() >= card.deadline + rounds.grace;
        if !alone && !late {
            continue;
        }
        if card.give_back(tools) == Ok(true) {
            card.forget(&tools.dir);
            return;
        }
        // Um pedido ainda no ar não é uma falha. Só repete a pergunta.
        if card.point.is_empty() && card.pending() {
            continue;
        }
        fails += 1;
        if fails == 3 && alone {
            tell(&format!("O Órbita fechou e não conseguiu confirmar a devolução da placa do Colab. Ela pode continuar gastando créditos. Vou seguir tentando.\n\n{HOW_TO_STOP}"));
        }
        if since.get_or_insert_with(Instant::now).elapsed() > rounds.most {
            return;
        }
        let pause = (rounds.retry * 2u32.pow(fails.min(5) - 1)).min(Duration::from_secs(60));
        let end = Instant::now() + pause;
        // Em fatias: sem registro, larga a vaga logo em vez de dormir até o fim.
        while Instant::now() < end && !matches!(Card::read(&tools.dir), Ok(None)) {
            std::thread::sleep(rounds.tick.min(pause));
        }
    }
}
