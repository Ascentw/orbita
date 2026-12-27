//! Aviso do Windows para quem está em outro programa. O ícone ao lado do relógio existe só
//! enquanto há aviso à espera, e some quando o Órbita volta à frente.
use std::{
    cell::{Cell, RefCell},
    ptr::{null, null_mut},
    rc::Rc,
    sync::atomic::{AtomicU32, Ordering},
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Shell::{
            DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass, Shell_NotifyIconW, NIF_ICON,
            NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_LARGE_ICON, NIIF_RESPECT_QUIET_TIME, NIIF_USER,
            NIM_ADD, NIM_DELETE, NIN_BALLOONUSERCLICK, NOTIFYICONDATAW,
        },
        WindowsAndMessaging::{
            DestroyIcon, GetForegroundWindow, LoadIconW, LoadImageW, HICON, IDI_APPLICATION,
            IMAGE_ICON, WA_INACTIVE, WM_ACTIVATE, WM_APP, WM_LBUTTONUP,
        },
    },
};

const MESSAGE: u32 = WM_APP + 71;
type Clicked = Rc<dyn Fn(u32)>;
thread_local! {
    static CLICKED: RefCell<Option<Clicked>> = const { RefCell::new(None) };
}
static SHOWN: AtomicU32 = AtomicU32::new(0);

// Só nomes e eventos conhecidos. Nenhum texto da tela segue para o Windows.
pub fn title(cmd: &serde_json::Value) -> Option<String> {
    let source = cmd["source"].as_str()?;
    let kind = cmd["kind"].as_str()?;
    if kind == "quota" {
        let name = match source {
            "codex" => "Codex",
            "claude" => "Claude Code",
            "agygemini_" => "Gemini no AGY",
            "agyother_" => "Claude e GPT no AGY",
            "multiple" => return Some("Cotas devem ter voltado".into()),
            _ => return None,
        };
        return Some(format!("Cota do {name} deve ter voltado"));
    }
    let name = match source {
        "codex" => "Codex",
        "claude" => "Claude Code",
        "agy" => "Antigravity",
        _ => return None,
    };
    let event = match kind {
        "called" => "chamou você",
        "ended" => "terminou",
        "failed" => "terminou com erro",
        _ => return None,
    };
    Some(format!("{name} {event}"))
}

pub struct Notice {
    window: HWND,
    icon: HICON,
    owned: bool,
    installed: bool,
    last: Cell<u32>,
}
impl Notice {
    pub fn new(window: isize, clicked: impl Fn(u32) + 'static) -> Self {
        let window = window as HWND;
        let installed = unsafe { SetWindowSubclass(window, Some(listen), 1, 0) != 0 };
        if installed {
            CLICKED.with(|slot| *slot.borrow_mut() = Some(Rc::new(clicked)));
        }
        let own = unsafe { LoadImageW(GetModuleHandleW(null()), 1 as _, IMAGE_ICON, 32, 32, 0) };
        let owned = !own.is_null();
        let icon = if owned {
            own
        } else {
            unsafe { LoadIconW(null_mut(), IDI_APPLICATION) }
        };
        Self {
            window,
            icon,
            owned,
            installed,
            last: Cell::new(0),
        }
    }

    pub fn show(&self, id: u32, text: &str) {
        if !self.installed || self.icon.is_null() || id <= self.last.get() {
            return;
        }
        self.last.set(id);
        clear(self.window);
        if unsafe { GetForegroundWindow() } == self.window {
            return;
        }
        let mut data = data(self.window, id);
        data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_INFO;
        data.uCallbackMessage = MESSAGE;
        data.hIcon = self.icon;
        data.hBalloonIcon = self.icon;
        data.dwInfoFlags = NIIF_USER | NIIF_LARGE_ICON | NIIF_RESPECT_QUIET_TIME;
        fit(&mut data.szTip, text);
        fit(&mut data.szInfoTitle, text);
        fit(&mut data.szInfo, "Clique para voltar ao Órbita.");
        if unsafe { Shell_NotifyIconW(NIM_ADD, &data) } != 0 {
            SHOWN.store(id, Ordering::Relaxed);
            if unsafe { GetForegroundWindow() } == self.window {
                self.close();
            }
        }
    }
    // Revalida na fila de eventos: outro aviso ou Alt+Tab pode ter chegado antes.
    pub fn take(&self, id: u32) -> bool {
        if id == 0 || SHOWN.load(Ordering::Relaxed) != id {
            return false;
        }
        self.close();
        true
    }
    pub fn close(&self) {
        clear(self.window);
    }
}
impl Drop for Notice {
    fn drop(&mut self) {
        self.close();
        if self.installed {
            unsafe { RemoveWindowSubclass(self.window, Some(listen), 1) };
            CLICKED.with(|slot| slot.borrow_mut().take());
        }
        if self.owned {
            unsafe { DestroyIcon(self.icon) };
        }
    }
}

fn data(window: HWND, id: u32) -> NOTIFYICONDATAW {
    NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: window,
        uID: id,
        ..Default::default()
    }
}
fn clear(window: HWND) {
    let id = SHOWN.swap(0, Ordering::Relaxed);
    if id != 0 {
        unsafe { Shell_NotifyIconW(NIM_DELETE, &data(window, id)) };
    }
}
/// Copia sem partir um caractere ao meio, com o zero final que o Windows exige.
fn fit(field: &mut [u16], text: &str) {
    field.fill(0);
    let mut at = 0;
    for c in text.chars().filter(|c| !c.is_control()) {
        if at + c.len_utf16() >= field.len() {
            break;
        }
        at += c.encode_utf16(&mut field[at..]).len();
    }
}
unsafe extern "system" fn listen(
    window: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    if message == MESSAGE {
        if w != 0
            && w == SHOWN.load(Ordering::Relaxed) as usize
            && [NIN_BALLOONUSERCLICK as isize, WM_LBUTTONUP as isize].contains(&l)
        {
            if let Some(clicked) = CLICKED.with(|slot| slot.borrow().clone()) {
                clicked(w as u32);
            }
        }
        return 0;
    }
    // Voltar à janela, por qualquer caminho, encerra o aviso.
    if message == WM_ACTIVATE && w as u32 & 0xffff != WA_INACTIVE {
        clear(window);
    }
    DefSubclassProc(window, message, w, l)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_events_reach_windows() {
        use serde_json::json;
        let cmd = json!({"kind":"called","source":"codex","text":"nome do projeto"});
        assert_eq!(title(&cmd).as_deref(), Some("Codex chamou você"));
        assert!(title(&json!({"kind":"quota","source":"conversa"})).is_none());
        assert!(title(&json!({"kind":"mensagem","source":"agy"})).is_none());
    }

    #[test]
    fn text_fits_the_field_and_never_splits_a_character() {
        let read = |f: &[u16]| {
            let end = f.iter().position(|u| *u == 0).expect("zero final");
            String::from_utf16(&f[..end]).unwrap()
        };
        let mut field = [7u16; 8];
        fit(&mut field, "Órbita");
        assert_eq!(read(&field), "Órbita");
        fit(&mut field, "Claude Code chamou");
        assert_eq!(read(&field), "Claude ");
        fit(&mut field, "seis..🚀");
        assert_eq!(read(&field), "seis..");
        fit(&mut field, "a\nb\0c");
        assert_eq!(read(&field), "abc");
    }
}
