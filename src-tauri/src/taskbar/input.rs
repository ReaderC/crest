//! The bar's input language (Windows only): the keyboard layout the app in front types with, as Windows' indicator by the tray
//! writes it, with the input method's name from Windows' text services (TSF). Read only while the bar has the button, with the display
//! poll (`poll`), as Windows tells other programs nothing of most switches made inside an app (Alt+Shift, Win+Space, #294), and on
//! the shell hook's `HSHELL_LANGUAGE` (tasks.rs). The button's menu lists the layouts and input methods Windows has on
//! (`taskbar_inputs`), and a row asks the app itself to switch (`taskbar_input_set`): Windows' own switcher would act on the bar,
//! which the click brought to the front.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use windows::core::{Interface, GUID, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::Globalization::{GetLocaleInfoEx, LCIDToLocaleName, LOCALE_SISO3166CTRYNAME, LOCALE_SISO639LANGNAME2};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
use windows::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd;
use windows::Win32::UI::Input::KeyboardAndMouse::{ActivateKeyboardLayout, GetKeyboardLayout, GetKeyboardLayoutList, ACTIVATE_KEYBOARD_LAYOUT_FLAGS, HKL};
use windows::Win32::UI::TextServices::{
    CLSID_TF_InputProcessorProfiles, ITfInputProcessorProfileMgr, ITfInputProcessorProfiles, GUID_TFCAT_TIP_KEYBOARD, TF_INPUTPROCESSORPROFILE as Profile,
    TF_IPPMF_DONTCARECURRENTINPUTLANGUAGE, TF_IPPMF_FORSESSION, TF_IPP_FLAG_ENABLED, TF_IPP_FLAG_SUBSTITUTEDBYINPUTPROCESSOR,
    TF_PROFILETYPE_INPUTPROCESSOR,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, PostMessageW, GUITHREADINFO, WM_INPUTLANGCHANGEREQUEST,
};

use super::{bar, ownpins, screens, tasks};
use crate::browser_search::reg_string;
use crate::clipboard::wait_for;
use crate::launcher::on_sta;
use crate::privacy;

/// "ITA" over "IT", and the input method's name where it is more than a keyboard layout: Microsoft Pinyin, WeChat Input, Rime
/// and Sogou all share one zh-CN layout (#99).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct InputLang {
    lang: String,
    region: String,
    method: Option<String>,
}

/// A row of the button's menu: a keyboard layout or an input method.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct InputChoice {
    /// What it is in Windows' list (`id`), where `taskbar_input_set` looks it up again.
    id: String,
    /// Its language's locale name ("en-GB"), which the page writes out in Crest's language.
    locale: String,
    /// The input method's name, or the layout's where its language has more rows than that one; in Windows' language.
    name: Option<String>,
    active: bool,
}

/// An input method: its text service and profile.
type Method = (GUID, GUID);

/// The primary bar has the button (`taskbar_input`): nothing is read otherwise.
static ON: AtomicBool = AtomicBool::new(false);
static FRONT: Mutex<Front> = Mutex::new(Front { window: 0, layout: 0, shown: 0 });
/// What the label the bar has was made of: sent by `changed`, or read by the page itself (`taskbar_input`).
static TOLD: Mutex<Told> = Mutex::new(Told { langid: 0, method: None, methods: false });

fn front() -> MutexGuard<'static, Front> {
    FRONT.lock().unwrap_or_else(|e| e.into_inner())
}

fn told() -> MutexGuard<'static, Told> {
    TOLD.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the reads of the window in front left (`look`); handles as numbers, 0 for none.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Front {
    /// The window read last, a bar's too, and the layout it types with.
    window: isize,
    layout: isize,
    /// The layout the button shows.
    shown: isize,
}

impl Front {
    /// `window` is in front and types with `layout`. A bar in front leaves the app's layout shown, unless its own changes there: a
    /// switch made while typing in the bar.
    fn next(self, window: isize, layout: isize, bar: bool) -> Front {
        let switched = window == self.window && layout != self.layout;
        let shown = if layout != 0 && (!bar || switched || self.shown == 0) { layout } else { self.shown };
        Front { window, layout, shown }
    }
}

