//! Edição do pacote. A Beta tem cadastro, trava e nome próprios, e convive com o Órbita de uso diário.
//! A escolha acontece só na compilação, com ORBITA_BETA definida. Nada em execução troca a edição.
pub struct Edition {
    /// Pasta dos dados, dentro de AppData\Local.
    pub folder: &'static str,
    /// Uma janela por edição nesta sessão do Windows.
    pub lock: &'static str,
    pub title: &'static str,
}
pub const BETA: bool = option_env!("ORBITA_BETA").is_some();
pub const CURRENT: Edition = edition(BETA);

const fn edition(beta: bool) -> Edition {
    if beta {
        return Edition {
            folder: "OrbitaBeta",
            lock: r"Local\OrbitaBeta_v1",
            title: "Órbita Beta",
        };
    }
    Edition {
        folder: "OrbitaDesktop",
        lock: r"Local\OrbitaDesktop_v1",
        title: "Órbita",
    }
}

use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::sync::Arc;

pub type EditGuard = Arc<OwnedHandle>;

/// A diária antiga só verifica a existência do objeto. Cada editor da Beta
/// mantém uma referência até o fim da sessão, inclusive durante o encerramento.
pub fn reserve(edit: bool, held: Option<&EditGuard>) -> Result<Option<EditGuard>, String> {
    reserve_for(BETA, edit, edition(false).lock, held)
}

fn reserve_for(
    beta: bool,
    edit: bool,
    name: &str,
    held: Option<&EditGuard>,
) -> Result<Option<EditGuard>, String> {
    if !beta || !edit {
        return Ok(None);
    }
    acquire(name, held).map(Some)
}

fn acquire(name: &str, held: Option<&EditGuard>) -> Result<EditGuard, String> {
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
        System::Threading::CreateMutexW,
    };
    if let Some(guard) = held {
        return Ok(guard.clone());
    }
    let name = crate::wide(name);
    let raw = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if raw.is_null() {
        return Err("Não foi possível reservar a edição para a Beta. Abra em revisão.".into());
    }
    let exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let guard = unsafe { OwnedHandle::from_raw_handle(raw) };
    if exists {
        return Err("O Órbita de uso diário está aberto. Use a Beta em revisão ou feche a versão diária antes de editar.".into());
    }
    Ok(Arc::new(guard))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_beta_editors_reserve_the_daily_slot_until_last_drop() {
        let name = format!(r"Local\OrbitaTest_{}_edit", std::process::id());
        let daily = acquire(&name, None).unwrap();
        assert!(reserve_for(true, false, &name, None).unwrap().is_none());
        assert!(reserve_for(false, true, &name, None).unwrap().is_none());
        let error = reserve_for(true, true, &name, None).unwrap_err();
        assert!(error.contains("uso diário"));
        drop(daily);

        let first = reserve_for(true, true, &name, None).unwrap().unwrap();
        let last = reserve_for(true, true, &name, Some(&first))
            .unwrap()
            .unwrap();
        assert!(reserve_for(true, false, &name, Some(&first))
            .unwrap()
            .is_none());
        assert!(acquire(&name, None).is_err());
        drop(first);
        assert!(acquire(&name, None).is_err());
        drop(last);
        assert!(acquire(&name, None).is_ok());
    }

    #[test]
    fn reservation_errors_block_edit_and_launch_failure_releases_the_slot() {
        let invalid = r"Local\OrbitaTest\invalid";
        assert!(reserve_for(true, true, invalid, None)
            .unwrap_err()
            .contains("reservar"));
        let name = format!(r"Local\OrbitaTest_{}_failed", std::process::id());
        let launch = || -> Result<(), String> {
            let _guard = reserve_for(true, true, &name, None)?;
            Err("erro de abertura".into())
        };
        assert_eq!(launch().unwrap_err(), "erro de abertura");
        assert!(acquire(&name, None).is_ok());
    }
    #[test]
    fn daily_edition_keeps_its_folder_and_lock() {
        let daily = edition(false);
        assert_eq!(daily.folder, "OrbitaDesktop");
        assert_eq!(daily.lock, r"Local\OrbitaDesktop_v1");
        assert_eq!(daily.title, "Órbita");
    }
    #[test]
    fn beta_has_its_own_window_and_catalog() {
        let (daily, beta) = (edition(false), edition(true));
        assert_ne!(daily.folder, beta.folder);
        assert_ne!(daily.lock, beta.lock);
        assert_ne!(daily.title, beta.title);
    }
}
