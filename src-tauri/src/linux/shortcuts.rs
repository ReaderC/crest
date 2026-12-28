//! Global shortcuts on a Wayland session, through the desktop's own shortcut portal (`org.freedesktop.portal.GlobalShortcuts`).
//!
//! The plugin that registers Crest's shortcuts on Windows and the Mac grabs keys from the X server. Crest runs through XWayland on a
//! Wayland session (linux/mod.rs `prefer_x11`), and there the grab only hears the keys while an X11 window has the focus, so a
//! shortcut pressed in another app never arrives. The portal is the supported way: Crest says which shortcuts it has, the desktop
//! shows its own dialog and keeps the keys the user gave them, and tells Crest when one is pressed.
//!
//! The portal needs to know which app is asking (shortcuts are kept per app), and a program that is not in a sandbox has no app id
//! of its own to it. `register` tells it, once per connection, with the identifier the app is built with. The portal accepts that
//! only for an app it can find, which means an installed desktop entry named `<identifier>.desktop` (a package provides one); from a
//! build run in place it says "App info not found", and then the shortcuts stay with the plugin.
//!
//! One session for the life of the process, on a thread of its own with its own connection (a session belongs to the connection that
//! made it). Only open, hide and mic go through it: the resize arrows and the launcher's Alt+N keys do not fit the portal's one key
//! to one id, and a tool's own shortcut needs the recorder, which the desktop's dialog replaces.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{mpsc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::{ObjectPath, OwnedValue, Value};

use super::portal::{ask_on, new_token};
use crate::shell::{self, Action};

const DESKTOP: &str = "org.freedesktop.portal.Desktop";
const PATH: &str = "/org/freedesktop/portal/desktop";
const INTERFACE: &str = "org.freedesktop.portal.GlobalShortcuts";

/// The ids the portal knows Crest's shortcuts by, and what each is called in the desktop's dialog.
const SHORTCUTS: [(&str, &str); 3] = [("open", "Open and close Crest"), ("hide", "Hide and show Crest"), ("mic", "Mute the microphone")];

fn action_of(id: &str) -> Option<Action> {
    match id {
        "open" => Some(Action::Open),
        "hide" => Some(Action::Hide),
        "mic" => Some(Action::Mic),
        _ => None,
    }
}

fn wayland_session() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some() || std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t == "wayland")
}

/// Where the portal's session stands. The generation names one attempt, so a late thread of an earlier one changes nothing.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Phase {
    Idle,
    /// Asked, no session yet: `start` is waiting for the answer.
    Starting(u64),
    /// The portal has a session and holds open, hide and mic: the plugin leaves those three keys alone.
    Active(u64),
}

struct State {
    phase: Phase,
    generation: u64,
    /// The three saved keys at the time the user turned the desktop's dialog down: not asked again until they change.
    refused: Option<String>,
    refused_loaded: bool,
}

static STATE: Mutex<State> = Mutex::new(State { phase: Phase::Idle, generation: 0, refused: None, refused_loaded: false });

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// What `start` does for the three saved keys, from where things stand.
#[derive(Debug, PartialEq)]
enum Decision {
    /// The portal has a session already.
    Keep,
    /// Nothing to ask: all three keys are cleared, or this dialog was turned down for these very keys.
    DontAsk,
    Ask,
}

fn decide(st: &State, keys: &[&str; 3]) -> Decision {
    if matches!(st.phase, Phase::Active(_)) {
        Decision::Keep
    } else if keys.iter().all(|k| k.is_empty()) || st.refused.as_deref() == Some(keys.join("|").as_str()) {
        Decision::DontAsk
    } else {
        Decision::Ask
    }
}

/// The portal gave a session for attempt `generation`: the three keys are its, unless `start` has given up waiting for it.
fn claim(st: &mut State, generation: u64) -> bool {
    let waiting = st.phase == Phase::Starting(generation);
    if waiting {
        st.phase = Phase::Active(generation);
    }
    waiting
}

/// Attempt `generation` is over. None when it was not the current one (a late thread of an earlier attempt, or a second end of this
/// one); else whether the session had been Active, which is when the page has to apply the shortcuts again.
fn finish(st: &mut State, generation: u64, refused: bool, snapshot: &str) -> Option<bool> {
    if !matches!(st.phase, Phase::Active(g) | Phase::Starting(g) if g == generation) {
        return None;
    }
    let was_active = matches!(st.phase, Phase::Active(_));
    st.phase = Phase::Idle;
    if refused {
        st.refused = Some(snapshot.to_string());
    }
    Some(was_active)
}

