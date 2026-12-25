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
use std::sync::{mpsc, OnceLock};
use std::thread;
use std::time::Duration;

use tauri::AppHandle;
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

/// Starts the session, once, with `preferred_open` (the saved text of the open shortcut) as the key it would like. Returns whether the
/// portal is in charge of open, hide and mic: a Wayland session whose desktop has the interface, knows this app and gave a session. It
/// answers in a moment (the user's dialog comes after, on the session's own thread). False leaves the shortcuts to the plugin, for
/// good: it is decided once per run.
pub fn start(app: &AppHandle, preferred_open: &str) -> bool {
    static BY_DESKTOP: OnceLock<bool> = OnceLock::new();
    *BY_DESKTOP.get_or_init(|| {
        if !wayland_session() {
            return false;
        }
        // Nothing saved (it starts empty where it was never recorded) offers the same key as on Windows.
        let preferred = preferred_trigger(if preferred_open.is_empty() { "Ctrl+Alt+Space" } else { preferred_open });
        let app = app.clone();
        let (ready, answer) = mpsc::channel();
        thread::spawn(move || {
            if let Err(error) = run(&app, preferred, &ready) {
                // Before the session exists the caller is still waiting; after it, this is the end of a session that had begun.
                let _ = ready.send(false);
                eprintln!("shortcuts portal: {error}");
            }
        });
        answer.recv_timeout(Duration::from_secs(5)).unwrap_or(false)
    })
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
fn run(app: &AppHandle, preferred_open: Option<String>, ready: &mpsc::Sender<bool>) -> Result<(), String> {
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
    // The portal knows this app and gave a session: the shortcuts are its from here on.
    let _ = ready.send(true);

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
        return Err(format!("the shortcuts were not given: the answer was {} ({})", bound.code, if bound.code == 1 { "the dialog was cancelled" } else { "the desktop refused" }));
    }
    eprintln!("shortcuts portal: bound {:?}", bound.results.keys().collect::<Vec<_>>());

    for message in activated {
        let body = message.body();
        let Ok((handle, id, _time, _options)) = body.deserialize::<(ObjectPath, String, u64, HashMap<String, OwnedValue>)>() else { continue };
        if handle.as_str() != session {
            continue;
        }
        if let Some(action) = action_of(&id) {
            shell::run(app, action);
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
