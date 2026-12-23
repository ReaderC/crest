//! Terminal tool: one shell session in a Windows pseudo console (ConPTY).
//! The shell runs as the user; its output only goes to the notch over a channel.

use std::collections::HashSet;
use std::ffi::{c_void, OsString};
use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use windows::core::{w, HSTRING, PCWSTR, PWSTR};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
};
use windows::Win32::Security::{TOKEN_DUPLICATE, TOKEN_IMPERSONATE, TOKEN_QUERY};
use windows::Win32::System::Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock, SetEnvironmentVariableW};
use windows::Win32::System::Pipes::{CreatePipe, PeekNamedPipe};
use windows::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetExitCodeProcess, InitializeProcThreadAttributeList, OpenProcessToken,
    ResumeThread, TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
    STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

/// A running shell. Dropping it closes the pseudo console, which ends conhost and
/// every console program still attached; the reader thread then sees EOF.
struct Pty {
    hpc: HPCON,
    input: File,
    process: OwnedHandle,
    /// None when Crest itself sits in a job that forbids nesting.
    job: Option<OwnedHandle>,
}

impl Pty {
    fn kill(&self) {
        let killed = self.job.as_ref().is_some_and(|job| unsafe { TerminateJobObject(handle(job), 1) }.is_ok());
        if !killed {
            let _ = unsafe { TerminateProcess(handle(&self.process), 1) };
        }
    }
}

impl Drop for Pty {
    fn drop(&mut self) {
        unsafe { ClosePseudoConsole(self.hpc) };
    }
}

#[derive(Default)]
pub struct TerminalState(Mutex<Option<Arc<Pty>>>);

fn handle(h: &OwnedHandle) -> HANDLE {
    HANDLE(h.as_raw_handle())
}

fn home() -> PathBuf {
    std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\"))
}

fn system32() -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32")
}

/// PowerShell 7 from PATH or its default install folder. symlink_metadata, because the
/// Store version is an app execution alias that metadata() cannot open.
fn find_pwsh() -> Option<PathBuf> {
    // Relative PATH entries would resolve against Crest's working folder.
    let on_path: Vec<PathBuf> =
        std::env::var_os("PATH").map(|p| std::env::split_paths(&p).filter(|d| d.is_absolute()).map(|d| d.join("pwsh.exe")).collect()).unwrap_or_default();
    let installed = ["ProgramFiles", "ProgramW6432"].into_iter().filter_map(std::env::var_os).map(|d| PathBuf::from(d).join("PowerShell\\7\\pwsh.exe"));
    on_path.into_iter().chain(installed).find(|p| std::fs::symlink_metadata(p).is_ok_and(|m| !m.is_dir()))
}