/// What the desktop's dialog was turned down for is remembered in a file, so Crest does not ask again at every start.
fn refusal_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("shortcuts-portal-refused"))
}

/// What the plugin must leave to the portal: true while the portal has a session. Decides on the first call and after every end of a
/// session (the page applies the shortcuts again when `ENDED` is emitted), never twice at once.
///
/// - A session in being is kept.
/// - Not on a Wayland session, nothing is asked.
/// - With open, hide and mic all cleared nothing is asked either: there is nothing to give.
/// - A dialog the user turned down is not shown again until the three keys are different.
///
/// Otherwise it asks, and waits a few seconds for the portal to say it knows the app and gave a session (the dialog itself comes
/// after, on the session's own thread). A portal that answers after that finds the attempt closed and does nothing.
pub fn start(app: &AppHandle, keys: [&str; 3]) -> bool {
    if !wayland_session() {
        return false;
    }
    let snapshot = keys.join("|");
    let generation = {
        let mut st = state();
        if !st.refused_loaded {
            st.refused_loaded = true;
            st.refused = refusal_file(app).and_then(|f| std::fs::read_to_string(f).ok());
        }
        match decide(&st, &keys) {
            Decision::Keep => return true,
            Decision::DontAsk => return false,
            Decision::Ask => {}
        }
        st.generation += 1;
        st.phase = Phase::Starting(st.generation);
        st.generation
    };
    let (ready, answer) = mpsc::channel();
    let (thread_app, preferred) = (app.clone(), preferred_trigger(keys[0]));
    thread::spawn(move || {
        if let Err(error) = run(&thread_app, generation, preferred, &snapshot, &ready) {
            eprintln!("shortcuts portal: {error}");
        }
        // Before the session exists the caller is still waiting; after it, this is the end of a session that was Active.
        let _ = ready.send(false);
        end(&thread_app, generation, false, &snapshot);
    });
    let given = answer.recv_timeout(Duration::from_secs(5)).unwrap_or(false);
    let mut st = state();
    if !given && st.phase == Phase::Starting(generation) {
        st.phase = Phase::Idle;
    }
    given && st.phase == Phase::Active(generation)
}

/// The page asks for the shortcuts again when a session ends (the plugin takes the three keys back).
pub const ENDED: &str = "shortcuts://portal-ended";

/// A session is over, by the user's refusal (`refused`), the desktop closing it or the connection going. The plugin gets the three keys
/// back, and the page is told to register them.
fn end(app: &AppHandle, generation: u64, refused: bool, snapshot: &str) {
    let Some(was_active) = finish(&mut state(), generation, refused, snapshot) else { return };
    if refused {
        if let Some(file) = refusal_file(app) {
            if let Some(dir) = file.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(file, snapshot);
        }
    }
    if was_active {
        let _ = app.emit(ENDED, ());
    }
}

/// A key as the portal writes it ("CTRL+ALT+space"), from the saved text ("Ctrl+Alt+Space"). None for one that has no such spelling:
/// the desktop then offers none, and the user picks in its dialog.
fn preferred_trigger(saved: &str) -> Option<String> {
    let parts: Vec<&str> = saved.split('+').collect();
    let (key, mods) = parts.split_last()?;
    let mut out = Vec::new();
    for m in mods {
        out.push(match m.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => "CTRL",
            "alt" | "option" => "ALT",
            "shift" => "SHIFT",
            "win" | "super" | "cmd" => "LOGO",
            _ => return None,
        });
    }
    let key = match *key {
        "Space" => "space".to_string(),
        k if k.len() == 4 && k.starts_with("Key") && k.as_bytes()[3].is_ascii_alphabetic() => k[3..].to_ascii_lowercase(),
        k if k.len() == 6 && k.starts_with("Digit") && k.as_bytes()[5].is_ascii_digit() => k[5..].to_string(),
        k if k.len() >= 2 && k.starts_with('F') && k[1..].chars().all(|c| c.is_ascii_digit()) => k.to_string(),
        _ => return None,
    };
    (!out.is_empty()).then(|| {
        out.push(&key);
        out.join("+")
    })
}

/// Tells the portal which app this connection is (`org.freedesktop.host.portal.Registry`), before anything else is asked on it. A
/// portal that is too old to have the registry, or an app the desktop already knows from its own launcher, says no: then the id
/// the desktop found is used, and a later "An app id is required" is the real answer.
fn register(conn: &Connection, app_id: &str) {
    if let Ok(registry) = Proxy::new(conn, DESKTOP, PATH, "org.freedesktop.host.portal.Registry") {
        let _ = registry.call_method("Register", &(app_id, HashMap::<&str, Value>::new()));
    }
}

