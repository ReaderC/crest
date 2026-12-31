//! Vault: passwords and 2FA codes, local only.
//!
//! - The file (`vault.bin` in the app data folder) is encrypted with Windows DPAPI,
//!   bound to the signed-in Windows user. It is decrypted per call and dropped again;
//!   no plaintext stays in memory between calls.
//! - The 4-digit PIN is stored inside the encrypted file and checked here, never in
//!   the WebView. Wrong attempts lock the vault with a growing delay that survives
//!   restarts. A 4-digit PIN is a gate, not the key: as a key it would fall in
//!   milliseconds, DPAPI protects the file.
//! - Secrets rarely reach the WebView: copying happens here, 2FA seeds never leave
//!   Rust (only the 6-digit codes do). Only "show password" returns a password.
//! - Copies are marked so clipboard histories (ours, Win+V, cloud) skip them, and
//!   passwords/codes are cleared from the clipboard after 30 s.
//! - Optional Windows Hello (setting, off by default): the secrets are additionally
//!   sealed with AES-256-GCM. The key is SHA-256 of a Windows Hello signature over a
//!   random challenge (RSA PKCS#1 v1.5 is deterministic, so the same key comes back
//!   every time). The private key lives in the TPM and signs only after Hello
//!   (face, finger, Windows PIN), so even code running as the user can't read the
//!   secrets without that confirmation. Names and usernames stay readable for the list.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU32, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::picker::{self, Pick};
use crate::vault_port::{self, ParseOutcome, MAX_IMPORT_BYTES};
use windows::core::w;
use windows::Win32::Foundation::{GlobalFree, LocalFree, HANDLE, HLOCAL, HGLOBAL};
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};

/// App-specific DPAPI entropy: other programs of the same user can't decrypt the
/// file by calling DPAPI blindly.
// The L4-Notchbar names here and in protect() predate Crest; neither is ever shown, so renaming them gains nothing.
const ENTROPY: &[u8] = b"L4-Notchbar vault v1";
/// Unlocked stays unlocked this long after the last action (the UI also locks on leave).
const UNLOCK_IDLE: Duration = Duration::from_secs(120);
/// Passwords and codes leave the clipboard after this.
const CLEAR_AFTER: Duration = Duration::from_secs(30);
const FREE_ATTEMPTS: u32 = 5;
const FIRST_LOCK_SECS: u64 = 30;
const MAX_LOCK_SECS: u64 = 15 * 60;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Password,
    Totp,
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Item {
    pub(crate) id: String,
    pub(crate) kind: Kind,
    pub(crate) name: String,
    /// Username/e-mail (passwords) or account label (2FA).
    pub(crate) username: String,
    /// Password, or the base32 seed for 2FA.
    pub(crate) secret: String,
    #[serde(default)]
    pub(crate) otp: Otp,
    pub(crate) created: u64,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub(crate) struct Otp {
    pub(crate) algorithm: String,
    pub(crate) digits: u32,
    pub(crate) period: u64,
}

impl Default for Otp {
    fn default() -> Self {
        Self { algorithm: "SHA1".into(), digits: 6, period: 30 }
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct Hello {
    /// Base64 random challenge that Windows Hello signs.
    challenge: String,
    /// Base64 nonce + AES-GCM ciphertext of {id: secret}.
    sealed: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct Data {
    pin: Option<String>,
    pin_passwords: bool,
    pin_totp: bool,
    fails: u32,
    /// Unix seconds; until then no PIN is accepted.
    locked_until: u64,
    items: Vec<Item>,
    #[serde(default)]
    hello: Option<Hello>,
    /// Hello key while the secrets are opened (never written).
    #[serde(skip)]
    key: Option<[u8; 32]>,
}

impl Default for Data {
    fn default() -> Self {
        Self { pin: None, pin_passwords: true, pin_totp: true, fails: 0, locked_until: 0, items: Vec::new(), hello: None, key: None }
    }
}

/// A scanned QR code waits here until the user has typed a name.
struct Pending {
    secret: String,
    otp: Otp,
}

#[derive(Default)]
pub struct VaultState {
    /// Serializes every read-modify-write of the file.
    lock: Mutex<()>,
    unlocked_until: Mutex<Option<Instant>>,
    /// A scanned QR code waits here until the user has typed a name.
    pending: Mutex<Option<Pending>>,
    /// Raw encrypted backup waiting for its passphrase during import (never sent to the WebView).
    pending_import: Mutex<Option<String>>,
    /// Windows Hello key, only while unlocked.
    hello_key: Mutex<Option<[u8; 32]>>,
    /// A Hello setup is waiting for its prompt. A second one would replace the TPM key the first sealed with.
    enabling: AtomicBool,
    /// Windows is locked, as `follow_session` last heard.
    session_locked: AtomicBool,
}

/// Clears `enabling` on every way out of `vault_hello_enable`.
struct Enabling<'a>(&'a AtomicBool);

impl Drop for Enabling<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

// ---------- File + DPAPI ----------

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::portable::app_data_dir(app).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("vault.bin"))
}

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
}

fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    unsafe {
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(out.pbData as *mut _)));
        bytes
    }
}

fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = CRYPT_INTEGER_BLOB::default();
    let entropy = blob(ENTROPY);
    unsafe { CryptProtectData(&blob(plain), w!("L4-Notchbar"), Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
        .map_err(|e| e.message())?;
    Ok(take(out))
}

fn unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = CRYPT_INTEGER_BLOB::default();
    let entropy = blob(ENTROPY);
    unsafe { CryptUnprotectData(&blob(cipher), None, Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
        .map_err(|_| "unreadable".to_string())?;
    Ok(take(out))
}

fn load(app: &AppHandle) -> Result<Data, String> {
    let path = path(app)?;
    // Only a missing file is an empty vault: a locked or offline one must not be saved over. Antivirus, backup and
    // sync tools hold the file for a moment, so a failed read is retried, then reported as busy, not as damaged.
    let mut tries = 0;
    let cipher = loop {
        match std::fs::read(&path) {
            Ok(c) => break c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Data::default()),
            Err(_) if tries < 2 => {
                tries += 1;
                thread::sleep(Duration::from_millis(100));
            }
            Err(_) => return Err("busy".into()),
        }
    };
    let plain = unprotect(&cipher)?;
    serde_json::from_slice(&plain).map_err(|_| "unreadable".to_string())
}

/// Like `load`, but with the secrets: with Windows Hello on this needs the key
/// from an unlock ("locked" otherwise). Every command that reads or writes a
/// secret uses this, so `save` can reseal everything.
fn load_full(app: &AppHandle, state: &VaultState) -> Result<Data, String> {
    let mut data = load(app)?;
    let Some(hello) = &data.hello else { return Ok(data) };
    if !is_unlocked(state) {
        return Err("locked".into());
    }
    let key = state.hello_key.lock().unwrap().ok_or("locked")?;
    let secrets = open_sealed(&key, &hello.sealed)?;
    for item in &mut data.items {
        if let Some(secret) = secrets.get(&item.id) {
            item.secret = secret.clone();
        }
    }
    data.key = Some(key);
    Ok(data)
}

/// Atomic and flushed: a crash or a power cut never leaves half a vault.
/// With Windows Hello the secrets are resealed (if opened) and never written in the clear.
fn save(app: &AppHandle, data: &Data) -> Result<(), String> {
    let path = path(app)?;
    let mut out = data.clone();
    if let (Some(hello), Some(key)) = (out.hello.as_mut(), data.key) {
        let secrets: HashMap<&str, &str> = data.items.iter().map(|i| (i.id.as_str(), i.secret.as_str())).collect();
        hello.sealed = seal(&key, &serde_json::to_vec(&secrets).map_err(|e| e.to_string())?)?;
    }
    if out.hello.is_some() {
        for item in &mut out.items {
            item.secret.clear();
        }
    }
    let plain = serde_json::to_vec(&out).map_err(|e| e.to_string())?;
    let cipher = protect(&plain)?;
    crate::write_atomic(&path, &cipher).map_err(|e| e.to_string())
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

// ---------- Unlock ----------

fn is_unlocked(state: &VaultState) -> bool {
    let mut until = state.unlocked_until.lock().unwrap();
    match *until {
        Some(t) if Instant::now() < t => {
            // Sliding: every action keeps it open a bit longer.
            *until = Some(Instant::now() + UNLOCK_IDLE);
            true
        }
        _ => {
            *until = None;
            *state.hello_key.lock().unwrap() = None;
            false
        }
    }
}

/// Errors "locked" when the setting asks for a PIN and the vault isn't unlocked.
fn require(state: &VaultState, needs_pin: bool) -> Result<(), String> {
    if needs_pin && !is_unlocked(state) {
        return Err("locked".into());
    }
    Ok(())
}

fn constant_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn valid_pin(pin: &str) -> bool {
    pin.len() == 4 && pin.bytes().all(|b| b.is_ascii_digit())
}

// ---------- Commands ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemInfo {
    id: String,
    kind: Kind,
    name: String,
    username: String,
    period: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    has_pin: bool,
    unlocked: bool,
    pin_passwords: bool,
    pin_totp: bool,
    /// Seconds until a PIN is accepted again (0 = now).
    locked_for: u64,
    /// The file exists but can't be decrypted (other Windows user, damaged).
    unreadable: bool,
    /// Another program holds the file right now: try again, nothing is wrong with it.
    busy: bool,
    /// Windows Hello unlocks instead of the PIN.
    hello: bool,
    items: Vec<ItemInfo>,
}

#[tauri::command(async)]
pub fn vault_status(app: AppHandle, state: State<'_, VaultState>) -> Status {
    let _guard = state.lock.lock().unwrap();
    let unlocked = is_unlocked(&state);
    match load(&app) {
        Ok(data) => Status {
            has_pin: data.pin.is_some(),
            unlocked,
            pin_passwords: data.pin_passwords,
            pin_totp: data.pin_totp,
            locked_for: data.locked_until.saturating_sub(now_secs()),
            unreadable: false,
            busy: false,
            hello: data.hello.is_some(),
            items: data
                .items
                .iter()
                .map(|i| ItemInfo { id: i.id.clone(), kind: i.kind, name: i.name.clone(), username: i.username.clone(), period: i.otp.period })
                .collect(),
        },
        Err(e) => Status { has_pin: false, unlocked: false, pin_passwords: true, pin_totp: true, locked_for: 0, unreadable: e != "busy", busy: e == "busy", hello: false, items: Vec::new() },
    }
}

/// First PIN. Only allowed while none exists.
#[tauri::command(async)]
pub fn vault_setup(pin: String, app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    if !valid_pin(&pin) {
        return Err("pin-format".into());
    }
    let mut data = load(&app)?;
    if data.pin.is_some() {
        return Err("pin-exists".into());
    }
    data.pin = Some(pin);
    save(&app, &data)?;
    *state.unlocked_until.lock().unwrap() = Some(Instant::now() + UNLOCK_IDLE);
    Ok(())
}

/// Errors: "wrong:<attempts left>" or "lockout:<seconds>".
#[tauri::command(async)]
pub fn vault_unlock(pin: String, app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    let mut data = load(&app)?;
    if data.hello.is_some() {
        return Err("hello".into());
    }
    let now = now_secs();
    if data.locked_until > now {
        return Err(format!("lockout:{}", data.locked_until - now));
    }
    let Some(stored) = data.pin.as_deref() else { return Err("no-pin".into()) };
    if constant_eq(stored, &pin) {
        if data.fails != 0 {
            data.fails = 0;
            save(&app, &data)?;
        }
        *state.unlocked_until.lock().unwrap() = Some(Instant::now() + UNLOCK_IDLE);
        return Ok(());
    }
    data.fails += 1;
    let result = if data.fails >= FREE_ATTEMPTS {
        // 30 s, 60 s, 120 s â€¦ up to 15 min.
        let secs = (FIRST_LOCK_SECS << (data.fails - FREE_ATTEMPTS).min(10)).min(MAX_LOCK_SECS);
        data.locked_until = now + secs;
        Err(format!("lockout:{secs}"))
    } else {
        Err(format!("wrong:{}", FREE_ATTEMPTS - data.fails))
    };
    save(&app, &data)?;
    result
}

#[tauri::command(async)]
pub fn vault_lock(state: State<'_, VaultState>) {
    // Behind a save or unlock still under way, as on the main thread before, so a lock right after an unlock is not undone by it.
    let _guard = state.lock.lock().unwrap();
    lock(&state);
}

/// Windows locks or unlocks (sysevents.rs): the vault closes with it, whether or not its page is left. On the way back too, as a
/// Windows Hello prompt answered just before the lock opens it behind that.
pub(crate) fn follow_session(state: &VaultState, locked: bool) {
    if state.session_locked.swap(locked, Ordering::SeqCst) != locked {
        let _guard = state.lock.lock().unwrap();
        lock(state);
    }
}

/// Leaves the backup that waits for its passphrase, which is still encrypted: the notch locks as its Vault closes, while the
/// settings page goes on with the import after the PIN. The page drops it when it is left.
fn lock(state: &VaultState) {
    *state.unlocked_until.lock().unwrap() = None;
    *state.pending.lock().unwrap() = None;
    *state.hello_key.lock().unwrap() = None;
}

/// New (id = None) or edited password. Editing needs the PIN when passwords are protected.
#[tauri::command(async)]
pub fn vault_save_password(
    id: Option<String>,
    name: String,
    username: String,
    password: String,
    app: AppHandle,
    state: State<'_, VaultState>,
) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    let mut data = load_full(&app, &state)?;
    if data.pin.is_none() {
        return Err("no-pin".into());
    }
    let name = name.trim().to_string();
    if name.is_empty() || password.is_empty() {
        return Err("missing".into());
    }
    let username = username.trim().to_string();
    match id {
        Some(id) => {
            require(&state, data.pin_passwords)?;
            let item = data.items.iter_mut().find(|i| i.id == id && i.kind == Kind::Password).ok_or("not-found")?;
            item.name = name;
            item.username = username;
            item.secret = password;
        }
        None => data.items.push(Item {
            id: new_id(),
            kind: Kind::Password,
            name,
            username,
            secret: password,
            otp: Otp::default(),
            created: now_secs(),
        }),
    }
    save(&app, &data)
}

