//! Windows pseudoconsole with a kill-on-close job and independent input/output pumps.
use super::wide;
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Read, Write},
    mem::size_of,
    os::windows::ffi::OsStrExt,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::System::{Console::*, JobObjects::*, Pipes::CreatePipe, Threading::*};
pub const CLAUDE_PRIVACY: [(&str, &str); 3] = [
    ("DISABLE_TELEMETRY", "1"),
    ("DISABLE_ERROR_REPORTING", "1"),
    ("CLAUDE_CODE_ENABLE_TELEMETRY", "0"),
];
// CreateProcessW expects a case-insensitively sorted Unicode environment,
// with a second NUL after the last variable. Never mutate the app's environment.
fn environment_with(
    parent: impl Iterator<Item = (OsString, OsString)>,
    vars: &[(&str, &str)],
) -> Vec<u16> {
    let mut entries: Vec<_> = parent
        .filter(|(key, _)| !vars.iter().any(|(k, _)| key.eq_ignore_ascii_case(k)))
        .collect();
    entries.extend(vars.iter().map(|(k, v)| (k.into(), v.into())));
    entries.sort_by_cached_key(|(k, _)| k.to_string_lossy().to_uppercase());
    let mut block = Vec::new();
    for (key, value) in entries {
        block.extend(key.encode_wide());
        block.push('=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}
fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn pipes() -> io::Result<(File, File)> {
    let (mut r, mut w) = (null_mut(), null_mut());
    unsafe {
        check(CreatePipe(&mut r, &mut w, null(), 0))?;
        Ok((File::from_raw_handle(r), File::from_raw_handle(w)))
    }
}
fn size(c: i16, r: i16) -> COORD {
    COORD {
        X: c.clamp(10, 500),
        Y: r.clamp(3, 250),
    }
}
struct Console(HPCON);
impl Drop for Console {
    fn drop(&mut self) {
        unsafe { ClosePseudoConsole(self.0) }
    }
}
/// Quanto a CLI tem para registrar o fim da conversa antes de ser derrubada.
pub const GRACE: Duration = Duration::from_millis(3500);
/// Limite para a janela do app fechar, com qualquer número de sessões.
pub const LEAVE: Duration = Duration::from_millis(4000);

/// A CLI e tudo o que ela abriu. Cai sozinho se o app fechar ou travar.
struct Job(OwnedHandle);
impl Job {
    fn kill(&self) {
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 0) };
    }
    fn empty(&self) -> bool {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        let ok = unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as _,
                size_of_val(&info) as u32,
                null_mut(),
            )
        };
        ok != 0 && info.ActiveProcesses == 0
    }
    /// `false` se o prazo acabou com algum processo vivo.
    fn wait_empty(&self, limit: Option<Duration>) -> bool {
        let start = Instant::now();
        while !self.empty() {
            if limit.is_some_and(|limit| start.elapsed() >= limit) {
                return false;
            }
            thread::sleep(Duration::from_millis(20));
        }
        true
    }
}
pub struct Pty {
    pub tx: mpsc::Sender<String>,
    console: Arc<Mutex<Option<Console>>>,
    job: Arc<Job>,
    closing: Arc<AtomicBool>,
}
impl Drop for Pty {
    fn drop(&mut self) {
        self.stop();
    }
}
impl Pty {
    /// Derruba na hora. É a parada de segurança, e vale também durante um fechamento com calma.
    pub fn stop(&mut self) {
        self.job.kill();
    }
    /// Avisa a CLI pelo terminal, como ao fechar a janela dele, e só derruba quem passar do prazo.
    /// Volta na hora. O fim chega pelo aviso de sempre, quando não sobrar processo.
    pub fn close(&mut self) {
        if self.closing.swap(true, Ordering::SeqCst) {
            return;
        }
        // Nada mais entra. Um rascunho enviado agora falha em vez de sumir.
        self.tx = mpsc::channel().0;
        let console = self.console.lock().unwrap().take();
        // Em Windows mais antigos, fechar o terminal só volta quando a CLI sai.
        thread::spawn(move || drop(console));
        let job = self.job.clone();
        thread::spawn(move || {
            if !job.wait_empty(Some(GRACE)) {
                job.kill();
            }
        });
    }
    pub fn closing(&self) -> bool {
        self.closing.load(Ordering::SeqCst)
    }
    pub fn resize(&self, c: i16, r: i16) {
        if let Some(h) = self.console.lock().unwrap().as_ref() {
            unsafe {
                ResizePseudoConsole(h.0, size(c, r));
            }
        }
    }
    #[cfg(test)]
    pub fn launch(
        exe: &Path,
        args: &str,
        dir: &Path,
        out: impl Fn(Vec<u8>) + Send + 'static,
        end: impl FnOnce(u32) + Send + 'static,
    ) -> io::Result<Self> {
        Self::launch_filtered(exe, args, dir, &[], out, end)
    }
    /// `vars` valem só para este processo e para os que ele abrir.
    pub fn launch_filtered(
        exe: &Path,
        args: &str,
        dir: &Path,
        vars: &[(&str, &str)],
        out: impl Fn(Vec<u8>) + Send + 'static,
        end: impl FnOnce(u32) + Send + 'static,
    ) -> io::Result<Self> {
        let (stdin, mut writer) = pipes()?;
        let (mut reader, stdout) = pipes()?;
        let mut hp = 0;
        // Only direct executable paths + fixed application-owned flags. No shell.
        let (console, job, proc) = unsafe {
            let hr = CreatePseudoConsole(
                size(88, 27),
                stdin.as_raw_handle(),
                stdout.as_raw_handle(),
                0,
                &mut hp,
            );
            if hr < 0 {
                return Err(io::Error::from_raw_os_error(hr));
            }
            let con = Console(hp);
            drop((stdin, stdout));
            let handle = CreateJobObjectW(null(), null());
            check((!handle.is_null()) as i32)?;
            let job = OwnedHandle::from_raw_handle(handle);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            check(SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as _,
                size_of_val(&limits) as u32,
            ))?;
            let mut sz = 0;
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut sz);
            let mut storage = vec![0usize; sz.div_ceil(size_of::<usize>())];
            let mut si = STARTUPINFOEXW::default();
            si.StartupInfo.cb = size_of_val(&si) as _;
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.lpAttributeList = storage.as_mut_ptr().cast();
            let list = si.lpAttributeList;
            check(InitializeProcThreadAttributeList(list, 1, 0, &mut sz))?;
            let mut pi = PROCESS_INFORMATION::default();
            let mut cmd = wide(format!("\"{}\" {}", exe.display(), args));
            let mut child_env =
                (!vars.is_empty()).then(|| environment_with(std::env::vars_os(), vars));
            let mut flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED;
            let environment = if let Some(block) = child_env.as_ref() {
                flags |= CREATE_UNICODE_ENVIRONMENT;
                block.as_ptr().cast()
            } else {
                null()
            };
            let created = check(UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as _,
                hp as _,
                size_of::<HPCON>(),
                null_mut(),
                null(),
            ))
            .and_then(|_| {
                check(CreateProcessW(
                    wide(exe).as_ptr(),
                    cmd.as_mut_ptr(),
                    null(),
                    null(),
                    0,
                    flags,
                    environment,
                    wide(dir).as_ptr(),
                    &si.StartupInfo,
                    &mut pi,
                ))
            });
            if let Some(block) = child_env.as_mut() {
                block.fill(0)
            }
            DeleteProcThreadAttributeList(list);
            created?;
            let proc = OwnedHandle::from_raw_handle(pi.hProcess);
            let _thread = OwnedHandle::from_raw_handle(pi.hThread);
            if AssignProcessToJobObject(handle, pi.hProcess) == 0
                || ResumeThread(pi.hThread) == u32::MAX
            {
                let err = io::Error::last_os_error();
                TerminateProcess(pi.hProcess, 1);
                return Err(err);
            }
            (Arc::new(Mutex::new(Some(con))), Arc::new(Job(job)), proc)
        };
        let closing = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel::<String>();
        thread::spawn(move || {
            for s in rx {
                if writer.write_all(s.as_bytes()).is_err() {
                    break;
                }
            }
        });
        let pump = thread::spawn(move || {
            let mut bytes = [0; 16384];
            while let Ok(n) = reader.read(&mut bytes) {
                if n == 0 {
                    break;
                }
                out(bytes[..n].to_vec())
            }
        });
        let (watcher, whole, asked) = (console.clone(), job.clone(), closing.clone());
        thread::spawn(move || {
            let mut code = 1;
            unsafe {
                WaitForSingleObject(proc.as_raw_handle(), INFINITE);
                GetExitCodeProcess(proc.as_raw_handle(), &mut code);
            }
            let old = watcher.lock().unwrap().take();
            drop(old);
            // No fechamento com calma, os filhos têm o resto do prazo. Fora dele, caem com a CLI.
            let asked = asked.load(Ordering::SeqCst);
            if !asked {
                whole.kill();
            }
            whole.wait_empty(None);
            let _ = pump.join();
            // Fechar a pedido não é erro, qualquer que seja o código com que a CLI saiu.
            end(if asked { 0 } else { code });
        });
        Ok(Self {
            tx,
            console,
            job,
            closing,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Scratch;
    use std::{
        env, fs,
        os::windows::process::CommandExt,
        time::{Duration, Instant},
    };
    use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
    const FAKE: &str = "ORBITA_TEST_FAKE";
    const NOTE: &str = "ORBITA_TEST_NOTE";
    const SLACK: Duration = Duration::from_millis(1500);

    unsafe extern "system" fn on_close(event: u32) -> i32 {
        if event != CTRL_CLOSE_EVENT {
            return 0;
        }
        let mode = env::var(FAKE).unwrap();
        if mode == "surda" {
            loop {
                thread::sleep(Duration::from_secs(60));
            }
        }
        if mode == "calma" {
            thread::sleep(Duration::from_millis(400));
            fs::write(env::var_os(NOTE).unwrap(), "fim").unwrap();
        }
        std::process::exit(0)
    }
    /// Não testa nada sozinho. É a CLI de mentira que os testes abaixo abrem no terminal.
    #[test]
    fn fake_cli() {
        let Ok(mode) = env::var(FAKE) else { return };
        let note = env::var_os(NOTE).unwrap();
        if mode == "filho" {
            fs::write(note, std::process::id().to_string()).unwrap();
        } else {
            unsafe { SetConsoleCtrlHandler(Some(on_close), 1) };
            if mode == "mãe" {
                std::process::Command::new(env::current_exe().unwrap())
                    .args(["--exact", "pty::tests::fake_cli"])
                    .env(FAKE, "filho")
                    .creation_flags(DETACHED_PROCESS)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .unwrap();
                while fs::read_to_string(&note).unwrap_or_default().is_empty() {
                    thread::sleep(Duration::from_millis(20));
                }
            }
            println!("PRONTA");
        }
        thread::sleep(Duration::from_secs(40));
    }
    struct Fake {
        pty: Pty,
        exit: mpsc::Receiver<u32>,
        note: std::path::PathBuf,
        _tmp: Scratch,
    }
    fn fake(mode: &str) -> Fake {
        let tmp = Scratch::new();
        let note = tmp.0.join("nota.txt");
        let (tx, rx) = mpsc::channel();
        let (done, exit) = mpsc::channel();
        let pty = Pty::launch_filtered(
            &env::current_exe().unwrap(),
            "--exact pty::tests::fake_cli --nocapture",
            &tmp.0,
            &[(FAKE, mode), (NOTE, note.to_str().unwrap())],
            move |data| {
                let _ = tx.send(data);
            },
            move |code| {
                let _ = done.send(code);
            },
        )
        .unwrap();
        let mut seen = Vec::new();
        while !seen.windows(6).any(|part| part == b"PRONTA") {
            seen.extend(rx.recv_timeout(Duration::from_secs(10)).unwrap());
        }
        Fake {
            pty,
            exit,
            note,
            _tmp: tmp,
        }
    }
    impl Fake {
        /// Tempo até o app saber que acabou.
        fn ended(&self, since: Instant) -> Duration {
            assert_eq!(self.exit.recv_timeout(Duration::from_secs(9)).unwrap(), 0);
            since.elapsed()
        }
    }

    #[test]
    fn calm_close_lets_the_cli_finish_and_ignores_the_second_click() {
        let mut cli = fake("calma");
        let start = Instant::now();
        cli.pty.close();
        cli.pty.close();
        assert!(cli.pty.closing());
        assert!(
            start.elapsed() < Duration::from_millis(200),
            "travou a tela"
        );
        assert!(cli.pty.tx.send("texto".into()).is_err());
        cli.pty.resize(90, 30);
        assert!(cli.ended(start) < GRACE);
        assert_eq!(fs::read_to_string(&cli.note).unwrap(), "fim");
        cli.pty.close();
        cli.pty.stop();
    }
    #[test]
    fn deaf_clis_fall_together_at_the_deadline() {
        let mut all = [fake("surda"), fake("surda")];
        let start = Instant::now();
        for cli in &mut all {
            cli.pty.close();
        }
        assert!(all[0]
            .exit
            .recv_timeout(GRACE - Duration::from_millis(500))
            .is_err());
        for cli in &all {
            assert!(cli.ended(start) < GRACE + SLACK);
        }
    }
    #[test]
    fn end_is_announced_only_after_the_children_are_gone() {
        let mut cli = fake("mãe");
        let pid = fs::read_to_string(&cli.note).unwrap().parse().unwrap();
        let child = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!child.is_null());
        let child = unsafe { OwnedHandle::from_raw_handle(child) };
        let gone = || unsafe { WaitForSingleObject(child.as_raw_handle(), 0) } == WAIT_OBJECT_0;
        assert!(!gone());
        let start = Instant::now();
        cli.pty.close();
        assert!(cli.ended(start) < GRACE + SLACK);
        // O Windows desconta o processo do grupo um instante antes de o dar por encerrado.
        // Um filho vivo de verdade dormiria 40 segundos.
        let late = Instant::now();
        while !gone() && late.elapsed() < Duration::from_secs(1) {
            thread::sleep(Duration::from_millis(1));
        }
        assert!(gone(), "sobrou processo filho");
    }
    #[test]
    fn safety_stop_is_immediate_even_during_a_calm_close() {
        let mut cli = fake("calma");
        let start = Instant::now();
        cli.pty.stop();
        assert!(cli.ended(start) < SLACK);
        assert!(!cli.note.exists());
        let mut cli = fake("surda");
        let start = Instant::now();
        cli.pty.close();
        cli.pty.stop();
        assert!(cli.ended(start) < SLACK);
    }
}