/// The whole life of the session: creates it, asks for the shortcuts, then runs what the desktop reports pressed.
fn run(app: &AppHandle, generation: u64, preferred_open: Option<String>, snapshot: &str, ready: &mpsc::Sender<bool>) -> Result<(), String> {
    let conn = Connection::session().map_err(|e| e.to_string())?;
    register(&conn, &app.config().identifier);
    let portal = Proxy::new(&conn, DESKTOP, PATH, INTERFACE).map_err(|e| e.to_string())?;
    // Subscribed before the session exists: nothing pressed can be missed.
    let activated = portal.receive_signal("Activated").map_err(|e| e.to_string())?;

    let token = new_token();
    let options: HashMap<&str, Value> = HashMap::from([("handle_token", Value::from(token.clone())), ("session_handle_token", Value::from(format!("{token}_s")))]);
    let created = ask_on(&conn, INTERFACE, "CreateSession", &(options,), &token)?;
    if created.code != 0 {
        return Err(format!("the desktop refused a session ({})", created.code));
    }
    let session = session_of(&created.results)?;
    // The portal knows this app and gave a session: the three keys are its from here on, unless `start` has given up waiting.
    if !claim(&mut state(), generation) {
        return Err("the portal answered after the wait was over".into());
    }
    let _ = ready.send(true);

    // The desktop closing the session (its settings, a restart of the portal) ends it as a refusal does.
    let closed = Proxy::new(&conn, DESKTOP, session.clone(), "org.freedesktop.portal.Session").and_then(|p| p.receive_signal("Closed")).map_err(|e| e.to_string())?;
    {
        let (app, snapshot) = (app.clone(), snapshot.to_string());
        thread::spawn(move || {
            if closed.into_iter().next().is_some() {
                end(&app, generation, false, &snapshot);
            }
        });
    }

    let token = new_token();
    let shortcuts: Vec<(&str, HashMap<&str, Value>)> = SHORTCUTS
        .iter()
        .map(|(id, description)| {
            let mut options = HashMap::from([("description", Value::from(*description))]);
            if let Some(trigger) = preferred_open.as_deref().filter(|_| *id == "open") {
                options.insert("preferred_trigger", Value::from(trigger.to_string()));
            }
            (*id, options)
        })
        .collect();
    let options: HashMap<&str, Value> = HashMap::from([("handle_token", Value::from(token.clone()))]);
    // The desktop asks the user here, which can take as long as the user does.
    let bound = ask_on(&conn, INTERFACE, "BindShortcuts", &(ObjectPath::try_from(session.as_str()).map_err(|e| e.to_string())?, shortcuts, "", options), &token)?;
    if bound.code != 0 {
        // 1 is the user closing the dialog, 2 anything else the desktop did not like.
        end(app, generation, bound.code == 1, snapshot);
        return Err(format!("the shortcuts were not given: the answer was {} ({})", bound.code, if bound.code == 1 { "the dialog was cancelled" } else { "the desktop refused" }));
    }
    // Asked, answered and given: a dialog turned down earlier for other keys is forgotten.
    state().refused = None;
    if let Some(file) = refusal_file(app) {
        let _ = std::fs::remove_file(file);
    }

    for message in activated {
        let body = message.body();
        let Ok((handle, id, _time, _options)) = body.deserialize::<(ObjectPath, String, u64, HashMap<String, OwnedValue>)>() else { continue };
        if handle.as_str() != session {
            continue;
        }
        if let Some(action) = action_of(&id) {
            shell::run_pressed(app, action);
        }
    }
    Ok(())
}