/// New 2FA entry. `secret` = typed base32 key or otpauth:// link; None = the scanned QR code.
#[tauri::command(async)]
pub fn vault_add_totp(
    name: String,
    account: String,
    secret: Option<String>,
    app: AppHandle,
    state: State<'_, VaultState>,
) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("missing".into());
    }
    let mut data = load_full(&app, &state)?;
    let (secret, otp, label_account) = match secret {
        Some(text) => parse_input(&text)?,
        None => {
            let pending = state.pending.lock().unwrap().take().ok_or("no-scan")?;
            (pending.secret, pending.otp, String::new())
        }
    };
    if data.pin.is_none() {
        return Err("no-pin".into());
    }
    let account = if account.trim().is_empty() { label_account } else { account.trim().to_string() };
    data.items.push(Item { id: new_id(), kind: Kind::Totp, name, username: account, secret, otp, created: now_secs() });
    save(&app, &data)
}

/// Always needs the PIN, so nobody can wipe entries in passing.
#[tauri::command(async)]
pub fn vault_delete(id: String, app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    require(&state, true)?;
    let mut data = load_full(&app, &state)?;
    data.items.retain(|i| i.id != id);
    save(&app, &data)
}

/// Shows a password once (the UI hides it again after a few seconds).
#[tauri::command(async)]
pub fn vault_reveal(id: String, app: AppHandle, state: State<'_, VaultState>) -> Result<String, String> {
    let _guard = state.lock.lock().unwrap();
    let data = load_full(&app, &state)?;
    require(&state, data.pin_passwords)?;
    let item = data.items.into_iter().find(|i| i.id == id && i.kind == Kind::Password).ok_or("not-found")?;
    Ok(item.secret)
}

/// field: "username" | "password" | "code". Copied without entering any clipboard history.
#[tauri::command(async)]
pub fn vault_copy(id: String, field: String, app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    let data = if field == "username" { load(&app)? } else { load_full(&app, &state)? };
    let item = data.items.iter().find(|i| i.id == id).ok_or("not-found")?;
    let (text, clear) = match (field.as_str(), item.kind) {
        ("username", _) => (item.username.clone(), false),
        ("password", Kind::Password) => {
            require(&state, data.pin_passwords)?;
            (item.secret.clone(), true)
        }
        ("code", Kind::Totp) => {
            require(&state, data.pin_totp)?;
            (totp(item, now_secs())?, true)
        }
        _ => return Err("field".into()),
    };
    if text.is_empty() {
        return Err("empty".into());
    }
    copy_private(&text, clear)
}

/// The password in the open form, which may not be saved yet (a generated one): copied the same private way, and
/// emptied after 30 s. It is already in the page, so nothing new leaves the vault and no PIN is asked.
#[tauri::command(async)]
pub fn vault_copy_text(text: String) -> Result<(), String> {
    if text.is_empty() {
        return Err("empty".into());
    }
    copy_private(&text, true)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    id: String,
    code: String,
    /// Seconds left of the current code.
    remaining: u64,
    period: u64,
}

#[tauri::command(async)]
pub fn vault_codes(app: AppHandle, state: State<'_, VaultState>) -> Result<Vec<Code>, String> {
    let _guard = state.lock.lock().unwrap();
    // The view polls this: only the user's own actions may slide the idle timer, or an open view never relocks.
    let deadline = *state.unlocked_until.lock().unwrap();
    let data = load_full(&app, &state)?;
    require(&state, data.pin_totp)?;
    *state.unlocked_until.lock().unwrap() = deadline;
    let now = now_secs();
    data.items
        .iter()
        .filter(|i| i.kind == Kind::Totp)
        .map(|i| {
            let period = i.otp.period.max(1);
            Ok(Code { id: i.id.clone(), code: totp(i, now)?, remaining: period - now % period, period })
        })
        .collect()
}

/// Turning a PIN requirement off needs the PIN; turning it on doesn't.
#[tauri::command(async)]
pub fn vault_options(pin_passwords: bool, pin_totp: bool, app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    let mut data = load(&app)?;
    let weakens = (!pin_passwords && data.pin_passwords) || (!pin_totp && data.pin_totp);
    require(&state, weakens)?;
    data.pin_passwords = pin_passwords;
    data.pin_totp = pin_totp;
    save(&app, &data)
}

#[tauri::command(async)]
pub fn vault_change_pin(pin: String, app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    if !valid_pin(&pin) {
        return Err("pin-format".into());
    }
    require(&state, true)?;
    let mut data = load(&app)?;
    data.pin = Some(pin);
    save(&app, &data)
}

/// Forgot the PIN: deletes everything. There is no other way back in.
#[tauri::command(async)]
pub fn vault_reset(app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let _guard = state.lock.lock().unwrap();
    *state.unlocked_until.lock().unwrap() = None;
    *state.pending.lock().unwrap() = None;
    *state.pending_import.lock().unwrap() = None;
    *state.hello_key.lock().unwrap() = None;
    thread::spawn(hello::delete);
    let path = path(&app)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Scan {
    issuer: String,
    account: String,
}

/// Reads a QR code from the clipboard (screenshot or copied image file) and empties it after a valid code.
/// Errors: "no-image", "no-qr", "not-otp".
#[tauri::command]
pub async fn vault_scan(state: State<'_, VaultState>) -> Result<Scan, String> {
    let (text, seq) = tauri::async_runtime::spawn_blocking(scan_clipboard).await.map_err(|e| e.to_string())??;
    let (secret, otp, issuer, account) = parse_otpauth(&text).ok_or("not-otp")?;
    // The screenshot holds the seed in the clear: it must not stay in the clipboard or its histories.
    thread::spawn(move || clear_if_unchanged(seq));
    *state.pending.lock().unwrap() = Some(Pending { secret, otp });
    Ok(Scan { issuer, account })
}

// ---------- Import & Export ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    path: String,
    passwords: usize,
    totp: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    needs_passphrase: bool,
    added_passwords: usize,
    added_totp: usize,
    skipped: usize,
    not_imported: usize,
    plaintext: bool,
}

fn export_dir(app: &AppHandle) -> Option<PathBuf> {
    let docs = app.path().document_dir().ok()?;
    let backups = docs.join("Crest").join("Backups");
    if backups.is_dir() { Some(backups) } else { Some(docs) }
}

/// Exports vault entries as an encrypted `.crestvault` backup (PBKDF2-HMAC-SHA256 + AES-256-GCM) via the native Save dialog.
/// Reads secrets only after the Save dialog closes, with a fresh lock check on both sides so nothing is read early.
#[tauri::command]
pub async fn vault_export(
    passphrase: String,
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, VaultState>,
) -> Result<Option<ExportResult>, String> {
    if passphrase.chars().count() < vault_port::MIN_PASSPHRASE_LEN {
        return Err("passphrase-short".into());
    }
    {
        let _guard = state.lock.lock().unwrap();
        require(&state, true)?;
        let data = load(&app)?;
        if data.pin.is_none() {
            return Err("no-pin".into());
        }
        if data.items.is_empty() {
            return Err("nothing-to-export".into());
        }
    }

    let date = jiff::Zoned::now().strftime("%Y-%m-%d").to_string();
    let Some(chosen) = picker::save_file("Crest Vault", "crestvault", format!("Crest vault {date}.crestvault"), export_dir(&app), &window).await else {
        return Ok(None);
    };

    // Re-check the lock and read full secrets only after the user picked the destination.
    let items = {
        let _guard = state.lock.lock().unwrap();
        require(&state, true)?;
        let data = load_full(&app, &state)?;
        if data.pin.is_none() {
            return Err("no-pin".into());
        }
        if data.items.is_empty() {
            return Err("nothing-to-export".into());
        }
        data.items
    };

    let pw_count = items.iter().filter(|i| i.kind == Kind::Password).count();
    let totp_count = items.iter().filter(|i| i.kind == Kind::Totp).count();
    let content = tauri::async_runtime::spawn_blocking(move || vault_port::encrypt_backup(&items, &passphrase))
        .await
        .map_err(|_| "write".to_string())??;

    let path_for_write = chosen.clone();
    tauri::async_runtime::spawn_blocking(move || write_backup(Path::new(&path_for_write), content.as_bytes()))
        .await
        .map_err(|_| "write".to_string())?
        .map_err(|_| "write".to_string())?;
    Ok(Some(ExportResult { path: chosen, passwords: pw_count, totp: totp_count }))
}