/// What the bar's label is made of: its names take longer to read, so they are read when this changes.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Told {
    /// Its language, 0 for no label (`shown`).
    langid: u32,
    method: Option<Method>,
    /// The language has input methods, which share its layout: `poll` cannot tell them apart, so TSF is asked each time.
    methods: bool,
}

/// The parts as the indicator writes them: upper case, without spaces around.
fn label(iso639_3: &str, iso3166: &str) -> InputLang {
    InputLang { lang: iso639_3.trim().to_uppercase(), region: iso3166.trim().to_uppercase(), method: None }
}

/// One field of locale `name` (NUL ended); empty when Windows has none.
fn info(name: &[u16], kind: u32) -> String {
    let mut buf = [0u16; 16];
    let n = unsafe { GetLocaleInfoEx(PCWSTR(name.as_ptr()), kind, Some(&mut buf)) };
    String::from_utf16_lossy(&buf[..(n.max(1) as usize - 1).min(buf.len())])
}

/// The locale name of a language ("en-GB"), NUL ended; None when Windows has none.
fn locale(langid: u32) -> Option<Vec<u16>> {
    let mut name = [0u16; 85];
    // The language id is the locale id with the default sort.
    let n = if langid == 0 { 0 } else { unsafe { LCIDToLocaleName(langid, Some(&mut name), 0) } };
    (n > 1).then(|| name[..n as usize].to_vec())
}

/// A layout's language: its handle's low word.
fn langid(layout: isize) -> u32 {
    layout as u32 & 0xffff
}

/// Whether Windows shows its indicator: with more than one keyboard layout, or with a Chinese, Japanese or Korean one, whose
/// input methods all share one layout (Microsoft Pinyin, WeChat and the rest are one zh-CN layout, #99).
fn shown(layouts: i32, langid: u32) -> bool {
    // The primary language: LANG_CHINESE, LANG_JAPANESE, LANG_KOREAN.
    layouts >= 2 || (layouts == 1 && matches!(langid & 0x3ff, 0x04 | 0x11 | 0x12))
}

/// The thread that takes `window`'s input, by the window of its input methods: a classic console names the program it runs, which has
/// no window. None once `window` is gone, as Windows answers a question about thread 0 for another one.
fn thread_of(window: HWND) -> Option<u32> {
    let of = |w: HWND| Some(unsafe { GetWindowThreadProcessId(w, None) }).filter(|&t| t != 0);
    of(unsafe { ImmGetDefaultIMEWnd(window) }).or_else(|| of(window))
}

/// The window with the keyboard in `window`'s thread: a Store app's own, inside a frame of another process. None while the thread
/// has none.
fn focused(window: HWND) -> Option<HWND> {
    let mut info = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    unsafe { GetGUIThreadInfo(thread_of(window)?, &mut info) }.ok()?;
    (!info.hwndFocus.is_invalid()).then_some(info.hwndFocus)
}

/// The layout `window` types with, 0 for none.
fn layout_of(window: HWND) -> isize {
    thread_of(window).map_or(0, |t| unsafe { GetKeyboardLayout(t) }.0 as isize)
}

/// Reads `raw`, the window in front, into `FRONT`; none, as while the front changes hands, leaves it.
fn look(raw: HWND) -> Front {
    let bar = screens::is_bar(raw.0 as isize);
    // Held over the reads, so those of two threads stay in order; none of them waits on the app.
    let mut front = front();
    if !raw.is_invalid() {
        *front = front.next(raw.0 as isize, layout_of(focused(raw).unwrap_or(raw)), bar);
    }
    *front
}

/// The label's language, 0 where Windows shows no indicator (`shown`).
fn language(front: Front) -> u32 {
    let langid = langid(front.shown);
    if shown(unsafe { GetKeyboardLayoutList(None) }, langid) { langid } else { 0 }
}

