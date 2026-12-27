use super::*;
use crate::groups::Group;
use std::{fs, io::Write, os::windows::fs::MetadataExt};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::*,
    Storage::FileSystem::{
        GetDriveTypeW, MoveFileExW, FILE_ATTRIBUTE_REPARSE_POINT, MOVEFILE_REPLACE_EXISTING,
        MOVEFILE_WRITE_THROUGH,
    },
};
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    #[serde(default)]
    pub team: crate::team::Team,
    #[serde(default)]
    pub runs: Vec<crate::runs::Run>,
    pub path: PathBuf,
    pub id: u64,
    pub name: String,
    pub pin: bool,
    #[serde(default)]
    pub group: u64,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub sort_sessions: bool,
}
impl Project {
    pub(crate) fn new(id: u64, path: PathBuf, group: u64) -> Self {
        // Registration always validates the path before creating a record.
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Self {
            team: Default::default(),
            runs: vec![],
            id,
            path,
            name,
            group,
            pin: false,
            collapsed: false,
            sort_sessions: false,
        }
    }
}
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Store {
    pub projects: Vec<Project>,
    pub last: u64,
    pub font: u8,
    #[serde(default)]
    pub groups: Vec<Group>,
    #[serde(default)]
    pub width: u16,
    #[serde(default)]
    pub block_codex: bool,
    #[serde(default)]
    pub block_claude: bool,
    #[serde(default)]
    pub claude_bell: bool,
    /// Só um aceite explícito ativa os avisos, inclusive ao migrar cadastros.
    #[serde(default)]
    pub windows_notices: bool,
    /// Proteção das conversas originais desligada. Escrito ao contrário de propósito: sem o
    /// campo, num cadastro antigo ou regravado por outra versão, ela vale como ligada.
    #[serde(default)]
    pub open_originals: bool,
    #[serde(default)]
    pub chats: Vec<crate::claude::Chat>,
    #[serde(default)]
    pub library: Vec<crate::library::Node>,
    #[serde(default)]
    pub favorite: Option<crate::team::Plan>,
    #[serde(default)]
    pub sort_chats: bool,
}
pub fn crypt(data: &mut [u8], encrypt: bool) -> Result<Vec<u8>, String> {
    use std::ptr::{null, null_mut};
    let src = CRYPT_INTEGER_BLOB {
        cbData: data.len() as _,
        pbData: data.as_mut_ptr(),
    };
    let mut dst = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &src,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut dst,
            )
        } else {
            CryptUnprotectData(
                &src,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut dst,
            )
        };
        if ok == 0 {
            return Err("O Windows não conseguiu proteger ou abrir a lista de projetos.".into());
        }
        let result = std::slice::from_raw_parts(dst.pbData, dst.cbData as _).to_vec();
        LocalFree(dst.pbData.cast());
        Ok(result)
    }
}
pub const CATALOG_FILE: &str = "projetos-v10.dat";