/// The only programs the terminal starts.
fn shell_exe(shell: &str) -> Option<PathBuf> {
    match shell {
        "pwsh" => find_pwsh(),
        "powershell" => Some(system32().join("WindowsPowerShell\\v1.0\\powershell.exe")),
        "cmd" => Some(system32().join("cmd.exe")),
        _ => None,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    pwsh: Option<String>,
    powershell: String,
    cmd: String,
    home: String,
    /// Windows build, for xterm's ConPTY quirks (reflow, wrapped lines). 0 = unknown.
    build_number: u32,
}

#[tauri::command(async)]
pub fn terminal_info() -> ShellInfo {
    let s = |p: PathBuf| p.to_string_lossy().into_owned();
    ShellInfo {
        pwsh: find_pwsh().map(s),
        powershell: s(shell_exe("powershell").unwrap_or_default()),
        cmd: s(shell_exe("cmd").unwrap_or_default()),
        home: s(home()),
        build_number: windows_build(),
    }
}

/// CurrentBuildNumber from the registry; GetVersionEx would report the manifest's version instead.
pub(crate) fn windows_build() -> u32 {
    let mut buf = [0u16; 32];
    let mut bytes = std::mem::size_of_val(&buf) as u32;
    let found = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"),
            w!("CurrentBuildNumber"),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if found.is_err() {
        return 0;
    }
    String::from_utf16_lossy(&buf[..bytes as usize / 2]).trim_end_matches('\0').parse().unwrap_or(0)
}

/// `%NAME%` replaced by its value, as cmd does; a name that is not set stays as typed.
fn expand_env(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('%') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        match after.find('%').and_then(|j| std::env::var(&after[..j]).ok().map(|v| (j, v))) {
            Some((j, value)) => {
                out.push_str(&value);
                rest = &after[j + 1..];
            }
            None => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn size(cols: u16, rows: u16) -> COORD {
    COORD { X: cols.clamp(2, 1000) as i16, Y: rows.clamp(2, 1000) as i16 }
}

/// Starts `shell` (replacing a running session). Output arrives on `on_output` as raw
/// bytes; the last message is JSON `{ "exit": code }`.
#[tauri::command]
pub async fn terminal_start(
    shell: String,
    command_line: String,
    cwd: String,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
    app: AppHandle,
    state: State<'_, TerminalState>,
) -> Result<(), String> {
    let exe = shell_exe(&shell).ok_or("Shell nicht gefunden")?;
    let cwd = expand_env(&cwd);
    let cwd = if Path::new(&cwd).is_dir() { PathBuf::from(cwd) } else { home() };
    let (pty, output) = spawn(&exe, &command_line, &cwd, size(cols, rows)).map_err(|e| e.message())?;
    let pty = Arc::new(pty);
    // Replacing on store (not before spawning) also covers two starts racing each other.
    if let Some(old) = state.0.lock().unwrap().replace(pty.clone()) {
        old.kill();
    }

    let channel = on_output.clone();
    let reader = std::thread::spawn(move || pump(output, &channel));
    std::thread::spawn(move || {
        let mut code = 0u32;
        unsafe {
            WaitForSingleObject(handle(&pty.process), INFINITE);
            let _ = GetExitCodeProcess(handle(&pty.process), &mut code);
        }
        // Forget the session unless a newer one already replaced it.
        {
            let state = app.state::<TerminalState>();
            let mut slot = state.0.lock().unwrap();
            if slot.as_ref().is_some_and(|p| Arc::ptr_eq(p, &pty)) {
                *slot = None;
            }
        }
        drop(pty);
        let _ = reader.join();
        let _ = on_output.send(InvokeResponseBody::Json(format!("{{\"exit\":{code}}}")));
    });
    Ok(())
}

/// Keeps reading even if the webview is gone, so conhost never blocks on a full pipe.
fn pump(mut output: File, channel: &Channel<InvokeResponseBody>) {
    const MAX: usize = 64 * 1024;
    let mut buf = vec![0u8; MAX];
    while let Ok(mut n) = output.read(&mut buf) {
        if n == 0 {
            break;
        }
        // What arrived meanwhile goes in the same message: fewer webview calls under heavy output.
        while n < MAX && available(&output) > 0 {
            match output.read(&mut buf[n..]) {
                Ok(0) | Err(_) => break,
                Ok(m) => n += m,
            }
        }
        let _ = channel.send(InvokeResponseBody::Raw(buf[..n].to_vec()));
    }
}

/// Bytes waiting in the pipe, without blocking.
fn available(pipe: &File) -> u32 {
    let mut bytes = 0u32;
    let _ = unsafe { PeekNamedPipe(HANDLE(pipe.as_raw_handle()), None, 0, None, Some(&mut bytes), None) };
    bytes
}

/// The user's environment as a new logon would build it, so PATH changes made after Crest
/// started reach the shell. Freed on drop.
struct Environment(*mut c_void);

impl Drop for Environment {
    fn drop(&mut self) {
        let _ = unsafe { DestroyEnvironmentBlock(self.0) };
    }
}

/// None (inherit Crest's environment) when any step fails.
unsafe fn fresh_environment() -> Option<Environment> {
    let mut token = HANDLE::default();
    OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_IMPERSONATE, &mut token).ok()?;
    let token = OwnedHandle::from_raw_handle(token.0);
    let mut block = std::ptr::null_mut();
    CreateEnvironmentBlock(&mut block, Some(handle(&token)), false).ok()?;
    Some(Environment(block))
}

/// Parses a Windows UTF-16 double-NUL-terminated environment block into `(key, value)` pairs.
fn parse_env_wide(wide: &[u16]) -> Vec<(OsString, OsString)> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < wide.len() {
        let len = wide[i..].iter().position(|&c| c == 0).unwrap_or(wide.len() - i);
        if len == 0 {
            break;
        }
        let entry = &wide[i..i + len];
        // Skip cmd's internal drive-working-directory entries like `=C:=C:\...`.
        if entry[0] != b'=' as u16 {
            if let Some(eq) = entry.iter().position(|&c| c == b'=' as u16) {
                if eq > 0 {
                    out.push((OsString::from_wide(&entry[..eq]), OsString::from_wide(&entry[eq + 1..])));
                }
            }
        }
        i += len + 1;
    }
    out
}

/// Reads the double-NUL-terminated UTF-16 block from `CreateEnvironmentBlock` into pairs.
/// Returns an empty list if the terminating double NUL is not found within `MAX_U16`, so callers skip rather than apply a truncated block.
unsafe fn read_env_block(ptr: *const u16) -> Vec<(OsString, OsString)> {
    if ptr.is_null() {
        return Vec::new();
    }
    // Find the terminating double NUL (bounded so a malformed block can never scan forever).
    const MAX_U16: usize = 512 * 1024;
    let mut len = 0usize;
    let mut found = false;
    while len + 1 < MAX_U16 {
        let a = *ptr.add(len);
        let b = *ptr.add(len + 1);
        len += 1;
        if a == 0 && b == 0 {
            len += 1;
            found = true;
            break;
        }
    }
    if !found {
        return Vec::new();
    }
    parse_env_wide(std::slice::from_raw_parts(ptr, len))
}

/// Computes variables to set and previously tracked variables to remove, plus the updated tracked key set (#222).
fn env_diff<'a>(
    tracked: &HashSet<String>,
    fresh: &'a [(OsString, OsString)],
    current: impl Fn(&OsString) -> Option<OsString>,
) -> (Vec<(&'a OsString, &'a OsString)>, Vec<String>, HashSet<String>) {
    let mut next_keys = HashSet::with_capacity(fresh.len());
    let mut to_set = Vec::new();
    for (k, v) in fresh {
        let name = k.to_string_lossy().to_ascii_lowercase();
        // WebView2 reads these as a Crest window opens: changed while Crest runs, they would give the next window options the
        // running ones lack, which WebView2 refuses. They take effect at Crest's next start.
        if name.starts_with("webview2_") {
            continue;
        }
        if current(k).as_ref() != Some(v) {
            to_set.push((k, v));
        }
        next_keys.insert(name);
    }
    let mut to_remove: Vec<String> = tracked.iter().filter(|old| !next_keys.contains(*old)).cloned().collect();
    to_remove.sort();
    (to_set, to_remove, next_keys)
}