/// Whether TSF's active profile names the input method of the window in front: an input processor, not a keyboard layout, of the
/// same language.
fn names_front(kind: u32, profile_lang: u16, front_lang: u32) -> bool {
    kind == TF_PROFILETYPE_INPUTPROCESSOR && u32::from(profile_lang) == front_lang
}

/// TSF's list. The thread needs COM, which the bar's thread and the main thread have.
fn tsf() -> Option<ITfInputProcessorProfileMgr> {
    unsafe { CoCreateInstance(&CLSID_TF_InputProcessorProfiles, None, CLSCTX_INPROC_SERVER) }.ok()
}

/// The input method in use with `layout`, the app's; None for a plain keyboard layout. TSF answers for the thread that asks, by its
/// own layout, which does not follow the app in front, so this thread takes the app's first. It does follow the user's choice between
/// a language's methods, unless each app window keeps its own: Windows tells no other program which.
fn method(tsf: &ITfInputProcessorProfileMgr, layout: isize) -> Option<Method> {
    let mut p = Profile::default();
    unsafe {
        if GetKeyboardLayout(0).0 as isize != layout {
            let _ = ActivateKeyboardLayout(HKL(layout as _), ACTIVATE_KEYBOARD_LAYOUT_FLAGS(0));
        }
        tsf.GetActiveProfile(&GUID_TFCAT_TIP_KEYBOARD, &mut p)
    }
    .ok()?;
    names_front(p.dwProfileType, p.langid, langid(layout)).then_some((p.clsid, p.guidProfile))
}

/// An input method's name as Windows' switcher lists it ("Microsoft Pinyin", "微信输入法").
fn method_name(tsf: &ITfInputProcessorProfileMgr, langid: u32, (clsid, profile): Method) -> Option<String> {
    let name = unsafe { tsf.cast::<ITfInputProcessorProfiles>().ok()?.GetLanguageProfileDescription(&clsid, langid as u16, &profile) }.ok()?;
    Some(name.to_string().trim().to_owned()).filter(|n| !n.is_empty())
}

fn is_method(p: &Profile) -> bool {
    p.dwProfileType == TF_PROFILETYPE_INPUTPROCESSOR
}

/// Whether Windows' switcher has it: turned on, a keyboard (not handwriting or speech), and no layout an input method stands in for.
fn listed(p: &Profile) -> bool {
    p.catid == GUID_TFCAT_TIP_KEYBOARD && p.dwFlags & (TF_IPP_FLAG_ENABLED | TF_IPP_FLAG_SUBSTITUTEDBYINPUTPROCESSOR) == TF_IPP_FLAG_ENABLED
}

/// The layouts and input methods Windows has on (`listed`) in language `langid`, 0 for all.
fn profiles(tsf: &ITfInputProcessorProfileMgr, langid: u32) -> Vec<Profile> {
    let mut list = Vec::new();
    let Ok(all) = (unsafe { tsf.EnumProfiles(langid as u16) }) else { return list };
    let (mut p, mut got) = ([Profile::default()], 0);
    while unsafe { all.Next(&mut p, &mut got) }.is_ok() && got == 1 {
        list.extend(p.iter().filter(|p| listed(p)));
    }
    list
}

/// What the label is made of now.
fn read() -> Told {
    let front = look(unsafe { GetForegroundWindow() });
    let langid = language(front);
    // Only a language with input methods has one to name.
    let tsf = if langid == 0 { None } else { tsf() }.filter(|t| profiles(t, langid).iter().any(is_method));
    Told { langid, method: tsf.as_ref().and_then(|t| method(t, front.shown)), methods: tsf.is_some() }
}

/// The label as Windows' indicator writes it: "ITA" over "IT"; None where Windows shows none, or when the layout has no locale.
fn written(told: Told) -> Option<InputLang> {
    let name = locale(told.langid)?;
    let lang = label(&info(&name, LOCALE_SISO639LANGNAME2), &info(&name, LOCALE_SISO3166CTRYNAME));
    (!lang.lang.is_empty()).then(|| InputLang { method: told.method.and_then(|m| method_name(&tsf()?, told.langid, m)), ..lang })
}