/// The temp file takes the whole name plus ".tmp": the "name.tmp" of `write_atomic` could be a file of the person's.
fn write_backup(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    crate::write_through(Path::new(&tmp), path, bytes)
}

fn read_import_file(path: &Path) -> Result<String, String> {
    let mut text = String::new();
    File::open(path)
        .and_then(|f| f.take(MAX_IMPORT_BYTES + 1).read_to_string(&mut text))
        .map_err(|_| "import-unreadable".to_string())?;
    if text.len() as u64 > MAX_IMPORT_BYTES {
        return Err("import-too-big".into());
    }
    Ok(text)
}

fn now_nanos() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
}

/// Picks a backup/export file (encrypted .crestvault, Bitwarden/Aegis JSON, password CSV, or otpauth:// .txt)
/// and merges entries into the unlocked vault. For encrypted backups, caches the raw text in Rust and asks for the passphrase.
#[tauri::command]
pub async fn vault_import_pick(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, VaultState>,
) -> Result<Option<ImportResult>, String> {
    {
        let _guard = state.lock.lock().unwrap();
        require(&state, true)?;
        let data = load(&app)?;
        if data.pin.is_none() {
            return Err("no-pin".into());
        }
    }

    let Some(chosen) = picker::pick(
        Pick::File { name: "Vault import", exts: &["crestvault", "json", "csv", "txt"], dir: export_dir(&app) },
        &window,
    )
    .await
    else {
        return Ok(None);
    };

    let text = tauri::async_runtime::spawn_blocking(move || read_import_file(Path::new(&chosen)))
        .await
        .map_err(|_| "import-unreadable".to_string())??;

    let outcome = vault_port::parse_import(&text, None)?;
    match outcome {
        ParseOutcome::NeedsPassphrase => {
            *state.pending_import.lock().unwrap() = Some(text);
            Ok(Some(ImportResult { needs_passphrase: true, added_passwords: 0, added_totp: 0, skipped: 0, not_imported: 0, plaintext: false }))
        }
        ParseOutcome::Parsed(parsed) => {
            let _guard = state.lock.lock().unwrap();
            require(&state, true)?;
            let mut data = load_full(&app, &state)?;
            let summary = vault_port::merge_items(&mut data.items, parsed.entries, now_nanos(), now_secs());
            if summary.added_passwords > 0 || summary.added_totp > 0 {
                save(&app, &data)?;
            }
            Ok(Some(ImportResult {
                needs_passphrase: false,
                added_passwords: summary.added_passwords,
                added_totp: summary.added_totp,
                skipped: summary.skipped,
                not_imported: parsed.not_imported,
                plaintext: parsed.plaintext,
            }))
        }
    }
}

/// Decrypts the pending encrypted backup with `passphrase` and merges its entries into the vault.
#[tauri::command]
pub async fn vault_import_decrypt(
    passphrase: String,
    app: AppHandle,
    state: State<'_, VaultState>,
) -> Result<ImportResult, String> {
    let raw = state.pending_import.lock().unwrap().clone().ok_or("no-import")?;
    let parsed = tauri::async_runtime::spawn_blocking(move || vault_port::decrypt_backup(&raw, &passphrase))
        .await
        .map_err(|_| "import-unreadable".to_string())??;

    let _guard = state.lock.lock().unwrap();
    require(&state, true)?;
    let mut data = load_full(&app, &state)?;
    let summary = vault_port::merge_items(&mut data.items, parsed.entries, now_nanos(), now_secs());
    if summary.added_passwords > 0 || summary.added_totp > 0 {
        save(&app, &data)?;
    }
    *state.pending_import.lock().unwrap() = None;
    Ok(ImportResult {
        needs_passphrase: false,
        added_passwords: summary.added_passwords,
        added_totp: summary.added_totp,
        skipped: summary.skipped,
        not_imported: parsed.not_imported,
        plaintext: parsed.plaintext,
    })
}

/// Discards any pending encrypted import when the user cancels the passphrase prompt.
#[tauri::command(async)]
pub fn vault_import_cancel(state: State<'_, VaultState>) {
    *state.pending_import.lock().unwrap() = None;
}

// ---------- Windows Hello ----------

#[tauri::command]
pub async fn vault_hello_supported() -> bool {
    tauri::async_runtime::spawn_blocking(hello::supported).await.unwrap_or(false)
}

/// Shows the Windows Hello prompt; on success the vault is unlocked with the key.
/// Errors: "hello-cancel", "hello-missing" (credential gone), "hello-failed".
#[tauri::command]
pub async fn vault_hello_unlock(app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    let challenge = {
        let _guard = state.lock.lock().unwrap();
        let hello = load(&app)?.hello.ok_or("no-hello")?;
        b64(&hello.challenge)?
    };
    let key = tauri::async_runtime::spawn_blocking(move || hello::derive_key(false, &challenge))
        .await
        .map_err(|e| e.to_string())??;
    let _guard = state.lock.lock().unwrap();
    let hello = load(&app)?.hello.ok_or("no-hello")?;
    // GCM authenticates: a wrong key can't open the seal.
    open_sealed(&key, &hello.sealed).map_err(|_| "hello-failed".to_string())?;
    *state.hello_key.lock().unwrap() = Some(key);
    *state.unlocked_until.lock().unwrap() = Some(Instant::now() + UNLOCK_IDLE);
    Ok(())
}

/// Turns Windows Hello on. Needs the PIN unlock first; creates the TPM key (prompt).
#[tauri::command]
pub async fn vault_hello_enable(app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    // A second click while the prompt is up: the first call finishes the job.
    if state.enabling.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let _enabling = Enabling(&state.enabling);
    {
        let _guard = state.lock.lock().unwrap();
        let data = load(&app)?;
        if data.hello.is_some() {
            return Ok(());
        }
        if data.pin.is_none() {
            return Err("no-pin".into());
        }
        require(&state, true)?;
    }
    let challenge = Aes256Gcm::generate_key(&mut OsRng).to_vec();
    let sign = challenge.clone();
    let key = tauri::async_runtime::spawn_blocking(move || hello::derive_key(true, &sign))
        .await
        .map_err(|e| e.to_string())??;
    let _guard = state.lock.lock().unwrap();
    let mut data = load(&app)?;
    if data.hello.is_some() {
        return Ok(());
    }
    data.hello = Some(Hello { challenge: base64::engine::general_purpose::STANDARD.encode(&challenge), sealed: String::new() });
    data.key = Some(key);
    save(&app, &data)?;
    *state.hello_key.lock().unwrap() = Some(key);
    *state.unlocked_until.lock().unwrap() = Some(Instant::now() + UNLOCK_IDLE);
    Ok(())
}

