//! Session selection for metering. No global config updates, HTTP listeners,
//! shell input from a project, or heuristic "most recent file" selection.
use crate::{claude, wide};
use std::{
    io::Read,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc, Mutex,
    },
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, INVALID_HANDLE_VALUE},
    Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG},
    System::Memory::*,
};

pub(crate) fn random_id() -> Option<String> {
    let mut b = [0u8; 16];
    if unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            b.as_mut_ptr(),
            16,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    } != 0
    {
        return None;
    }
    b[6] = b[6] & 15 | 64;
    b[8] = b[8] & 63 | 128;
    let s = format!("{:032x}", u128::from_be_bytes(b));
    Some(format!(
        "{}-{}-{}-{}-{}",
        &s[..8],
        &s[8..12],
        &s[12..16],
        &s[16..20],
        &s[20..]
    ))
}

// The AGY status command receives JSON on stdin. The sole value shared with
// the desktop process is the conversation UUID, in a per-launch RAM slot.
// Once the conversation changes the slot is permanently invalid.
struct Slot(OwnedHandle);
fn slot_name(key: &str) -> Vec<u16> {
    wide(format!(r"Local\OrbitaMeter_{key}"))
}
impl Slot {
    fn create(key: &str) -> Option<Self> {
        unsafe {
            let h = CreateFileMappingW(
                INVALID_HANDLE_VALUE,
                std::ptr::null(),
                PAGE_READWRITE,
                0,
                37,
                slot_name(key).as_ptr(),
            );
            if h.is_null() {
                return None;
            }
            let existed = GetLastError() == ERROR_ALREADY_EXISTS;
            let slot = Self(OwnedHandle::from_raw_handle(h));
            (!existed).then_some(slot)
        }
    }
    fn access(&self, write: Option<&str>) -> Option<String> {
        unsafe {
            let view = MapViewOfFile(self.0.as_raw_handle(), FILE_MAP_WRITE, 0, 0, 37);
            if view.Value.is_null() {
                return None;
            }
            let bytes = &*view.Value.cast::<[AtomicU8; 37]>();
            let state = &bytes[0];
            let read = || {
                bytes[1..]
                    .iter()
                    .map(|v| v.load(Ordering::Relaxed))
                    .collect::<Vec<_>>()
            };
            if let Some(id) = write.filter(|id| claude::uuid(id)) {
                match state.compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire) {
                    Ok(_) => {
                        for (v, b) in bytes[1..].iter().zip(id.bytes()) {
                            v.store(b, Ordering::Relaxed)
                        }
                        state.store(2, Ordering::Release);
                    }
                    Err(2) if read() != id.as_bytes() => state.store(3, Ordering::Release),
                    _ => {}
                }
            }
            let data = (state.load(Ordering::Acquire) == 2).then(read);
            UnmapViewOfFile(view);
            String::from_utf8(data?).ok().filter(|id| claude::uuid(id))
        }
    }
}
#[derive(serde::Deserialize)]
struct Status {
    conversation_id: String,
}
fn publish(key: &str, data: impl Read) -> Option<()> {
    if !claude::uuid(key) {
        return None;
    }
    let status: Status = serde_json::from_reader(data.take(256 * 1024)).ok()?;
    if !claude::uuid(&status.conversation_id) {
        return None;
    }
    let h = unsafe { OpenFileMappingW(FILE_MAP_WRITE, 0, slot_name(key).as_ptr()) };
    if h.is_null() {
        return None;
    }
    let slot = Slot(unsafe { OwnedHandle::from_raw_handle(h) });
    slot.access(Some(&status.conversation_id));
    Some(())
}
const FLAG: &str = "--orbita-agy-id";
fn asked(args: &[std::ffi::OsString]) -> Option<Option<std::ffi::OsString>> {
    // O caminho do app pode chegar partido nos espaços, então a posição não é fixa.
    let at = args.iter().skip(1).position(|a| a == FLAG)? + 1;
    Some(args.get(at + 1).cloned())
}
pub fn helper() -> bool {
    let args: Vec<_> = std::env::args_os().collect();
    let Some(key) = asked(&args) else {
        return false;
    };
    if let Some(k) = key {
        let _ = publish(&k.to_string_lossy(), std::io::stdin().lock());
    }
    true
}
fn command(path: &str, key: &str) -> String {
    // Sem aspas: o AGY as entregaria ao cmd.exe como \", e o programa não abriria.
    // O circunflexo mantém o espaço dentro do caminho. O resto já foi recusado antes.
    format!("{} --orbita-agy-id {key}", path.replace(' ', "^ "))
}
fn unambiguous(path: &str) -> bool {
    // Não entregar ao cmd uma linha com outro programa possível antes do espaço.
    // Uma falha de acesso também impede confirmar qual executável seria chamado.
    path.match_indices(' ').all(|(space, _)| {
        let prefix = &path[..space];
        ["", ".exe", ".com", ".bat", ".cmd"].iter().all(|ext| {
            match std::fs::symlink_metadata(format!("{prefix}{ext}")) {
                Ok(info) => info.is_dir(),
                Err(e) => e.kind() == std::io::ErrorKind::NotFound,
            }
        })
    })
}
fn settings(path: &str, key: &str) -> Option<String> {
    // AGY invokes cmd.exe on Windows. Refuse shell metacharacters, network
    // paths and interpolations. Pass only the app's executable and nonce.
    if !path.is_ascii()
        || path.as_bytes().get(1..3) != Some(b":\\")
        || !path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" -_.:\\\\".contains(&b))
        || !claude::uuid(key)
        || !unambiguous(path)
    {
        return None;
    }
    let command = command(path, key);
    let json=serde_json::json!({"statusLine":{"type":"command","command":command,"stack_with_default":true}}).to_string();
    // Quote exactly one argument for CreateProcessW.
    let mut escaped = String::new();
    let mut bs = 0;
    for c in json.chars() {
        if c == '\\' {
            bs += 1;
            continue;
        }
        escaped.push_str(&"\\".repeat(if c == '"' { 2 * bs + 1 } else { bs }));
        bs = 0;
        escaped.push(c);
    }
    Some(format!(" --settings \"{escaped}\""))
}