/// The page has the button (`on`), or no longer does. Gives the input language as it starts; it follows `taskbar://input` after.
#[tauri::command]
pub fn taskbar_input(on: bool) -> Option<InputLang> {
    ON.store(on, Ordering::SeqCst);
    if !on {
        return None;
    }
    let now = read();
    *told() = now;
    written(now)
}

/// The bar has gone (mod.rs `stop`), its page with it: nothing is read until one has the button again.
pub(super) fn clear() {
    ON.store(false, Ordering::SeqCst);
}

/// The display poll, every 400 ms with the window in front (front.rs `poll`): a layout other than the bar's goes to the bar's
/// thread, which has the COM that TSF wants.
pub(super) fn poll(raw: HWND) {
    if !ON.load(Ordering::SeqCst) {
        return;
    }
    let langid = language(look(raw));
    let told = *told();
    if langid != told.langid || told.methods {
        super::input_changed();
    }
}

/// The layout may have changed (tasks.rs, mod.rs): the primary bar hears the input language when it is another. Only the primary
/// bar draws it, as Windows draws it by the main taskbar's tray.
pub(super) fn changed(app: &AppHandle) {
    if !ON.load(Ordering::SeqCst) {
        return;
    }
    let now = read();
    if std::mem::replace(&mut *told(), now) != now {
        let _ = app.emit_to(bar::LABEL, "taskbar://input", written(now));
    }
}

/// What tells a profile from the others: its language with the layout's handle, or with the text service and its profile.
fn id(p: &Profile) -> String {
    if is_method(p) {
        format!("{:04x}:{{{:?}}}{{{:?}}}", p.langid, p.clsid, p.guidProfile)
    } else {
        format!("{:04x}:{:08x}", p.langid, p.hkl.0 as u32)
    }
}

/// The layouts loaded, in Windows' order.
fn layouts() -> Vec<isize> {
    let mut list = vec![HKL::default(); unsafe { GetKeyboardLayoutList(None) }.max(0) as usize];
    let n = unsafe { GetKeyboardLayoutList(Some(&mut list)) }.max(0) as usize;
    list.iter().take(n).map(|l| l.0 as isize).collect()
}

/// Rows in the order of the languages of `layouts`; TSF's own order is the registry's.
fn by_language(list: &mut [Profile], layouts: &[isize]) {
    list.sort_by_key(|p| layouts.iter().position(|&l| langid(l) == u32::from(p.langid)).unwrap_or(usize::MAX));
}

/// Which of `list` is in use: the input method TSF names, the layout itself, else the only one of its language.
fn used(list: &[Profile], layout: isize, method: Option<Method>) -> Option<usize> {
    if method.is_some() {
        return list.iter().position(|p| method == Some((p.clsid, p.guidProfile)));
    }
    let mut same = (0..list.len()).filter(|&i| u32::from(list[i].langid) == langid(layout));
    list.iter().position(|p| !is_method(p) && p.hkl.0 as u32 == layout as u32).or_else(|| same.next().filter(|_| same.next().is_none()))
}

const LAYOUTS: &str = r"SYSTEM\CurrentControlSet\Control\Keyboard Layouts";

/// A layout's name in Windows' language ("United States-International"). Its handle's high word names its key, or, for a variant,
/// holds the key's Layout Id under a 0xF.
fn layout_name(layout: isize) -> Option<String> {
    let high = layout as u32 >> 16;
    let value = |key: &str, name: &str| reg_string(HKEY_LOCAL_MACHINE, &format!(r"{LAYOUTS}\{key}"), Some(name));
    let key = match high >> 12 {
        0xf => {
            let all = privacy::open(HKEY_LOCAL_MACHINE, LAYOUTS)?;
            let keys = privacy::subkeys(all);
            privacy::close(all);
            let id = format!("{:04x}", high & 0xfff);
            keys.into_iter().find(|key| value(key, "Layout Id").is_some_and(|i| i.eq_ignore_ascii_case(&id)))?
        }
        // An input method from before TSF: its handle is its key.
        0xe => format!("{:08x}", layout as u32),
        _ => format!("{high:08x}"),
    };
    value(&key, "Layout Display Name").and_then(|name| ownpins::indirect(&name)).or_else(|| value(&key, "Layout Text"))
}