/// The session's path from the answer to CreateSession: a string in the portal's documentation, an object path in older ones.
fn session_of(results: &HashMap<String, OwnedValue>) -> Result<String, String> {
    let value = results.get("session_handle").ok_or("no session in the answer")?;
    if let Ok(text) = <&str>::try_from(value) {
        return Ok(text.to_string());
    }
    let owned = value.try_clone().map_err(|e| e.to_string())?;
    let path = ObjectPath::try_from(owned).map_err(|e| e.to_string())?;
    Ok(path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_key_becomes_the_portals_spelling() {
        assert_eq!(preferred_trigger("Ctrl+Alt+Space").as_deref(), Some("CTRL+ALT+space"));
        assert_eq!(preferred_trigger("Ctrl+Alt+Shift+KeyF").as_deref(), Some("CTRL+ALT+SHIFT+f"));
        assert_eq!(preferred_trigger("Win+Digit7").as_deref(), Some("LOGO+7"));
        assert_eq!(preferred_trigger("Ctrl+F12").as_deref(), Some("CTRL+F12"));
    }

    #[test]
    fn a_key_with_no_such_spelling_offers_none() {
        assert_eq!(preferred_trigger(""), None);
        assert_eq!(preferred_trigger("Space"), None, "a bare key is not a shortcut");
        assert_eq!(preferred_trigger("Ctrl+Backquote"), None);
        assert_eq!(preferred_trigger("Hyper+KeyA"), None);
    }

    fn fresh() -> State {
        State { phase: Phase::Idle, generation: 0, refused: None, refused_loaded: true }
    }

    #[test]
    fn it_asks_only_when_there_is_something_to_give_and_the_user_has_not_just_said_no() {
        let mut st = fresh();
        assert_eq!(decide(&st, &["Ctrl+Alt+Space", "", ""]), Decision::Ask);
        assert_eq!(decide(&st, &["", "", ""]), Decision::DontAsk, "all three cleared");
        st.refused = Some("Ctrl+Alt+Space||".into());
        assert_eq!(decide(&st, &["Ctrl+Alt+Space", "", ""]), Decision::DontAsk, "turned down for these keys");
        assert_eq!(decide(&st, &["Ctrl+Alt+Space", "Ctrl+Alt+H", ""]), Decision::Ask, "other keys, a new question");
        st.phase = Phase::Active(1);
        assert_eq!(decide(&st, &["", "", ""]), Decision::Keep, "a session is kept, whatever the keys say meanwhile (recording pauses them)");
    }

    #[test]
    fn a_portal_that_answers_after_the_wait_is_over_takes_nothing() {
        let mut st = fresh();
        st.phase = Phase::Starting(3);
        // `start` gave up: the attempt is closed.
        assert_eq!(finish(&mut st, 3, false, ""), Some(false));
        assert!(!claim(&mut st, 3), "the late answer finds nothing to claim");
        assert_eq!(st.phase, Phase::Idle);
        // A new attempt is not claimed by the old one's thread.
        st.phase = Phase::Starting(4);
        assert!(!claim(&mut st, 3));
        assert!(claim(&mut st, 4));
        assert_eq!(st.phase, Phase::Active(4));
    }

    #[test]
    fn a_session_that_ends_gives_the_keys_back_once_and_a_refusal_is_remembered() {
        let mut st = fresh();
        st.phase = Phase::Active(5);
        // The dialog was cancelled: back to the plugin, and not asked again for these keys.
        assert_eq!(finish(&mut st, 5, true, "Ctrl+Alt+Space||"), Some(true));
        assert_eq!(st.phase, Phase::Idle);
        assert_eq!(decide(&st, &["Ctrl+Alt+Space", "", ""]), Decision::DontAsk);
        // The second end of the same attempt (the thread's, after the signal's) changes nothing.
        assert_eq!(finish(&mut st, 5, false, ""), None);
        // The desktop closing a session that was Active is not a refusal.
        st.phase = Phase::Active(6);
        assert_eq!(finish(&mut st, 6, false, "x"), Some(true));
        assert_eq!(st.refused.as_deref(), Some("Ctrl+Alt+Space||"));
    }

    #[test]
    fn the_portals_ids_are_the_three_actions() {
        assert!(matches!(action_of("open"), Some(Action::Open)));
        assert!(matches!(action_of("hide"), Some(Action::Hide)));
        assert!(matches!(action_of("mic"), Some(Action::Mic)));
        assert!(action_of("tool:notes").is_none() && action_of("").is_none());
        assert!(SHORTCUTS.iter().all(|(id, _)| action_of(id).is_some()), "every id that is asked for does something");
    }

    /// The real portal: needs a Wayland session whose desktop has the interface, and a person to answer its dialog. Run with
    /// `cargo test --lib linux::shortcuts -- --ignored --nocapture`, then press the key given to "Open and close Crest" from another app.
    #[test]
    #[ignore = "asks the desktop, which shows a dialog"]
    fn the_real_portal_gives_a_session_and_the_shortcuts() {
        let conn = Connection::session().unwrap();
        register(&conn, "io.github.andrealo20.crest");
        let token = new_token();
        let options: HashMap<&str, Value> = HashMap::from([("handle_token", Value::from(token.clone())), ("session_handle_token", Value::from(format!("{token}_s")))]);
        let created = ask_on(&conn, INTERFACE, "CreateSession", &(options,), &token).unwrap();
        println!("created: code {} session {:?}", created.code, session_of(&created.results));
        assert_eq!(created.code, 0);
    }
}