/// Turns Windows Hello off: needs a Hello unlock; the secrets go back under DPAPI only.
#[tauri::command]
pub async fn vault_hello_disable(app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    {
        let _guard = state.lock.lock().unwrap();
        let mut data = load_full(&app, &state)?;
        if data.hello.is_none() {
            return Ok(());
        }
        data.hello = None;
        data.key = None;
        save(&app, &data)?;
        *state.hello_key.lock().unwrap() = None;
    }
    let _ = tauri::async_runtime::spawn_blocking(hello::delete).await;
    Ok(())
}

fn b64(s: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD.decode(s).map_err(|_| "unreadable".to_string())
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Result<String, String> {
    let cipher = Aes256Gcm::new(key.into());
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let mut out = nonce.to_vec();
    out.extend(cipher.encrypt(&nonce, plain).map_err(|_| "seal".to_string())?);
    Ok(base64::engine::general_purpose::STANDARD.encode(out))
}

fn open_sealed(key: &[u8; 32], sealed: &str) -> Result<HashMap<String, String>, String> {
    if sealed.is_empty() {
        return Ok(HashMap::new());
    }
    let bytes = b64(sealed)?;
    if bytes.len() < 12 {
        return Err("unreadable".into());
    }
    let (nonce, body) = bytes.split_at(12);
    let plain = Aes256Gcm::new(key.into())
        .decrypt(Nonce::from_slice(nonce), body)
        .map_err(|_| "unreadable".to_string())?;
    serde_json::from_slice(&plain).map_err(|_| "unreadable".to_string())
}

mod hello {
    use sha2::{Digest, Sha256};
    use windows::core::HSTRING;
    use windows::Security::Credentials::{KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus};
    use windows::Security::Cryptography::CryptographicBuffer;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    const NAME: &str = "Crest Vault";

    fn init() {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    }

    pub fn supported() -> bool {
        init();
        KeyCredentialManager::IsSupportedAsync().and_then(|op| op.join()).unwrap_or(false)
    }

    fn status(s: KeyCredentialStatus) -> Result<(), String> {
        match s {
            KeyCredentialStatus::Success => Ok(()),
            KeyCredentialStatus::UserCanceled => Err("hello-cancel".into()),
            KeyCredentialStatus::NotFound => Err("hello-missing".into()),
            _ => Err("hello-failed".into()),
        }
    }

    /// Signs the challenge with the Hello key (prompt) → SHA-256 = AES key.
    /// `create`: make a new key first (turning Hello on).
    pub fn derive_key(create: bool, challenge: &[u8]) -> Result<[u8; 32], String> {
        init();
        let fail = |_: windows::core::Error| "hello-failed".to_string();
        let name = HSTRING::from(NAME);
        let result = if create {
            KeyCredentialManager::RequestCreateAsync(&name, KeyCredentialCreationOption::ReplaceExisting).and_then(|op| op.join())
        } else {
            KeyCredentialManager::OpenAsync(&name).and_then(|op| op.join())
        }
        .map_err(fail)?;
        status(result.Status().map_err(fail)?)?;
        let credential = result.Credential().map_err(fail)?;
        let data = CryptographicBuffer::CreateFromByteArray(challenge).map_err(fail)?;
        let signed = credential.RequestSignAsync(&data).and_then(|op| op.join()).map_err(fail)?;
        status(signed.Status().map_err(fail)?)?;
        let mut bytes = windows::core::Array::<u8>::new();
        CryptographicBuffer::CopyToByteArray(&signed.Result().map_err(fail)?, &mut bytes).map_err(fail)?;
        Ok(Sha256::digest(bytes.as_slice()).into())
    }

    pub fn delete() {
        init();
        let _ = KeyCredentialManager::DeleteAsync(&HSTRING::from(NAME)).and_then(|op| op.join());
    }
}

fn new_id() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{nanos:x}")
}

// ---------- TOTP (RFC 6238) ----------

macro_rules! hmac {
    ($hash:ty, $key:expr, $msg:expr) => {{
        let mut mac = <Hmac<$hash> as Mac>::new_from_slice($key).expect("HMAC takes any key length");
        mac.update($msg);
        mac.finalize().into_bytes().to_vec()
    }};
}


fn totp(item: &Item, now: u64) -> Result<String, String> {
    let key = base32(&item.secret).ok_or("secret")?;
    let counter = (now / item.otp.period.max(1)).to_be_bytes();
    let hash = match item.otp.algorithm.as_str() {
        "SHA256" => hmac!(sha2::Sha256, &key, &counter),
        "SHA512" => hmac!(sha2::Sha512, &key, &counter),
        _ => hmac!(sha1::Sha1, &key, &counter),
    };
    let offset = (hash[hash.len() - 1] & 0x0f) as usize;
    let bin = u32::from_be_bytes([hash[offset] & 0x7f, hash[offset + 1], hash[offset + 2], hash[offset + 3]]);
    let digits = item.otp.digits.clamp(6, 8);
    Ok(format!("{:0width$}", bin % 10u32.pow(digits), width = digits as usize))
}