/// The button's menu: every layout and input method Windows has on, the one the app in front types with marked.
#[tauri::command]
pub fn taskbar_inputs() -> Vec<InputChoice> {
    let Some(tsf) = tsf() else { return Vec::new() };
    let list = choices(&tsf);
    let shown = front().shown;
    // The method the label has: asked on this thread, TSF could name another.
    let method = told().method;
    let used = used(&list, shown, method);
    let row = |(i, p): (usize, &Profile)| {
        let langid = u32::from(p.langid);
        let alone = list.iter().filter(|other| other.langid == p.langid).count() == 1;
        let name = if is_method(p) {
            method_name(&tsf, langid, (p.clsid, p.guidProfile))
        } else if alone {
            None
        } else {
            layout_name(p.hkl.0 as isize)
        };
        let locale = locale(langid)?;
        Some(InputChoice { id: id(p), locale: String::from_utf16_lossy(&locale[..locale.len() - 1]), name, active: used == Some(i) })
    };
    list.iter().enumerate().filter_map(row).collect()
}

fn choices(tsf: &ITfInputProcessorProfileMgr) -> Vec<Profile> {
    let mut list = profiles(tsf, 0);
    by_language(&mut list, &layouts());
    list
}

/// How the app gets `list[to]`: asked for its layout, and by TSF as well (true) for one of a language's several rows that is an input
/// method, as they share a layout. None when neither can: a plain layout with the handle the app types with already, its input method
/// (`method`) on top, as TSF switches no layout in another program.
fn way(list: &[Profile], to: usize, shown: isize, method: bool) -> Option<bool> {
    let to = &list[to];
    if is_method(to) {
        return Some(list.iter().filter(|p| p.langid == to.langid).count() > 1);
    }
    (!method || to.hkl.0 as u32 != shown as u32).then_some(false)
}

/// `window`'s app types with row `id` from now on, asked as Windows' own switcher asks it, on the window it types in. `id` only
/// picks from Windows' list, read again. "gone" when it is not in it any more, "failed" when there is no `way` or Windows refuses: an
/// app run as administrator takes no message from Crest. On a thread with COM.
fn switch(id: &str, window: isize) -> Result<(), String> {
    let tsf = tsf().ok_or("failed")?;
    let list = choices(&tsf);
    let at = list.iter().position(|p| self::id(p) == id).ok_or("gone")?;
    let to = &list[at];
    let shown = front().shown;
    let method = told().method;
    let by_tsf = way(&list, at, shown, method.is_some()).ok_or("failed")?;
    // The loaded layout's own handle; an input method's language has one.
    let loaded = |&l: &isize| if is_method(to) { langid(l) == u32::from(to.langid) } else { l as u32 == to.hkl.0 as u32 };
    let layout = layouts().into_iter().find(loaded).ok_or("failed")?;
    let window = HWND(window as _);
    // Windows gives an app the language in use as it gets the keyboard, which would undo a switch made before.
    wait_for(Duration::from_millis(500), || unsafe { GetForegroundWindow() } == window && focused(window).is_some());
    if by_tsf {
        // For the session, or only this thread would switch: Windows has nothing in between.
        let flags = TF_IPPMF_FORSESSION | TF_IPPMF_DONTCARECURRENTINPUTLANGUAGE;
        unsafe { tsf.ActivateProfile(TF_PROFILETYPE_INPUTPROCESSOR, to.langid, &to.clsid, &to.guidProfile, HKL::default(), flags) }.map_err(|_| "failed")?;
    }
    let target = Some(focused(window).unwrap_or(window)).filter(|w| !w.is_invalid()).ok_or("failed")?;
    unsafe { PostMessageW(Some(target), WM_INPUTLANGCHANGEREQUEST, WPARAM(0), LPARAM(layout)) }.map_err(|_| "failed".into())
}

