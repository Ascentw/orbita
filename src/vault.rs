//! O cofre do backup: chaves, cifra em blocos e o código de recuperação.
//!
//! `cofre.json` e `cofre-copia.json` são iguais e guardam a chave do cofre, aleatória, embrulhada
//! de duas formas: pelo Windows (DPAPI) e pelo código de recuperação. O código nunca é gravado.
//!
//! Cada arquivo cifrado tem um cabeçalho de 40 bytes (marca, tipo e sal) e blocos de 1 MiB em
//! AES-256-GCM, com 16 bytes de selo cada. A chave do arquivo sai da chave do cofre com o sal,
//! que é novo a cada gravação. Por isso o nonce pode ser só o número do bloco e a marca de último:
//! nunca se repete com a mesma chave, e corte, troca de ordem ou emenda fazem o selo falhar.
use crate::store;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::Security::Cryptography::*;

pub const CANCELLED: &str = "Cancelado.";
pub const OBJECT: u8 = 1;
pub const POINT: u8 = 2;
pub const BLOCK: usize = 1 << 20;
const MARK: &[u8; 7] = b"ORBCOF1";
const HEAD: usize = 40;
const SEAL: usize = 16;
const FILES: [&str; 2] = ["cofre.json", "cofre-copia.json"];
/// Sem I, L, O e U, que se confundem na leitura.
const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DAMAGED: &str = "O arquivo do backup está danificado ou incompleto.";

pub type Digest = [u8; 32];
/// Recebe quantos bytes já passaram. Um erro interrompe.
pub type Tick<'a> = &'a mut dyn FnMut(u64) -> Result<(), String>;

#[derive(Debug, PartialEq)]
pub enum Refusal {
    /// O Windows não abre esta chave. Falta o código de recuperação.
    NeedsCode,
    Other(String),
}
impl From<String> for Refusal {
    fn from(e: String) -> Self {
        Self::Other(e)
    }
}