/// Refreshes Crest's own process environment from the current user and system registry blocks (`CreateEnvironmentBlock`),
/// so apps launched via `ShellExecuteW` / `ShellExecuteExW` see variables added, changed or removed after Crest started (#222).
pub(crate) fn refresh_process_environment() {
    static TRACKED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let lock = TRACKED.get_or_init(|| Mutex::new(HashSet::new()));
    let mut tracked = lock.lock().unwrap_or_else(|e| e.into_inner());
    let Some(env) = (unsafe { fresh_environment() }) else { return };
    let pairs = unsafe { read_env_block(env.0 as *const u16) };
    if pairs.is_empty() {
        return;
    }
    let (to_set, to_remove, next_keys) = env_diff(&tracked, &pairs, |k| std::env::var_os(k));
    for (k, v) in to_set {
        let _ = unsafe { SetEnvironmentVariableW(&HSTRING::from(k.as_os_str()), &HSTRING::from(v.as_os_str())) };
    }
    for old in to_remove {
        let _ = unsafe { SetEnvironmentVariableW(&HSTRING::from(old.as_str()), PCWSTR::null()) };
    }
    *tracked = next_keys;
}

fn spawn(exe: &Path, command_line: &str, cwd: &Path, size: COORD) -> windows::core::Result<(Pty, File)> {
    unsafe {
        let (mut in_read, mut in_write, mut out_read, mut out_write) = (HANDLE::default(), HANDLE::default(), HANDLE::default(), HANDLE::default());
        CreatePipe(&mut in_read, &mut in_write, None, 0)?;
        let in_read = OwnedHandle::from_raw_handle(in_read.0);
        let input = File::from_raw_handle(in_write.0);
        CreatePipe(&mut out_read, &mut out_write, None, 0)?;
        let output = File::from_raw_handle(out_read.0);
        let out_write = OwnedHandle::from_raw_handle(out_write.0);

        let hpc = CreatePseudoConsole(size, handle(&in_read), handle(&out_write), 0)?;
        // conhost holds its own copies of these ends now.
        drop(in_read);
        drop(out_write);

        match launch(hpc, exe, command_line, cwd) {
            Ok((process, job)) => Ok((Pty { hpc, input, process, job }, output)),
            Err(e) => {
                // Close the read end first so conhost cannot block on unread output.
                drop(output);
                ClosePseudoConsole(hpc);
                Err(e)
            }
        }
    }
}