/// A row of the menu: the app has the keyboard back, then types with it (`switch`). Off the main thread, as it waits on the app.
#[tauri::command]
pub async fn taskbar_input_set(id: String, app: AppHandle) -> Result<(), String> {
    let (sent, back) = tokio::sync::oneshot::channel();
    // No app to go back to: the window in front, whose language the next app takes.
    let release = move || {
        let _ = sent.send(tasks::release().unwrap_or_else(|| unsafe { GetForegroundWindow() }.0 as isize));
    };
    app.run_on_main_thread(release).map_err(|_| "failed")?;
    let window = back.await.map_err(|_| "failed")?;
    tauri::async_runtime::spawn_blocking(move || on_sta(move || switch(&id, window))).await.ok().flatten().ok_or("failed")?
}

#[cfg(test)]
mod tests {
    use windows::Win32::UI::TextServices::TF_PROFILETYPE_KEYBOARDLAYOUT;

    use super::*;

    const EN: isize = 0x0409_0409;
    /// US-International: a variant, whose handle holds 0xF and its Layout Id over the language.
    const EN_INTL: isize = 0xf001_0409_u32 as i32 as isize;
    const UK: isize = 0x0809_0809;
    const IT: isize = 0x0410_0410;
    const ZH: isize = 0x0804_0804;

    fn layout(hkl: isize) -> Profile {
        Profile { dwProfileType: TF_PROFILETYPE_KEYBOARDLAYOUT, langid: langid(hkl) as u16, hkl: HKL(hkl as _), catid: GUID_TFCAT_TIP_KEYBOARD, dwFlags: TF_IPP_FLAG_ENABLED, ..Default::default() }
    }

    /// An input method of `langid`, its service `n` and its profile `n + 1`.
    fn tip(langid: u16, n: u128) -> Profile {
        let (service, profile) = (GUID::from_u128(n), GUID::from_u128(n + 1));
        Profile { dwProfileType: TF_PROFILETYPE_INPUTPROCESSOR, langid, clsid: service, guidProfile: profile, catid: GUID_TFCAT_TIP_KEYBOARD, dwFlags: TF_IPP_FLAG_ENABLED, ..Default::default() }
    }

    #[test]
    fn the_low_word_is_the_language() {
        assert_eq!((langid(UK), langid(EN_INTL), langid(0)), (0x0809, 0x0409, 0));
    }

    #[test]
    fn a_switch_inside_the_app_shows_and_a_click_on_the_bar_changes_nothing() {
        // The same window, another layout (#294).
        let app = Front::default().next(10, UK, false).next(10, IT, false);
        assert_eq!(app.shown, IT);
        // The click on the button brings the bar to the front: its layout says nothing of the app's.
        let bar = app.next(20, UK, true);
        assert_eq!((bar.shown, bar.next(20, UK, true).shown), (IT, IT));
        assert_eq!(bar.next(30, EN, false).shown, EN);
    }

    #[test]
    fn a_switch_made_while_typing_in_the_bar_shows() {
        assert_eq!(Front::default().next(10, UK, false).next(20, UK, true).next(20, IT, true).shown, IT);
    }

    #[test]
    fn a_window_without_a_layout_leaves_the_button_as_it_was() {
        // A classic console answers 0, and before any app was read a bar's layout is better than none.
        assert_eq!(Front::default().next(10, IT, false).next(12, 0, false).shown, IT);
        assert_eq!(Front::default().next(20, IT, true).shown, IT);
    }

    #[test]
    fn a_window_that_is_gone_has_no_layout_and_no_focus() {
        // Windows answers for another thread when the window's is unknown: another language would flash on the button.
        let gone = HWND(0x7fff_fff0 as _);
        assert_ne!(unsafe { GetKeyboardLayout(0) }.0 as isize, 0);
        assert_eq!((layout_of(gone), focused(gone)), (0, None));
    }