/// Chave que some da memória quando deixa de ser usada. Sem Debug, para não ir parar em mensagem.
#[derive(Clone)]
struct Key(Digest);
impl Drop for Key {
    fn drop(&mut self) {
        wipe(&mut self.0);
    }
}
pub fn wipe(data: &mut [u8]) {
    for b in data {
        unsafe { std::ptr::write_volatile(b, 0) };
    }
}
fn ok(status: i32) -> Result<(), String> {
    if status == 0 {
        return Ok(());
    }
    Err("A criptografia do Windows não respondeu como esperado.".into())
}
pub fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut out = [0; N];
    ok(unsafe {
        BCryptGenRandom(
            null_mut(),
            out.as_mut_ptr(),
            N as _,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    })?;
    Ok(out)
}
/// Resumo SHA-256 aos poucos, ou HMAC quando há segredo.
pub struct Sum(BCRYPT_HASH_HANDLE);
impl Sum {
    pub fn new() -> Result<Self, String> {
        Self::with(BCRYPT_SHA256_ALG_HANDLE, &[])
    }
    fn with(kind: BCRYPT_ALG_HANDLE, secret: &[u8]) -> Result<Self, String> {
        let mut handle = null_mut();
        let secret_at = if secret.is_empty() {
            null()
        } else {
            secret.as_ptr()
        };
        ok(unsafe {
            BCryptCreateHash(
                kind,
                &mut handle,
                null_mut(),
                0,
                secret_at,
                secret.len() as _,
                0,
            )
        })?;
        Ok(Self(handle))
    }
    pub fn add(&mut self, data: &[u8]) -> Result<(), String> {
        for part in data.chunks(1 << 30) {
            ok(unsafe { BCryptHashData(self.0, part.as_ptr(), part.len() as _, 0) })?;
        }
        Ok(())
    }
    pub fn done(self) -> Result<Digest, String> {
        let mut out = [0; 32];
        ok(unsafe { BCryptFinishHash(self.0, out.as_mut_ptr(), 32, 0) })?;
        Ok(out)
    }
}
impl Drop for Sum {
    fn drop(&mut self) {
        unsafe { BCryptDestroyHash(self.0) };
    }
}
pub fn sum(data: &[u8]) -> Result<Digest, String> {
    let mut s = Sum::new()?;
    s.add(data)?;
    s.done()
}
fn mac(key: &[u8], label: &str, data: &[u8]) -> Result<Digest, String> {
    let mut s = Sum::with(BCRYPT_HMAC_SHA256_ALG_HANDLE, key)?;
    s.add(label.as_bytes())?;
    s.add(&[0])?;
    s.add(data)?;
    s.done()
}
pub fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}
pub fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() || text.len() % 2 != 0 {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

struct Cipher(BCRYPT_KEY_HANDLE);
impl Cipher {
    fn new(key: &Key) -> Result<Self, String> {
        let mut handle = null_mut();
        ok(unsafe {
            BCryptGenerateSymmetricKey(
                BCRYPT_AES_GCM_ALG_HANDLE,
                &mut handle,
                null_mut(),
                0,
                key.0.as_ptr(),
                32,
                0,
            )
        })?;
        Ok(Self(handle))
    }
    /// Cifra ou decifra no lugar. O selo fica no fim de `data`.
    fn apply(
        &self,
        encrypt: bool,
        nonce: &[u8; 12],
        extra: &[u8],
        data: &mut Vec<u8>,
    ) -> Result<(), String> {
        let mut nonce = *nonce;
        let mut extra = extra.to_vec();
        let mut seal = [0; SEAL];
        if !encrypt {
            let at = data.len().checked_sub(SEAL).ok_or(DAMAGED)?;
            seal.copy_from_slice(&data[at..]);
            data.truncate(at);
        }
        let mode = BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO {
            cbSize: size_of::<BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO>() as _,
            dwInfoVersion: BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO_VERSION,
            pbNonce: nonce.as_mut_ptr(),
            cbNonce: 12,
            pbAuthData: extra.as_mut_ptr(),
            cbAuthData: extra.len() as _,
            pbTag: seal.as_mut_ptr(),
            cbTag: SEAL as _,
            ..Default::default()
        };
        let (at, len, mut wrote) = (data.as_mut_ptr(), data.len() as u32, 0);
        let info = (&raw const mode).cast();
        let run = if encrypt {
            BCryptEncrypt
        } else {
            BCryptDecrypt
        };
        let status = unsafe { run(self.0, at, len, info, null_mut(), 0, at, len, &mut wrote, 0) };
        if encrypt {
            ok(status)?;
            data.extend(seal);
        } else if status != 0 {
            wipe(data);
            data.clear();
            return Err(DAMAGED.into());
        }
        Ok(())
    }
}
impl Drop for Cipher {
    fn drop(&mut self) {
        unsafe { BCryptDestroyKey(self.0) };
    }
}
/// DPAPI, com a mensagem deste módulo.
pub fn windows(data: &mut [u8], encrypt: bool) -> Result<Vec<u8>, String> {
    #[cfg(test)]
    if fault::NO_DPAPI.get() && !encrypt {
        return Err("DPAPI indisponível no teste.".into());
    }
    store::crypt(data, encrypt).map_err(|_| "O Windows não abriu a chave deste backup.".into())
}

#[derive(Clone)]
pub struct Vault {
    data: Key,
    names: Key,
}
impl Vault {
    fn new(master: &Key) -> Result<Self, String> {
        Ok(Self {
            data: Key(mac(&master.0, "orbita-dados", &[])?),
            names: Key(mac(&master.0, "orbita-nomes", &[])?),
        })
    }
    /// Nome do objeto. Vem do conteúdo, mas quem não tem a chave não consegue conferir um palpite.
    pub fn name(&self, sum: &Digest) -> Result<String, String> {
        Ok(hex(&mac(&self.names.0, "objeto", sum)?))
    }
    fn cipher(&self, head: &[u8; HEAD]) -> Result<Cipher, String> {
        Cipher::new(&Key(mac(&self.data.0, "arquivo", head)?))
    }
    /// Cifra tudo que `input` entregar. Devolve o resumo e o tamanho do conteúdo lido.
    pub fn seal(
        &self,
        kind: u8,
        input: &mut dyn Read,
        out: &mut dyn Write,
        tick: Tick,
    ) -> Result<(Digest, u64), String> {
        let mut head = [0; HEAD];
        head[..7].copy_from_slice(MARK);
        head[7] = kind;
        head[8..].copy_from_slice(&random::<32>()?);
        let cipher = self.cipher(&head)?;
        out.write_all(&head).map_err(|e| explain(&e))?;
        let (mut sum, mut total, mut index) = (Sum::new()?, 0, 0);
        let (mut now, mut next) = (
            Vec::with_capacity(BLOCK + SEAL),
            Vec::with_capacity(BLOCK + SEAL),
        );
        fill(input, &mut now, BLOCK)?;
        loop {
            fill(input, &mut next, BLOCK)?;
            let last = next.is_empty();
            sum.add(&now)?;
            total += now.len() as u64;
            cipher.apply(true, &nonce(index, last), &head, &mut now)?;
            out.write_all(&now).map_err(|e| explain(&e))?;
            tick(total)?;
            if last {
                return Ok((sum.done()?, total));
            }
            index += 1;
            std::mem::swap(&mut now, &mut next);
        }
    }
    /// Decifra um arquivo de `len` bytes. Só entrega bloco com selo conferido.
    pub fn unseal(
        &self,
        kind: u8,
        input: &mut dyn Read,
        len: u64,
        out: &mut dyn Write,
        tick: Tick,
    ) -> Result<(Digest, u64), String> {
        let mut head = [0; HEAD];
        input.read_exact(&mut head).map_err(|_| DAMAGED)?;
        if head[..7] != MARK[..] || head[7] != kind {
            return Err(DAMAGED.into());
        }
        let cipher = self.cipher(&head)?;
        let mut left = len.checked_sub(HEAD as u64).ok_or(DAMAGED)?;
        let (mut sum, mut total, mut index) = (Sum::new()?, 0, 0);
        let mut block = Vec::with_capacity(BLOCK + SEAL);
        loop {
            let size = left.min((BLOCK + SEAL) as u64);
            left -= size;
            fill(input, &mut block, size as usize)?;
            if block.len() as u64 != size {
                return Err(DAMAGED.into());
            }
            cipher.apply(false, &nonce(index, left == 0), &head, &mut block)?;
            sum.add(&block)?;
            total += block.len() as u64;
            out.write_all(&block).map_err(|e| explain(&e))?;
            tick(total)?;
            if left == 0 {
                return Ok((sum.done()?, total));
            }
            index += 1;
        }
    }
}
fn nonce(index: u64, last: bool) -> [u8; 12] {
    let mut out = [0; 12];
    out[..8].copy_from_slice(&index.to_be_bytes());
    out[11] = last.into();
    out
}
fn fill(input: &mut dyn Read, block: &mut Vec<u8>, size: usize) -> Result<(), String> {
    block.clear();
    input
        .take(size as u64)
        .read_to_end(block)
        .map(|_| ())
        .map_err(|e| explain(&e))
}
pub fn explain(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(39 | 112) => "Disco cheio. Libere espaço e tente de novo.".into(),
        Some(32 | 33) => "Outro programa está com o arquivo travado.".into(),
        Some(5) => "O Windows negou o acesso.".into(),
        Some(2 | 3) => "O arquivo não está mais lá.".into(),
        Some(21 | 1167) => "O disco não está mais disponível.".into(),
        _ => e.to_string(),
    }
}