/// Job that kills the shell once its last handle closes: on kill, on quit, and when Crest
/// crashes. Only the shell: what it starts breaks away, so a GUI app opened from the
/// terminal stays open. Console programs end with the pseudo console instead.
unsafe fn kill_on_close_job() -> windows::core::Result<OwnedHandle> {
    let job = OwnedHandle::from_raw_handle(CreateJobObjectW(None, None)?.0);
    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
    SetInformationJobObject(
        handle(&job),
        JobObjectExtendedLimitInformation,
        &info as *const _ as *const c_void,
        std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
    )?;
    Ok(job)
}

unsafe fn launch(hpc: HPCON, exe: &Path, command_line: &str, cwd: &Path) -> windows::core::Result<(OwnedHandle, Option<OwnedHandle>)> {
    let job = kill_on_close_job()?;
    let mut bytes = 0usize;
    // The first call only reports the size and fails by design.
    let _ = InitializeProcThreadAttributeList(None, 1, None, &mut bytes);
    // usize elements keep the list pointer aligned.
    let mut buffer = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
    let attrs = LPPROC_THREAD_ATTRIBUTE_LIST(buffer.as_mut_ptr().cast());
    InitializeProcThreadAttributeList(Some(attrs), 1, None, &mut bytes)?;

    let result = (|| {
        UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize, Some(hpc.0 as *const c_void), std::mem::size_of::<HPCON>(), None, None)?;
        let mut si = STARTUPINFOEXW::default();
        si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        // Null std handles: otherwise the shell inherits Crest's own (a console in dev) instead of the pseudo console.
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.lpAttributeList = attrs;
        let mut cmd: Vec<u16> = command_line.encode_utf16().chain([0]).collect();
        let mut pi = PROCESS_INFORMATION::default();
        let env = fresh_environment();
        let mut flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED;
        if env.is_some() {
            flags |= CREATE_UNICODE_ENVIRONMENT;
        }
        CreateProcessW(
            &HSTRING::from(exe.as_os_str()),
            Some(PWSTR(cmd.as_mut_ptr())),
            None,
            None,
            false,
            flags,
            env.as_ref().map(|e| e.0 as *const c_void),
            &HSTRING::from(cwd.as_os_str()),
            &si.StartupInfo,
            &mut pi,
        )?;
        let process = OwnedHandle::from_raw_handle(pi.hProcess.0);
        let thread = OwnedHandle::from_raw_handle(pi.hThread.0);
        // Suspended until it is in the job, so it cannot exit or crash before the job holds it.
        let job = AssignProcessToJobObject(handle(&job), handle(&process)).is_ok().then_some(job);
        ResumeThread(handle(&thread));
        Ok((process, job))
    })();
    DeleteProcThreadAttributeList(attrs);
    result
}