impl Store {
    pub fn protects(&self) -> bool {
        !self.open_originals
    }
    pub fn set_protection(&mut self, cmd: &serde_json::Value) -> Result<(), String> {
        let on = cmd["enabled"]
            .as_bool()
            .ok_or("Escolha de proteção inválida.")?;
        if !on && cmd["confirmed"] != true {
            return Err("Confirme antes de desligar a proteção das conversas originais.".into());
        }
        self.open_originals = !on;
        Ok(())
    }
    pub fn set_telemetry_block(&mut self, agent: &str, blocked: bool) -> Result<(), String> {
        match agent {
            "codex" => self.block_codex = blocked,
            "claude" => self.block_claude = blocked,
            _ => return Err("Controle de telemetria indisponível para esta CLI.".into()),
        }
        Ok(())
    }
    pub fn telemetry_blocked(&self, agent: &str) -> bool {
        match agent {
            "codex" => self.block_codex,
            "claude" => self.block_claude,
            _ => false,
        }
    }
    #[cfg(test)]
    pub fn load_catalog(dir: &Path) -> Result<Self, String> {
        Self::open_catalog(dir, || false)
    }
    fn upgrade_opus(&mut self) {
        if let Some(fav) = &mut self.favorite {
            fav.upgrade_opus(None);
        }
        for p in &mut self.projects {
            let live = p.active_run().is_some_and(|r| r.live.is_some());
            let pending = p.team.plan.upgrade_opus(live.then_some(p.team.stage));
            if let Some(r) = p.runs.last_mut() {
                r.legacy_opus = pending;
            }
        }
    }
    fn load_legacy(dir: &Path) -> Result<Self, String> {
        // v6 and earlier did not distinguish an explicit "inherit" from the
        // old default. Apply the safer default once, keeping prior files intact.
        for name in [
            "projetos-v6.dat",
            "projetos-v5.dat",
            "projetos-v4.dat",
            "projetos-v3.dat",
            "projetos-v2.dat",
        ] {
            let current = dir.join(name);
            if current.try_exists().map_err(err)? {
                let mut store = Self::load(&current)?;
                store.block_codex = true;
                return Ok(store);
            }
        }
        let mut store = Self::load(&dir.join("projetos.dat"))?;
        store.block_codex = true;
        Ok(store)
    }
    #[cfg(test)]
    pub fn open_catalog(dir: &Path, confirm: impl FnOnce() -> bool) -> Result<Self, String> {
        Self::open_catalog_with_notice(dir, |_| confirm(), |warning| panic!("{warning}"))
    }
    pub fn open_catalog_with_notice(
        dir: &Path,
        confirm: impl FnOnce(&str) -> bool,
        warn: impl FnOnce(&str),
    ) -> Result<Self, String> {
        // A mirror alone also owns its version. Never fall back after an error.
        let target = dir.join(CATALOG_FILE);
        for name in [
            CATALOG_FILE,
            "projetos-v9.dat",
            "projetos-v8.dat",
            "projetos-v7.dat",
        ] {
            let current = dir.join(name);
            let copy = current.with_extension("bak");
            let upgrade = name == "projetos-v7.dat";
            let failure = if current.try_exists().map_err(err)? {
                let bytes = patient(|| fs::read(&current)).map_err(|e| explain(&e))?;
                match Self::decode(bytes) {
                    Ok(mut store) => {
                        if upgrade {
                            store.upgrade_opus();
                        }
                        return Ok(store);
                    }
                    Err(e) => e,
                }
            } else if copy.try_exists().map_err(err)? {
                "Cadastro principal ausente.".to_string()
            } else {
                continue;
            };
            let bytes = patient(|| fs::read(&copy))
                .map_err(|_| format!("{failure} Cópia indisponível."))?;
            let mut store = Self::decode(bytes.clone())
                .map_err(|_| format!("{failure} Também não foi possível abrir a cópia."))?;
            if !confirm(name) {
                return Err("Restauração cancelada. O cadastro foi mantido como estava.".into());
            }
            if name == CATALOG_FILE {
                publish(&target, &bytes)?;
            } else {
                if upgrade {
                    store.upgrade_opus();
                }
                // Confirmed migration writes only the new primary and its mirror.
                if !store.save(&target)? {
                    warn("Cadastro v10 restaurado. Não foi possível salvar a cópia de recuperação v10. Confira o espaço em disco e as permissões. Os arquivos da versão anterior foram preservados.");
                }
            }
            return Ok(store);
        }
        let mut store = Self::load_legacy(dir)?;
        store.upgrade_opus();
        Ok(store)
    }
    pub fn load(file: &Path) -> Result<Self, String> {
        if !file.try_exists().map_err(err)? {
            return Ok(Self {
                font: 15,
                ..Self::default()
            });
        }
        Self::decode(fs::read(file).map_err(err)?)
    }
    fn decode(mut bytes: Vec<u8>) -> Result<Self, String> {
        let mut store: Self = serde_json::from_slice(&crypt(&mut bytes, false)?).map_err(err)?;
        store.check_groups()?;
        store.check_chats()?;
        store.sync_library()?;
        for p in &store.projects {
            p.team.plan.validate_stored()?;
        }
        if let Some(p) = &store.favorite {
            p.validate_stored()?;
        }
        Ok(store)
    }
    /// Once the primary commits, the UI must advance even if the mirror fails.
    pub fn save(&self, file: &Path) -> Result<bool, String> {
        let bytes = crypt(&mut serde_json::to_vec(self).map_err(err)?, true)?;
        publish(file, &bytes)?;
        Ok(publish(&file.with_extension("bak"), &bytes).is_ok())
    }
    pub fn get(&self, id: u64) -> Result<&Project, String> {
        self.projects
            .iter()
            .find(|p| p.id == id)
            .ok_or("Projeto não encontrado.".into())
    }
    pub fn add(&mut self, path: PathBuf) -> Result<(), String> {
        self.add_to(path, 0)
    }
    pub fn add_to(&mut self, path: PathBuf, group: u64) -> Result<(), String> {
        validate(&path)?;
        self.ancestry(group)?;
        let id = if let Some(p) = self.projects.iter().find(|p| same(&p.path, &path)) {
            let id = p.id;
            self.reveal(p.group)?;
            id
        } else {
            self.reveal(group)?;
            let id = self
                .projects
                .iter()
                .map(|p| p.id)
                .max()
                .unwrap_or(0)
                .checked_add(1)
                .ok_or("Limite de projetos atingido.")?;
            self.projects.push(Project::new(id, path, group));
            id
        };
        self.last = id;
        Ok(())
    }
}
pub(crate) fn key(p: &Path) -> PathBuf {
    PathBuf::from(p.to_string_lossy().to_lowercase())
}
fn same(a: &Path, b: &Path) -> bool {
    key(a) == key(b)
}
/// Antivirus, backup and sync tools hold a file for a moment. Give up after ~0.6 s.
pub(crate) fn patient<T>(mut run: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut wait = 10;
    loop {
        match run() {
            Err(e) if matches!(e.raw_os_error(), Some(5 | 32 | 33)) && wait <= 320 => {
                std::thread::sleep(std::time::Duration::from_millis(wait));
                wait *= 2;
            }
            other => return other,
        }
    }
}
pub(crate) fn explain(e: &std::io::Error) -> String {
    let cause = match e.raw_os_error() {
        Some(39 | 112) => "Disco cheio. Libere espaço e tente de novo.",
        Some(5 | 32 | 33) => {
            "Outro programa pode estar usando os dados do Órbita, como antivírus ou sincronização. Tente de novo."
        }
        _ => return e.to_string(),
    };
    format!("{cause} A última versão salva continua intacta.")
}
pub(crate) fn publish(file: &Path, bytes: &[u8]) -> Result<(), String> {
    // Only the owner of the app mutex writes these two fixed, local files.
    let tmp = file.with_added_extension("novo");
    if let Ok(meta) = fs::symlink_metadata(&tmp) {
        if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("Caminho temporário inválido para o cadastro.".into());
        }
        fs::remove_file(&tmp).map_err(err)?;
    }
    let result = replace(file, &tmp, bytes);
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| explain(&e))
}
fn replace(file: &Path, tmp: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut out = fs::File::create_new(tmp)?;
    out.write_all(bytes)?;
    out.sync_all()?;
    drop(out);
    #[cfg(test)]
    if env::var_os("ORBITA_TEST_STOP_BEFORE_RENAME").as_deref() == Some(file.as_os_str()) {
        std::process::exit(78);
    }
    patient(|| {
        let ok = unsafe {
            MoveFileExW(
                wide(tmp).as_ptr(),
                wide(file).as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    })
}
pub fn overlap(a: &Path, b: &Path) -> bool {
    let (x, y) = (key(a), key(b));
    if x.starts_with(&y) || y.starts_with(&x) {
        return true;
    }
    // Also compare resolved names (e.g. junctions). Unknown location = no second writer.
    let (Ok(a), Ok(b)) = (fs::canonicalize(a), fs::canonicalize(b)) else {
        return true;
    };
    if a.to_str().is_none() || b.to_str().is_none() {
        return true;
    }
    let (x, y) = (key(&a), key(&b));
    x.starts_with(&y) || y.starts_with(&x)
}
pub fn validate(p: &Path) -> Result<(), String> {
    let bad = "Escolha uma pasta local de projeto, fora de áreas de sistema ou credenciais.";
    if !matches!(p.components().next(),Some(std::path::Component::Prefix(c)) if matches!(c.kind(),std::path::Prefix::Disk(_)))
        || !p.is_absolute()
        || p.file_name().is_none()
        || p.to_str().is_none()
        || p.components().any(|c| {
            matches!(c, std::path::Component::ParentDir)
                || c.as_os_str().to_string_lossy().ends_with(['.', ' '])
                || matches!(c, std::path::Component::Normal(s) if s.to_string_lossy().contains([':', '\0']))
        })
    {
        return Err(bad.into());
    }
    let root = p.ancestors().last().unwrap();
    if root.as_os_str().len() != 3 || unsafe { GetDriveTypeW(wide(root).as_ptr()) } != 3 {
        return Err(bad.into());
    }
    if key(&home()).starts_with(key(p))
        || [
            "SystemRoot",
            "ProgramData",
            "ProgramFiles",
            "ProgramFiles(x86)",
        ]
        .iter()
        .filter_map(env::var_os)
        .any(|dir| key(p).starts_with(key(Path::new(&dir))))
    {
        return Err(bad.into());
    }
    // Inspect parents first so validating a path never needs to walk through
    // a known junction, even after a directory was replaced since preview.
    for d in p.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let name = d
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if matches!(
            name.as_str(),
            "appdata"
                | ".ssh"
                | ".aws"
                | ".git"
                | ".claude"
                | ".codex"
                | ".kube"
                | ".azure"
                | ".gnupg"
                | ".gemini"
                | ".config"
                | ".env"
                | ".secrets"
                | ".antigravity"
        ) || name.contains('~')
        {
            return Err("Pasta sensível, abreviada ou vinculada. Escolha o caminho direto de uma pasta local.".into());
        }
        let meta = fs::symlink_metadata(d).map_err(err)?;
        if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("Escolha o caminho direto de uma pasta local.".into());
        }
    }
    Ok(())
}
#[derive(Serialize)]
pub struct Agent {
    pub id: &'static str,
    pub name: &'static str,
    pub exe: Option<PathBuf>,
    pub review: &'static str,
    pub edit: &'static str,
}
pub fn detect() -> Vec<Agent> {
    let dirs = |paths: &[&str]| paths.iter().map(|p| home().join(p)).find(|p| p.is_file());
    vec![
        Agent {
            id: "codex",
            name: "Codex",
            exe: dirs(&[
                r"AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe",
                r"AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\codex\codex.exe",
                r"AppData\Roaming\npm\node_modules\@openai\codex\vendor\x86_64-pc-windows-msvc\codex\codex.exe",
                r".local\bin\codex.exe",
                r"AppData\Local\Microsoft\WinGet\Links\codex.exe",
            ]),
            review: "-s read-only -a on-request",
            edit: "-s workspace-write -a on-request",
        },
        Agent {
            id: "claude",
            name: "Claude Code",
            exe: dirs(&[
                r".local\bin\claude.exe",
                r"AppData\Local\Microsoft\WinGet\Links\claude.exe",
                r"AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\claude.exe",
            ]),
            review: "--permission-mode plan",
            edit: "--permission-mode default",
        },
        Agent {
            id: "agy",
            name: "Antigravity",
            exe: dirs(&[
                r"AppData\Local\Microsoft\WinGet\Packages\Google.AntigravityCLI_Microsoft.Winget.Source_8wekyb3d8bbwe\agy.exe",
                r"AppData\Local\Microsoft\WinGet\Links\agy.exe",
                r".local\bin\agy.exe",
            ]),
            review: "--mode plan",
            edit: "",
        },
    ]
}