#[derive(Clone)]
pub struct Identity(Arc<Source>);
enum Source {
    Claude(String),
    Codex(Mutex<Option<String>>),
    Agy(Slot),
}
impl Identity {
    pub fn new(agent: &str, args: &mut String) -> Option<Self> {
        let source = match agent {
            "claude" => {
                let id = random_id()?;
                args.push_str(&format!(" --session-id {id}"));
                Source::Claude(id)
            }
            "codex" => {
                args.push_str(r#" -c tui.status_line=[\"thread-id\",\"model-with-reasoning\",\"context-remaining\"]"#);
                Source::Codex(Mutex::new(None))
            }
            "agy" => {
                let key = random_id()?;
                let slot = Slot::create(&key)?;
                args.push_str(&settings(std::env::current_exe().ok()?.to_str()?, &key)?);
                Source::Agy(slot)
            }
            _ => return None,
        };
        Some(Self(Arc::new(source)))
    }
    pub fn set_codex(&self, id: &str) {
        if !claude::uuid(id) {
            return;
        }
        if let Source::Codex(slot) = self.0.as_ref() {
            if let Ok(mut v) = slot.lock() {
                if v.is_none() {
                    *v = Some(id.to_owned())
                } else if v.as_deref() != Some(id) {
                    *v = Some(String::new())
                }
            }
        }
    }
    #[cfg(test)]
    pub fn pretend(&self, id: &str) {
        self.set_codex(id);
        if let Source::Agy(slot) = self.0.as_ref() {
            slot.access(Some(id));
        }
    }
    pub fn get(&self) -> Option<String> {
        match self.0.as_ref() {
            Source::Claude(id) => Some(id.clone()),
            Source::Codex(slot) => slot.lock().ok()?.clone().filter(|id| claude::uuid(id)),
            Source::Agy(slot) => slot.access(None),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_status_and_thread_switch() {
        let a = random_id().unwrap();
        let b = random_id().unwrap();
        let one = Slot::create(&a).unwrap();
        let two = Slot::create(&b).unwrap();
        assert!(publish(&a, &b"{\"conversation_id\":\"../../bad\"}"[..]).is_none());
        let data = |id: &str| {
            serde_json::json!({"conversation_id":id,"conversation_title":"ignore"}).to_string()
        };
        publish(&a, data(&b).as_bytes()).unwrap();
        assert_eq!(one.access(None).as_ref(), Some(&b));
        assert!(two.access(None).is_none());
        publish(&a, data(&a).as_bytes()).unwrap();
        assert!(one.access(None).is_none());
        let mut args = String::new();
        let c = Identity::new("codex", &mut args).unwrap();
        c.set_codex(&b);
        assert_eq!(c.get().unwrap(), b);
        c.set_codex(&a);
        assert!(c.get().is_none());
        let id = Identity::new("claude", &mut args).unwrap();
        assert!(claude::uuid(&id.get().unwrap()));
    }
    #[test]
    fn only_fixed_shell_safe_status_commands() {
        let key = random_id().unwrap();
        for path in [
            r"\\server\a.exe",
            r"C:\%PATH%\a.exe",
            r"C:\x & echo\a.exe",
            r"C:\Windows|a.exe",
            r"C:\Folder^ two\a.exe",
        ] {
            assert!(settings(path, &key).is_none());
        }
        let root = crate::tests::Scratch::new();
        let exe = root.dir("My Folder").join("Orbita.exe");
        let path = exe.to_str().unwrap();
        assert_eq!(status_line(path, &key), command(path, &key));
    }
    fn status_line(path: &str, key: &str) -> String {
        let args = settings(path, key).unwrap();
        let mut n = 0;
        unsafe {
            let p = windows_sys::Win32::UI::Shell::CommandLineToArgvW(
                wide(format!("agy{args}")).as_ptr(),
                &mut n,
            );
            assert!(!p.is_null() && n == 3);
            let buf = *p.add(2);
            let len = (0..4000).find(|n| *buf.add(*n) == 0).unwrap();
            let text = String::from_utf16(std::slice::from_raw_parts(buf, len)).unwrap();
            windows_sys::Win32::Foundation::LocalFree(p.cast());
            let v: serde_json::Value = serde_json::from_str(&text).unwrap();
            v["statusLine"]["command"].as_str().unwrap().to_owned()
        }
    }
    #[test]
    fn key_is_found_when_the_path_arrives_in_pieces() {
        let args = |list: &[&str]| -> Vec<_> { list.iter().map(|a| a.into()).collect() };
        // Sem aspas possíveis, o Windows parte o caminho nos espaços.
        let split = [r"D:\AI", r"Workspace\Orbita.exe", FLAG, "chave"];
        assert_eq!(asked(&args(&split)), Some(Some("chave".into())));
        assert_eq!(
            asked(&args(&["Orbita.exe", FLAG, "chave"])),
            Some(Some("chave".into()))
        );
        // Comando pela metade: não informa nada e também não abre o app.
        assert_eq!(asked(&args(&["Orbita.exe", FLAG])), Some(None));
        assert_eq!(asked(&args(&["Orbita.exe"])), None);
    }
    /// O AGY entrega o comando ao cmd.exe com o escape comum do Windows, que o cmd não
    /// entende: aspas viram \" e o programa não abre. Aqui o comando roda de verdade.
    #[test]
    fn status_command_runs_the_way_agy_runs_it() {
        let root = crate::tests::Scratch::new();
        let dir = root.dir("Pasta com espaco");
        let exe = dir.join("Orbita Teste.exe");
        std::fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
        let key = random_id().unwrap();
        let path = exe.to_str().unwrap();
        let line = status_line(path, &key);
        let cmd = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\cmd.exe");
        let out = std::process::Command::new(cmd)
            .current_dir(&dir)
            .args(["/d", "/c", &line])
            .output()
            .unwrap();
        // O próprio executável de testes abre e reclama da opção que não conhece.
        let said = String::from_utf8_lossy(&out.stderr);
        assert!(said.contains("orbita-agy-id'"), "{line}: {said}");
        // Um arquivo inerte de prefixo basta para impedir a emissão do comando.
        for prefix in [root.0.join("Pasta.exe"), dir.join("Orbita.exe")] {
            std::fs::write(&prefix, b"prefixo inerte").unwrap();
            assert!(settings(path, &key).is_none());
            std::fs::remove_file(prefix).unwrap();
        }
    }
}