    #[test]
    fn the_menu_lists_the_keyboards_windows_has_on() {
        assert!(listed(&layout(UK)) && listed(&tip(0x0804, 1)));
        // One turned off, a layout an input method stands in for, and a text service that is no keyboard (handwriting, speech).
        assert!(!listed(&Profile { dwFlags: 0, ..tip(0x0804, 1) }));
        assert!(!listed(&Profile { dwFlags: TF_IPP_FLAG_ENABLED | TF_IPP_FLAG_SUBSTITUTEDBYINPUTPROCESSOR, ..layout(ZH) }));
        assert!(!listed(&Profile { catid: GUID::zeroed(), ..tip(0, 1) }));
    }

    #[test]
    fn an_id_tells_every_layout_and_method_apart() {
        assert_eq!(id(&layout(UK)), "0809:08090809");
        assert_eq!(id(&layout(EN_INTL)), "0409:f0010409");
        assert_eq!(id(&tip(0x0804, 1)), "0804:{00000000-0000-0000-0000-000000000001}{00000000-0000-0000-0000-000000000002}");
    }

    #[test]
    fn rows_come_in_the_order_of_windows_languages() {
        let mut list = [tip(0x0804, 1), layout(EN), layout(IT), layout(UK)];
        by_language(&mut list, &[IT, ZH, EN]);
        assert_eq!(list.map(|p| p.langid), [0x0410, 0x0804, 0x0409, 0x0809]);
    }

    #[test]
    fn the_row_in_use_is_the_active_method_or_the_apps_layout() {
        let list = [layout(EN), layout(EN_INTL), layout(IT), tip(0x0804, 1), tip(0x0804, 3)];
        assert_eq!(used(&list, IT, None), Some(2));
        assert_eq!(used(&list, EN_INTL, None), Some(1));
        // Microsoft Pinyin and WeChat Input share one layout (#99): TSF says which.
        assert_eq!(used(&list, ZH, Some((GUID::from_u128(3), GUID::from_u128(4)))), Some(4));
        // It cannot when each app window keeps its own language: no row is marked rather than the wrong one, unless there is only one.
        assert_eq!(used(&list, ZH, None), None);
        assert_eq!(used(&list[..4], ZH, None), Some(3));
        assert_eq!(used(&list, 0, None), None);
    }

    #[test]
    fn the_app_is_asked_for_a_layout_and_tsf_says_which_of_several_methods() {
        let list = [layout(EN), layout(EN_INTL), tip(0x0411, 9), tip(0x0804, 1), tip(0x0804, 3)];
        // Every layout has a handle of its own to ask for, a variant too.
        assert_eq!(way(&list, 1, EN, false), Some(false));
        assert_eq!(way(&list, 0, ZH, true), Some(false));
        // A language's only input method comes with its layout; TSF would switch every other app as well.
        assert_eq!(way(&list, 2, EN, false), Some(false));
        // Microsoft Pinyin and WeChat Input share a layout (#99).
        assert_eq!((way(&list, 4, ZH, true), way(&list, 3, EN, false)), (Some(true), Some(true)));
        // Vietnamese Telex in use, the plain Vietnamese layout picked: the app has its handle already, and TSF switches no layout in another app.
        let vietnamese = [layout(0x042a_042a), tip(0x042a, 5)];
        assert_eq!(way(&vietnamese, 0, 0x042a_042a, true), None);
        assert_eq!((way(&vietnamese, 0, 0x042a_042a, false), way(&vietnamese, 0, EN, false)), (Some(false), Some(false)));
    }

    #[test]
    fn a_layout_goes_by_windows_name() {
        let (us, intl) = (layout_name(EN).unwrap(), layout_name(EN_INTL).unwrap());
        assert!(!us.is_empty() && !intl.is_empty() && us != intl, "{us}, {intl}");
        // Italian typed on the US layout: the layout is the high word.
        assert_eq!(layout_name(0x0409_0410), Some(us));
        assert_eq!((layout_name(0x0fff_0409), layout_name(0xffff_0409_u32 as i32 as isize)), (None, None));
    }