/// Cofre ainda só na memória. Nada é gravado antes de a pessoa confirmar que guardou o código.
pub struct Fresh {
    vault: Vault,
    code: String,
    text: String,
}
impl Fresh {
    pub fn new() -> Result<Self, String> {
        let master = Key(random()?);
        let mut raw = random::<20>()?;
        let code = write_code(&raw);
        let salt = random::<16>()?;
        let nonce = random::<12>()?;
        let mut wrapped = master.0.to_vec();
        Cipher::new(&Key(mac(&raw, "orbita-codigo", &salt)?))?.apply(
            true,
            &nonce,
            MARK,
            &mut wrapped,
        )?;
        wipe(&mut raw);
        let own = windows(&mut master.0.clone(), true)?;
        let text = json!({
            "formato": 1,
            "aviso": "Chave do Backup do Órbita. Não apague: sem este arquivo o backup não abre.",
            "prova": hex(&mac(&master.0, "orbita-prova", &[])?),
            "windows": hex(&own),
            "codigo": {"sal": hex(&salt), "nonce": hex(&nonce), "chave": hex(&wrapped)},
        });
        Ok(Self {
            vault: Vault::new(&master)?,
            code,
            text: format!("{text:#}\n"),
        })
    }
    pub fn code(&self) -> &str {
        &self.code
    }
    /// Grava a chave embrulhada e só devolve o cofre se as duas formas de abrir funcionarem.
    pub fn save(self, dir: &Path) -> Result<Vault, String> {
        if exists(dir) {
            return Err("Esta pasta já tem um backup do Órbita.".into());
        }
        fs::create_dir_all(dir).map_err(|e| explain(&e))?;
        for name in FILES {
            store::publish(&dir.join(name), self.text.as_bytes())?;
        }
        for code in [None, Some(self.code.as_str())] {
            open(dir, code).map_err(|_| "A chave gravada não abriu. Tente outra pasta.")?;
        }
        Ok(self.vault.clone())
    }
}
impl Drop for Fresh {
    fn drop(&mut self) {
        // Só ASCII, então zerar mantém o texto válido.
        wipe(unsafe { self.code.as_bytes_mut() });
    }
}
fn write_code(raw: &[u8; 20]) -> String {
    let mut out = String::new();
    let (mut bits, mut have) = (0u32, 0);
    for b in raw {
        bits = bits << 8 | u32::from(*b);
        have += 8;
        while have >= 5 {
            have -= 5;
            if out.len() % 5 == 4 {
                out.push('-');
            }
            out.push(LETTERS[(bits >> have & 31) as usize].into());
        }
    }
    out
}
fn read_code(text: &str) -> Option<Key20> {
    let mut out = Key20([0; 20]);
    let (mut bits, mut have, mut at, mut count) = (0u32, 0, 0, 0);
    for c in text.chars().filter(|c| *c != '-' && !c.is_whitespace()) {
        let c = match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        };
        let value = LETTERS.iter().position(|l| char::from(*l) == c)?;
        count += 1;
        if count > 32 {
            return None;
        }
        bits = bits << 5 | value as u32;
        have += 5;
        if have >= 8 {
            have -= 8;
            out.0[at] = (bits >> have) as u8;
            at += 1;
        }
    }
    (count == 32).then_some(out)
}
struct Key20([u8; 20]);
impl Drop for Key20 {
    fn drop(&mut self) {
        wipe(&mut self.0);
    }
}