/// RFC 4648 base32, case-insensitive, ignores spaces, dashes and padding.
fn base32(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut buffer, mut bits) = (0u32, 0u32);
    for c in input.chars().filter(|c| !matches!(c, ' ' | '-' | '=')) {
        let v = match c.to_ascii_uppercase() {
            c @ 'A'..='Z' => c as u32 - 'A' as u32,
            c @ '2'..='7' => c as u32 - '2' as u32 + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | v;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// Normalized base32 seed: uppercase without spaces. At least 80 bits (RFC 4226 minimum is 128,
/// but some services use 80).
pub(crate) fn normalize_secret(raw: &str) -> Option<String> {
    let secret: String = raw.chars().filter(|c| !matches!(c, ' ' | '-' | '=')).map(|c| c.to_ascii_uppercase()).collect();
    (base32(&secret)?.len() >= 10).then_some(secret)
}

/// Typed input: a base32 key or a full otpauth:// link.
pub(crate) fn parse_input(text: &str) -> Result<(String, Otp, String), String> {
    let text = text.trim();
    if text.starts_with("otpauth://") {
        let (secret, otp, _, account) = parse_otpauth(text).ok_or("not-otp")?;
        return Ok((secret, otp, account));
    }
    Ok((normalize_secret(text).ok_or("secret")?, Otp::default(), String::new()))
}

/// otpauth://totp/Issuer:account?secret=â€¦&issuer=â€¦&algorithm=SHA1&digits=6&period=30
pub(crate) fn parse_otpauth(url: &str) -> Option<(String, Otp, String, String)> {
    let rest = url.trim().strip_prefix("otpauth://")?;
    let (kind, rest) = rest.split_once('/')?;
    if !kind.eq_ignore_ascii_case("totp") {
        return None;
    }
    let (label, query) = rest.split_once('?').unwrap_or((rest, ""));
    let label = percent_decode(label, false);
    let (label_issuer, account) = match label.split_once(':') {
        Some((i, a)) => (i.trim().to_string(), a.trim().to_string()),
        None => (String::new(), label.trim().to_string()),
    };
    let mut otp = Otp::default();
    let (mut secret, mut issuer) = (None, None);
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let v = percent_decode(v, true);
        match k.to_ascii_lowercase().as_str() {
            "secret" => secret = normalize_secret(&v),
            "issuer" => issuer = Some(v.trim().to_string()),
            "algorithm" => otp.algorithm = v.to_ascii_uppercase(),
            "digits" => otp.digits = v.parse().ok().filter(|d| (6..=8).contains(d))?,
            "period" => otp.period = v.parse().ok().filter(|p| (1..=300).contains(p))?,
            _ => {}
        }
    }
    if !matches!(otp.algorithm.as_str(), "SHA1" | "SHA256" | "SHA512") {
        return None;
    }
    Some((secret?, otp, issuer.filter(|i| !i.is_empty()).unwrap_or(label_issuer), account))
}

/// `plus`: '+' is a space (query values), in a path it is a literal plus.
fn percent_decode(s: &str, plus: bool) -> String {
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push(h << 4 | l);
                i += 3;
                continue;
            }
        }
        out.push(if plus && bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ---------- QR from the clipboard ----------

/// The QR text and the clipboard sequence number it was read at.
fn scan_clipboard() -> Result<(String, u32), String> {
    let seq = unsafe { GetClipboardSequenceNumber() };
    let mut clipboard = arboard::Clipboard::new().map_err(|_| "no-image")?;
    // Over white: a code on a transparent background reads too (qr.rs).
    let (w, h, luma) = if let Ok(img) = clipboard.get_image() {
        (img.width, img.height, crate::qr::luma_over_white(&img.bytes))
    } else if let Some(file) = clipboard.get().file_list().ok().and_then(|f| f.into_iter().next()) {
        let img = image::open(file).map_err(|_| "no-image")?.to_rgba8();
        (img.width() as usize, img.height() as usize, crate::qr::luma_over_white(img.as_raw()))
    } else {
        return Err("no-image".into());
    };
    crate::qr::decode(w, h, &luma).map(|text| (text, seq)).ok_or_else(|| "no-qr".into())
}

// ---------- Private clipboard ----------

/// Writes text and marks it so clipboard histories skip it (KeePass/1Password convention).
/// The clipboard must already be open; the caller closes it.
unsafe fn write_private_open(text: &str) -> windows::core::Result<()> {
    EmptyClipboard()?;
    let wide: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    set_data(13 /* CF_UNICODETEXT */, bytes_of(&wide))?;
    let zero = 0u32.to_ne_bytes();
    set_data(RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing")), &zero)?;
    set_data(RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory")), &zero)?;
    set_data(RegisterClipboardFormatW(w!("CanUploadToCloudClipboard")), &zero)?;
    Ok(())
}

/// Writes text marked private, clearing it after 30 s when `clear` (a secret).
pub(crate) fn copy_private(text: &str, clear: bool) -> Result<(), String> {
    // A secret write in flight counts as the secret being on the clipboard
    // (secret_on_clipboard): the selection capture must refuse from the moment
    // the write starts, not only once the sequence is registered, or its
    // restore could put the secret back under a new sequence and defeat the
    // timed clear. A count, not a flag, so two secret copies at once (the
    // vault and a notice code) cannot clear each other's mark.
    if clear {
        SECRET_WRITING.fetch_add(1, Ordering::Relaxed);
    }
    let mut written_seq = 0;
    let result = write_clipboard(|| unsafe {
        write_private_open(text)?;
        // Read and registered while the clipboard is still open, so no
        // other process can write between the text landing and its
        // sequence being known: registering after the close could record
        // a stranger's copy instead, refusing captures over it and
        // clearing it 30 s later as if it were the secret.
        written_seq = GetClipboardSequenceNumber();
        if clear {
            SECRET_SEQ.store(written_seq, Ordering::Relaxed);
            // The sequence alone does not survive a clipboard manager
            // rewriting the copy (adding its own formats moves it, seen
            // on-device with Ditto): the secret then went unrecognised by
            // the capture gate and its timed clear gave up. A hash of the
            // text is the steadier witness, as for a restore; only the
            // hash is kept, never the secret itself, and it is dropped
            // once the clear has run or other content is observed.
            SECRET_HASH.store(restore_hash(text), Ordering::Relaxed);
        } else {
            // A username copy carries the same marks but no timed clear runs
            // on it, so a capture copying over it and putting it back
            // defeats nothing: remembered like a restore, so its marks do
            // not refuse every later press until something else is copied
            // (own_private_on_clipboard).
            OWN_SEQ.store(written_seq, Ordering::Relaxed);
            OWN_HASH.store(restore_hash(text), Ordering::Relaxed);
        }
        Ok(())
    });
    if clear {
        SECRET_WRITING.fetch_sub(1, Ordering::Relaxed);
    }
    result?;
    if clear {
        let hash = restore_hash(text);
        thread::spawn(move || {
            thread::sleep(CLEAR_AFTER);
            clear_secret_if_unchanged(written_seq, hash);
        });
    }
    Ok(())
}

/// Puts `text` back only if the clipboard sequence is still `seq`, judged and
/// written under one clipboard session: a copy arriving after the caller's
/// judgement but before the write moves the sequence and is left alone, and a
/// copy arriving during the session cannot open the clipboard until this
/// write is done and then lands after it. One attempt only, never the retry
/// of write_clipboard: waiting out a holder is exactly how a restore ends up
/// overwriting the copy that holder was writing. False means nothing was
/// written (held, or the sequence moved); the caller re-judges.
pub(crate) fn copy_private_at_seq(text: &str, seq: u32) -> bool {
    unsafe {
        if OpenClipboard(None).is_err() {
            return false;
        }
        let written = GetClipboardSequenceNumber() == seq && write_private_open(text).is_ok();
        if written {
            // The restore's own private marks, remembered by sequence: the
            // next capture must not read them as an external password
            // manager's mark on the text it just put back (restore_on_clipboard).
            RESTORE_SEQ.store(GetClipboardSequenceNumber(), Ordering::Relaxed);
            RESTORE_HASH.store(restore_hash(text), Ordering::Relaxed);
        }
        let _ = CloseClipboard();
        written
    }
}

/// Whether the clipboard content at `seq` is a restore copy_private_at_seq
/// wrote, private marks and all: that text passed the capture's private-mark
/// gate unmarked before it was copied over, and no timed clear is running on
/// it, so the marks alone must not refuse the next capture. Any later copy
/// moves the sequence and is judged on its own marks again.
pub(crate) fn restore_on_clipboard(seq: u32, text: &str) -> bool {
    if seq != 0 && RESTORE_SEQ.load(Ordering::Relaxed) == seq {
        return true;
    }
    // The sequence alone is not enough: a clipboard manager that rewrites the
    // restore (adding its own formats) moves the sequence while the marks and
    // the text stay, and the next capture then refused over Crest's own marks
    // (seen on-device with Ditto running). The text itself is the steadier
    // witness: it passed the gate unmarked before it was copied over, so the
    // same text arriving marked is the restore, however often it was rewritten.
    // Only a hash is kept, never the text.
    let hash = RESTORE_HASH.load(Ordering::Relaxed);
    if hash != 0 && hash == restore_hash(text) {
        return true;
    }
    // Something else is on the clipboard now: the remembered restore is gone,
    // and its hash must not exempt a later marked copy that happens to carry
    // the same text (an external manager's entry, say). Cleared here, where
    // the gate observes the clipboard; captures are serialised by their lock,
    // so no restore is being written while this runs. Empty text observes
    // nothing and clears nothing.
    if hash != 0 && !text.trim_end().is_empty() {
        RESTORE_HASH.store(0, Ordering::Relaxed);
        RESTORE_SEQ.store(0, Ordering::Relaxed);
    }
    false
}

/// Whether the clipboard content at `seq` is Crest's own marked copy that no
/// timed clear runs on (a Vault username): copying over it and putting it
/// back defeats no clear, so its marks must not refuse the capture the way an
/// external manager's do. Judged by sequence, then by text hash where a
/// clipboard manager's rewrite moved the sequence, as restore_on_clipboard.
/// The same clearing applies once something else is observed there.
pub(crate) fn own_private_on_clipboard(seq: u32, text: &str) -> bool {
    if seq != 0 && OWN_SEQ.load(Ordering::Relaxed) == seq {
        return true;
    }
    let hash = OWN_HASH.load(Ordering::Relaxed);
    if hash != 0 && hash == restore_hash(text) {
        return true;
    }
    if hash != 0 && !text.trim_end().is_empty() {
        OWN_HASH.store(0, Ordering::Relaxed);
        OWN_SEQ.store(0, Ordering::Relaxed);
    }
    false
}

fn restore_hash(text: &str) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    // Trailing whitespace is not part of the witness: a manager rewriting the
    // copy may add or drop a final newline, and same_copy_text already treats
    // that difference as the same copy on the capture side.
    text.trim_end().hash(&mut hasher);
    // 0 means none stored.
    hasher.finish() | 1
}

/// Opens the clipboard, retrying while another app holds it for a moment, runs `write` and closes it again.
pub(crate) fn write_clipboard(write: impl FnOnce() -> windows::core::Result<()>) -> Result<(), String> {
    unsafe {
        let mut opened = false;
        for _ in 0..10 {
            if OpenClipboard(None).is_ok() {
                opened = true;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        if !opened {
            return Err("clipboard".into());
        }
        let result = write();
        let _ = CloseClipboard();
        result.map_err(|e| e.message())
    }
}

/// Sequence number of the last secret copied, for the clear when Crest quits (0: none).
static SECRET_SEQ: AtomicU32 = AtomicU32::new(0);

/// Hash of the last secret copied (0: none), for recognising it after a
/// clipboard manager's rewrite moved SECRET_SEQ (secret_text_on_clipboard).
static SECRET_HASH: AtomicU64 = AtomicU64::new(0);

/// Secret writes in flight (copy_private with `clear`): while one runs, the
/// secret is treated as already on the clipboard (secret_on_clipboard).
static SECRET_WRITING: AtomicU32 = AtomicU32::new(0);

/// Sequence number of the last restore written by copy_private_at_seq
/// (0: none), for restore_on_clipboard.
static RESTORE_SEQ: AtomicU32 = AtomicU32::new(0);

/// Hash of the last restore's text (0: none), for restore_on_clipboard when a
/// clipboard manager's rewrite has moved the sequence past RESTORE_SEQ.
static RESTORE_HASH: AtomicU64 = AtomicU64::new(0);

/// Sequence and text hash of the last marked copy Crest wrote with no timed
/// clear on it (a Vault username), for own_private_on_clipboard.
static OWN_SEQ: AtomicU32 = AtomicU32::new(0);
static OWN_HASH: AtomicU64 = AtomicU64::new(0);

/// Whether the clipboard still holds the Vault's secret, judged by sequence
/// alone: the sequence is the one the secret was copied at, so the timed
/// clear will still take it, or a secret write is in flight and about to
/// land there. A simulated copy over it would restore the secret under a
/// new sequence and defeat that clear, so the selection capture refuses
/// while this holds (selection.rs). Callers with the clipboard text already
/// read use secret_text_on_clipboard instead, which also recognises the
/// secret after a manager's rewrite moved the sequence; the sequence-only
/// callers are late gates behind that judgement, where a rewritten secret
/// has already refused as marked text before any chord is sent.
pub(crate) fn secret_on_clipboard() -> bool {
    if SECRET_WRITING.load(Ordering::Relaxed) != 0 {
        return true;
    }
    let seq = SECRET_SEQ.load(Ordering::Relaxed);
    seq != 0 && unsafe { GetClipboardSequenceNumber() } == seq
}

/// Whether the clipboard content at `seq`, whose text the caller already
/// read, is the Vault's secret: by sequence, or by the text's hash where a
/// clipboard manager rewrote the copy and moved the sequence (the marks and
/// the text stay; seen on-device with Ditto, where the secret fell through
/// to the generic marked-text refusal and the card named the wrong reason).
/// Only a hash of the secret is kept for this, never the secret itself.
/// Observing other non-empty text drops the remembered hash, so a later
/// marked copy of the same text from elsewhere is not claimed as the
/// vault's; the timed clear keeps its own captured hash either way.
pub(crate) fn secret_text_on_clipboard(seq: u32, text: &str) -> bool {
    if SECRET_WRITING.load(Ordering::Relaxed) != 0 {
        return true;
    }
    if seq != 0 && SECRET_SEQ.load(Ordering::Relaxed) == seq {
        return true;
    }
    let hash = SECRET_HASH.load(Ordering::Relaxed);
    if hash != 0 && hash == restore_hash(text) {
        return true;
    }
    if hash != 0 && !text.trim_end().is_empty() {
        if SECRET_HASH.compare_exchange(hash, 0, Ordering::Relaxed, Ordering::Relaxed).is_ok() {
            SECRET_SEQ.store(0, Ordering::Relaxed);
        }
    }
    false
}

/// Empties the clipboard if it still holds the secret copied at `seq` with
/// text hash `hash`: the sequence unchanged, or a manager's rewrite moved
/// it while the marked text stayed (judged in one session, so a copy
/// landing between the judgement and the emptying is not destroyed). A
/// different text is the user's newer copy and is left alone, marked or
/// not. Retries while a manager holds the clipboard.
fn clear_secret_if_unchanged(seq: u32, hash: u64) {
    for _ in 0..10 {
        if unsafe { OpenClipboard(None) }.is_ok() {
            let cleared = unsafe {
                let still_secret = GetClipboardSequenceNumber() == seq
                    || (hash != 0
                        && crate::clipboard::PrivateFormats::register().is_private_open() == Some(true)
                        && clipboard_text_hash_open() == Some(hash));
                if still_secret {
                    let _ = EmptyClipboard();
                }
                still_secret
            };
            let _ = unsafe { CloseClipboard() };
            // Drop the remembered secret either way, cleared or already
            // replaced by the user's newer copy: a stale hash would later
            // misreport an identical text copied from elsewhere as this
            // secret. The compare-exchange keeps a newer secret's own
            // recognition intact.
            let _ = SECRET_HASH.compare_exchange(hash, 0, Ordering::Relaxed, Ordering::Relaxed);
            let _ = SECRET_SEQ.compare_exchange(seq, 0, Ordering::Relaxed, Ordering::Relaxed);
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Hash of the clipboard text in a session the caller opened, as
/// restore_hash judges it; `None` when there is no readable text, or more
/// of it than a secret could be.
unsafe fn clipboard_text_hash_open() -> Option<u64> {
    unsafe {
        let handle = GetClipboardData(13 /* CF_UNICODETEXT */).ok()?;
        let global = HGLOBAL(handle.0);
        let bytes = GlobalSize(global);
        if bytes == 0 || bytes > 64 * 1024 {
            return None;
        }
        let ptr = GlobalLock(global) as *const u16;
        if ptr.is_null() {
            return None;
        }
        // The block can be larger than the string (heap rounding, a manager's
        // fixed capacity): decode only up to the terminator, or padding
        // bytes past it would change the hash and the timed clear would
        // silently miss a rewritten secret.
        let units = std::slice::from_raw_parts(ptr, bytes / 2);
        let end = units.iter().position(|&unit| unit == 0).unwrap_or(units.len());
        let text = String::from_utf16_lossy(&units[..end]);
        let _ = GlobalUnlock(global);
        Some(restore_hash(text.trim_end_matches('\0')))
    }
}

/// Empties the clipboard if nothing new was copied since `seq`. A clipboard manager can hold it open for a moment: retries.
fn clear_if_unchanged(seq: u32) {
    for _ in 0..10 {
        if unsafe { GetClipboardSequenceNumber() } != seq {
            return;
        }
        if unsafe { OpenClipboard(None) }.is_ok() {
            unsafe {
                // Judged again under the session: a copy that landed between
                // the check above and the open is the user's, not the secret,
                // and emptying over it would destroy it.
                if GetClipboardSequenceNumber() == seq {
                    let _ = EmptyClipboard();
                }
                let _ = CloseClipboard();
            }
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// On quit the 30 s timer dies with the process: clear a copied secret now,
/// recognised by hash as well where a manager rewrote it meanwhile.
pub fn clear_on_exit() {
    let seq = SECRET_SEQ.swap(0, Ordering::Relaxed);
    let hash = SECRET_HASH.swap(0, Ordering::Relaxed);
    if seq != 0 || hash != 0 {
        clear_secret_if_unchanged(seq, hash);
    }
}

fn bytes_of(wide: &[u16]) -> &[u8] {
    unsafe { std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2) }
}

pub(crate) unsafe fn set_data(format: u32, data: &[u8]) -> windows::core::Result<()> {
    let global = GlobalAlloc(GMEM_MOVEABLE, data.len().max(1))?;
    let ptr = GlobalLock(global) as *mut u8;
    if !ptr.is_null() {
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len());
        let _ = GlobalUnlock(global);
    }
    // On success the clipboard owns the memory.
    if let Err(e) = SetClipboardData(format, Some(HANDLE(global.0))) {
        let _ = GlobalFree(Some(global));
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(secret: &str, algorithm: &str, digits: u32) -> Item {
        Item {
            id: "t".into(),
            kind: Kind::Totp,
            name: "t".into(),
            username: String::new(),
            secret: secret.into(),
            otp: Otp { algorithm: algorithm.into(), digits, period: 30 },
            created: 0,
        }
    }

    /// RFC 6238 appendix B test vectors.
    #[test]
    fn rfc6238() {
        let sha1 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // "12345678901234567890"
        assert_eq!(totp(&item(sha1, "SHA1", 8), 59).unwrap(), "94287082");
        assert_eq!(totp(&item(sha1, "SHA1", 8), 1111111109).unwrap(), "07081804");
        assert_eq!(totp(&item(sha1, "SHA1", 8), 20000000000).unwrap(), "65353130");
        let sha256 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
        assert_eq!(totp(&item(sha256, "SHA256", 8), 59).unwrap(), "46119246");
        let sha512 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";
        assert_eq!(totp(&item(sha512, "SHA512", 8), 59).unwrap(), "90693936");
    }

    #[test]
    fn hello_seal() {
        let key = [7u8; 32];
        let sealed = seal(&key, br#"{"a":"secret"}"#).unwrap();
        assert_eq!(open_sealed(&key, &sealed).unwrap()["a"], "secret");
        assert!(open_sealed(&[8u8; 32], &sealed).is_err());
        assert!(open_sealed(&key, "").unwrap().is_empty());
    }

    #[test]
    fn a_lock_keeps_the_backup_that_waits_for_its_passphrase() {
        let state = VaultState::default();
        *state.unlocked_until.lock().unwrap() = Some(Instant::now() + UNLOCK_IDLE);
        *state.hello_key.lock().unwrap() = Some([7; 32]);
        *state.pending_import.lock().unwrap() = Some("backup".into());
        lock(&state);
        assert!(state.unlocked_until.lock().unwrap().is_none() && state.hello_key.lock().unwrap().is_none());
        assert_eq!(state.pending_import.lock().unwrap().as_deref(), Some("backup"));
    }

    #[test]
    fn the_vault_closes_when_windows_locks_and_again_on_the_way_back() {
        let state = VaultState::default();
        let open = || *state.unlocked_until.lock().unwrap() = Some(Instant::now() + UNLOCK_IDLE);
        open();
        follow_session(&state, true);
        assert!(!is_unlocked(&state));
        // A Windows Hello prompt answered just as the lock came opens it behind that.
        open();
        follow_session(&state, false);
        assert!(!is_unlocked(&state));
        // The screen going off or a remote client is no lock.
        open();
        follow_session(&state, false);
        assert!(is_unlocked(&state));
    }

    #[test]
    fn a_saved_backup_leaves_the_other_files_of_its_folder_alone() {
        let dir = std::env::temp_dir().join(format!("crest-vault-backup-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("taken.crestvault").join("full")).unwrap();
        std::fs::write(dir.join("name.tmp"), "mine").unwrap();
        write_backup(&dir.join("name.crestvault"), b"backup").unwrap();
        // A folder has that name: the save fails and its temp file goes.
        assert!(write_backup(&dir.join("taken.crestvault"), b"backup").is_err());
        let mut names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        let kept = std::fs::read_to_string(dir.join("name.tmp"));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(names, ["name.crestvault", "name.tmp", "taken.crestvault"]);
        assert_eq!(kept.unwrap(), "mine");
    }

    #[test]
    fn otpauth() {
        let (secret, otp, issuer, account) =
            parse_otpauth("otpauth://totp/ACME%20Co:john.doe%40email.com?secret=HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ&issuer=ACME%20Co&digits=6&period=30").unwrap();
        assert_eq!(secret, "HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ");
        assert_eq!(otp, Otp::default());
        assert_eq!(issuer, "ACME Co");
        assert_eq!(account, "john.doe@email.com");
        let (_, _, issuer, plus) = parse_otpauth("otpauth://totp/Example:mario+lavoro@gmail.com?secret=HXDMVJECJJWSRB3H&issuer=A+B").unwrap();
        assert_eq!((issuer.as_str(), plus.as_str()), ("A B", "mario+lavoro@gmail.com"));
        assert!(parse_otpauth("otpauth://hotp/x?secret=HXDMVJECJJWSRB3H").is_none());
        assert!(parse_input("jbsw y3dp ehpk 3pxp").is_ok());
        assert!(parse_input("not a key!").is_err());
    }
}