    fn com() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    }

    #[test]
    fn this_pcs_rows_have_an_id_each_and_at_most_one_in_use() {
        com();
        let rows = taskbar_inputs();
        println!("{rows:#?}");
        let ids: std::collections::HashSet<_> = rows.iter().map(|r| &r.id).collect();
        assert_eq!(ids.len(), rows.len());
        assert!(rows.iter().all(|r| !r.locale.is_empty()) && rows.iter().filter(|r| r.active).count() <= 1);
    }

    #[test]
    fn a_row_windows_does_not_list_is_refused() {
        com();
        assert_eq!(switch("0409:nope", 0), Err("gone".into()));
    }

    #[test]
    fn the_app_has_the_keyboard_before_it_is_asked_to_switch() {
        // Read as text: a change made before the app has the focus is lost, Windows giving it the language in use as it gets it.
        let src = include_str!("input.rs");
        let from = |s: &str| &src[src.find(s).unwrap_or_else(|| panic!("{s} missing"))..];
        let set = from("pub async fn taskbar_input_set");
        assert!(set.find("tasks::release()").unwrap() < set.find("switch(").unwrap());
        let body = from("fn switch(");
        let at = |s: &str| body.find(s).unwrap_or_else(|| panic!("{s} missing"));
        assert!(at("wait_for(") < at("ActivateProfile(") && at("ActivateProfile(") < at("PostMessageW("));
    }

    #[test]
    fn the_label_is_upper_case_and_trimmed() {
        assert_eq!(label("ita", "it"), InputLang { lang: "ITA".into(), region: "IT".into(), method: None });
        assert_eq!(label(" eng ", "gb"), InputLang { lang: "ENG".into(), region: "GB".into(), method: None });
    }

    #[test]
    fn shown_with_two_layouts_or_with_a_chinese_japanese_or_korean_one() {
        // Italian alone: Windows shows no indicator; with English as well, it does.
        assert!(!shown(1, 0x0410));
        assert!(shown(2, 0x0410));
        // Every Chinese input method shares one layout (#99): Windows still shows its indicator, as for Japanese and Korean.
        for langid in [0x0804, 0x0404, 0x0c04, 0x0411, 0x0412] {
            assert!(shown(1, langid), "{langid:#06x}");
        }
        assert!(!shown(0, 0x0409));
    }

    #[test]
    fn empty_parts_give_empty_strings() {
        assert_eq!(label("", ""), InputLang { lang: String::new(), region: String::new(), method: None });
    }

    #[test]
    fn a_locale_gives_its_iso_names() {
        let name: Vec<u16> = "it-IT\0".encode_utf16().collect();
        assert_eq!(label(&info(&name, LOCALE_SISO639LANGNAME2), &info(&name, LOCALE_SISO3166CTRYNAME)), label("ita", "it"));
    }

    #[test]
    fn only_an_input_processor_of_the_front_language_is_named() {
        assert!(names_front(TF_PROFILETYPE_INPUTPROCESSOR, 0x0804, 0x0804));
        // A plain layout has no input method of its own; a Chinese one while the front types English belongs to another thread.
        assert!(!names_front(TF_PROFILETYPE_KEYBOARDLAYOUT, 0x0809, 0x0809));
        assert!(!names_front(TF_PROFILETYPE_INPUTPROCESSOR, 0x0804, 0x0409));
    }

    #[test]
    fn tsf_answers_on_this_pc() {
        com();
        let layout = unsafe { GetKeyboardLayout(0) }.0 as isize;
        let langid = langid(layout);
        // Whatever this PC has: a keyboard layout gives None, an input method its name. It must not fail either way.
        let tsf = tsf().unwrap();
        let method = method(&tsf, layout);
        println!("langid {langid:#06x}: {:?}, {} on", method.map(|m| method_name(&tsf, langid, m)), profiles(&tsf, langid).len());
    }

    #[test]
    fn the_thread_that_asks_tsf_takes_the_apps_layout() {
        // Read as text, as a second layout would show in this session: TSF answers by the asking thread's own, which does not follow the app in front.
        let src = include_str!("input.rs");
        let body = &src[src.find("fn method(").unwrap()..];
        assert!(body.find("ActivateKeyboardLayout(").unwrap() < body.find("GetActiveProfile(").unwrap());
    }
}