pub fn exists(dir: &Path) -> bool {
    FILES.iter().any(|f| dir.join(f).is_file())
}
/// Abre pelo Windows ou, com um código, só por ele: assim um código errado nunca parece certo.
pub fn open(dir: &Path, code: Option<&str>) -> Result<Vault, Refusal> {
    let code = match code {
        Some(text) => Some(read_code(text).ok_or_else(|| {
            "O código tem 32 letras e números. Confira e tente de novo.".to_owned()
        })?),
        None => None,
    };
    let mut readable = false;
    for name in FILES {
        let Some(v) = fs::read(dir.join(name))
            .ok()
            .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        else {
            continue;
        };
        if v["formato"] != 1 {
            return Err(Refusal::Other(
                "Este backup foi feito por uma versão mais nova do Órbita.".into(),
            ));
        }
        readable = true;
        let field = |v: &Value| v.as_str().and_then(unhex);
        let master = match &code {
            None => field(&v["windows"]).and_then(|mut raw| windows(&mut raw, false).ok()),
            Some(raw) => (|| {
                let c = &v["codigo"];
                let key = Key(mac(&raw.0, "orbita-codigo", &field(&c["sal"])?).ok()?);
                let nonce = field(&c["nonce"])?.try_into().ok()?;
                let mut data = field(&c["chave"])?;
                Cipher::new(&key)
                    .ok()?
                    .apply(false, &nonce, MARK, &mut data)
                    .ok()?;
                Some(data)
            })(),
        };
        let Some(mut raw) = master else { continue };
        let master = <Digest>::try_from(raw.as_slice()).map(Key);
        wipe(&mut raw);
        let Ok(master) = master else { continue };
        if v["prova"] == hex(&mac(&master.0, "orbita-prova", &[])?) {
            return Ok(Vault::new(&master)?);
        }
    }
    Err(match code {
        _ if !readable => Refusal::Other(
            "Não encontrei a chave deste backup, ou ela está ilegível. Confira se a pasta está completa.".into(),
        ),
        Some(_) => Refusal::Other("Este código não abre este backup. Confira e tente de novo.".into()),
        None => Refusal::NeedsCode,
    })
}
/// Falhas inventadas pelos testes. Não existe no app.
#[cfg(test)]
pub mod fault {
    use std::cell::Cell;
    thread_local! {
        /// Espaço livre que o disco diz ter.
        pub static FREE: Cell<Option<u64>> = const { Cell::new(None) };
        /// Quanto ainda cabe antes de o disco encher de verdade.
        pub static ROOM: Cell<Option<u64>> = const { Cell::new(None) };
        pub static NO_DPAPI: Cell<bool> = const { Cell::new(false) };
    }
}
#[cfg(test)]
mod tests;