/// Keystrokes and pastes. Off the main thread, so a shell that stops reading cannot freeze the
/// UI; order holds because the frontend keeps one write in flight.
#[tauri::command(async)]
pub fn terminal_write(data: String, state: State<'_, TerminalState>) -> Result<(), String> {
    let pty = state.0.lock().unwrap().clone().ok_or("No session")?;
    (&pty.input).write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminal_resize(cols: u16, rows: u16, state: State<'_, TerminalState>) {
    if let Some(pty) = state.0.lock().unwrap().as_ref() {
        let _ = unsafe { ResizePseudoConsole(pty.hpc, size(cols, rows)) };
    }
}

#[tauri::command]
pub fn terminal_kill(state: State<'_, TerminalState>) {
    if let Some(pty) = state.0.lock().unwrap().take() {
        pty.kill();
    }
}

/// Clipboard text for right-click paste (reading it in the webview would need a permission prompt).
#[tauri::command]
pub fn terminal_clipboard_text() -> Option<String> {
    arboard::Clipboard::new().and_then(|mut c| c.get_text()).ok()
}

#[cfg(test)]
mod tests {
    use super::{env_diff, expand_env, parse_env_wide};
    use std::collections::{HashMap, HashSet};
    use std::ffi::OsString;

    #[test]
    fn start_folder_expands_variables() {
        std::env::set_var("CREST_TEST_DIR", r"C:\Work");
        assert_eq!(expand_env(r"%CREST_TEST_DIR%\src"), r"C:\Work\src");
        assert_eq!(expand_env(r"%CREST_NOT_SET%\src"), r"%CREST_NOT_SET%\src");
        assert_eq!(expand_env("50%"), "50%");
        assert_eq!(expand_env(r"D:\a b"), r"D:\a b");
    }

    #[test]
    fn parses_windows_unicode_environment_blocks() {
        let mut wide: Vec<u16> = Vec::new();
        for s in ["=C:=C:\\Users", "CREST_TEST=hello", "COMPLEX=a=b=c", "EMPTY="] {
            wide.extend(s.encode_utf16());
            wide.push(0);
        }
        wide.push(0);
        // Trailing garbage after double-NUL must be ignored.
        wide.extend("IGNORED=1".encode_utf16());
        wide.push(0);
        let pairs = parse_env_wide(&wide);
        assert_eq!(
            pairs,
            vec![
                (OsString::from("CREST_TEST"), OsString::from("hello")),
                (OsString::from("COMPLEX"), OsString::from("a=b=c")),
                (OsString::from("EMPTY"), OsString::from("")),
            ]
        );
    }

    #[test]
    fn env_diff_plans_adds_updates_and_removals() {
        let tracked: HashSet<String> = ["keep", "update", "removed"].into_iter().map(String::from).collect();
        let current: HashMap<String, OsString> = [
            ("keep", "same"),
            ("update", "old"),
            ("removed", "gone"),
            ("process_only", "untouched"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_owned(), OsString::from(v)))
        .collect();
        let fresh = vec![
            (OsString::from("KEEP"), OsString::from("same")),
            (OsString::from("UPDATE"), OsString::from("new")),
            (OsString::from("ADDED"), OsString::from("val")),
        ];
        let (to_set, to_remove, next_keys) = env_diff(&tracked, &fresh, |k| current.get(&k.to_string_lossy().to_ascii_lowercase()).cloned());
        assert_eq!(
            to_set,
            vec![
                (&OsString::from("UPDATE"), &OsString::from("new")),
                (&OsString::from("ADDED"), &OsString::from("val")),
            ]
        );
        assert_eq!(to_remove, vec!["removed".to_owned()]);
        assert_eq!(next_keys, ["keep", "update", "added"].into_iter().map(String::from).collect());
    }

    #[test]
    fn env_diff_leaves_webview2_variables_alone() {
        let fresh = vec![
            (OsString::from("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"), OsString::from("--disable-gpu")),
            (OsString::from("WebView2_User_Data_Folder"), OsString::from(r"D:\wv")),
            (OsString::from("Path"), OsString::from(r"C:\bin")),
        ];
        let (to_set, to_remove, next_keys) = env_diff(&HashSet::new(), &fresh, |_| None);
        assert_eq!(to_set, vec![(&OsString::from("Path"), &OsString::from(r"C:\bin"))]);
        assert!(to_remove.is_empty());
        assert_eq!(next_keys, ["path"].into_iter().map(String::from).collect());
    }
}
