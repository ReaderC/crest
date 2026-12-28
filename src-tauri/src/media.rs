//! Now Playing via GlobalSystemMediaTransportControls (GSMTC).
//!
//! Covers everything Windows shows in its volume flyout: Spotify, browsers
//! (YouTube, SoundCloud …), Apple Music, VLC and so on. A thread polls the sessions
//! and emits `media://update` when something changes.
//! Polling, not only WinRT events: more robust when sessions switch. The events wake the poll at once, so it can go slower
//! while nothing plays.
//!
//! - The manager is requested once and shared with the commands (a new one is a cross-process round trip),
//!   and requested again when it stops answering (an Explorer restart).
//! - Which session is shown: see media_pick.rs (a pinned app, else a playing one,
//!   else the app shown before).
//! - Controls go to the shown app, not to whatever Windows considers current.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use windows::Foundation::TypedEventHandler;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
    GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
};
use windows::Media::MediaPlaybackAutoRepeatMode as RepeatMode;
use windows::Storage::Streams::{DataReader, InputStreamOptions};

use crate::media_pick::{choose, shown_session, Candidate};

/// One media session, for the choice of player.
#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    app_id: String,
    is_playing: bool,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    title: String,
    artist: String,
    /// Cover as a data URL, `None` if the app provides none. Shared, so a poll neither copies nor compares it (`Arc`'s
    /// equality looks at the pointer first).
    artwork: Option<Arc<str>>,
    is_playing: bool,
    /// Seconds, already extrapolated to the time of the query.
    position: f64,
    /// Seconds; 0 = unknown (e.g. live streams).
    duration: f64,
    /// Does the app allow seeking? (Spotify, YouTube: yes; some players: no)
    can_seek: bool,
    app_id: String,
    /// `None` = the app offers no shuffle (or repeat) control.
    shuffle: Option<bool>,
    /// "none", "track" or "list".
    repeat: Option<&'static str>,
    /// Every session, in Windows' order.
    sources: Vec<Source>,
    /// Only in the event: the cover is the one of the previous event, so it is left out (see `lean`).
    artwork_same: bool,
}

/// Last emitted state and when it was emitted; the pinned app ID; lyrics on screen (see `media_lyrics`).
#[derive(Default)]
pub struct MediaState(Mutex<Option<(NowPlaying, SystemTime)>>, Mutex<Option<String>>, AtomicBool);

impl MediaState {
    fn pinned(&self) -> Option<String> {
        self.1.lock().unwrap().clone()
    }

    /// App ID and title of the shown session (mixer, "open the app").
    pub fn shown(&self) -> Option<(String, String)> {
        self.0.lock().unwrap().as_ref().map(|(np, _)| (np.app_id.clone(), np.title.clone()))
    }
}

/// The current state, with the position extrapolated to now.
#[tauri::command]
pub fn media_get(state: State<'_, MediaState>) -> Option<NowPlaying> {
    let (mut np, at) = state.0.lock().unwrap().clone()?;
    if np.is_playing {
        np.position += at.elapsed().map(|d| d.as_secs_f64()).unwrap_or(0.0);
        if np.duration > 0.0 {
            np.position = np.position.min(np.duration);
        }
    }
    Some(np)
}

// Async so the blocking `join()` doesn't stall the main thread.
#[tauri::command]
pub async fn media_control(state: State<'_, MediaState>, action: String, position: Option<f64>, on: Option<bool>) -> Result<(), String> {
    let (shown_app, shown_title) = state.shown().unwrap_or_default();
    let run = || -> windows::core::Result<()> {
        // The shown session, also when its app has several (two tabs): a lyric click seeks the tab on screen.
        let (manager, all) = live_manager()?;
        let info = describe(&all);
        let session = match shown_session(&candidates(&info, None), &shown_app, &shown_title) {
            Some(i) => all[i].clone(),
            None => manager.GetCurrentSession()?,
        };
        match action.as_str() {
            "toggle" => session.TryTogglePlayPauseAsync()?.join()?,
            "next" => session.TrySkipNextAsync()?.join()?,
            "previous" => session.TrySkipPreviousAsync()?.join()?,
            "seek" => {
                // Position relative to the timeline start, in 100 ns ticks.
                let start = session.GetTimelineProperties()?.StartTime()?.Duration;
                let ticks = start + (position.unwrap_or(0.0).max(0.0) * 10_000_000.0) as i64;
                session.TryChangePlaybackPositionAsync(ticks)?.join()?
            }
            // The target comes from the interface, so a click while the state is still on its way doesn't undo itself.
            "shuffle" => session.TryChangeShuffleActiveAsync(on.unwrap_or(false))?.join()?,
            "repeat" => {
                // Off, all, one, like Spotify and Apple Music.
                let mode = session.GetPlaybackInfo()?.AutoRepeatMode().and_then(|v| v.Value()).unwrap_or(RepeatMode::None);
                let next = match mode {
                    RepeatMode::None => RepeatMode::List,
                    RepeatMode::List => RepeatMode::Track,
                    _ => RepeatMode::None,
                };
                session.TryChangeAutoRepeatModeAsync(next)?.join()?
            }
            _ => false,
        };
        Ok(())
    };
    let done = run().map_err(|e| e.message());
    // The app's answer shows at once, also while nothing plays and the poll is slow.
    wake(|_| ());
    done
}

/// Lyrics are on screen: send the position every few seconds while playing (only then).
#[tauri::command]
pub fn media_lyrics(on: bool, state: State<'_, MediaState>) {
    state.2.store(on, Ordering::Relaxed);
}

/// Pins the app to show (`None` = automatic). The frontend sends it at start and on change.
#[tauri::command]
pub fn media_pin(app_id: Option<String>, state: State<'_, MediaState>) {
    *state.1.lock().unwrap() = app_id.filter(|id| !id.is_empty());
    wake(|_| ());
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    app_id: String,
    title: String,
    artist: String,
    is_playing: bool,
}

/// Every session with its track, for the player menu (only read while it is open).
#[tauri::command]
pub async fn media_sources() -> Result<Vec<SourceInfo>, String> {
    let run = || -> windows::core::Result<Vec<SourceInfo>> {
        Ok(live_manager()?
            .1
            .iter()
            .map(|s| {
                let text = |h: windows::core::Result<windows::core::HSTRING>| h.map(|h| h.to_string()).unwrap_or_default();
                let (title, artist) = s
                    .TryGetMediaPropertiesAsync()
                    .and_then(|op| op.join())
                    .map(|p| (text(p.Title()), text(p.Artist())))
                    .unwrap_or_default();
                SourceInfo { app_id: app_id(s), title, artist, is_playing: is_playing(s) }
            })
            .collect())
    };
    tauri::async_runtime::spawn_blocking(move || run().map_err(|e| e.message())).await.map_err(|e| e.to_string())?
}

/// The poll's pace while something plays (seeks, lyrics), after a track change while a late cover may come, and for
/// `AFTER_WAKE` after an event, a command or a loss.
const POLL: Duration = Duration::from_millis(400);
/// The pace while nothing plays: a change raises an event that wakes the poll, this only catches an app that raises none.
const IDLE_POLL: Duration = Duration::from_secs(2);
/// How long after a wake the poll keeps `POLL`, so what follows (the app acting on a command) shows as fast as before.
const AFTER_WAKE: Duration = Duration::from_secs(3);
/// A change comes as a few events (title, cover, play state): the poll waits this long after the first, to read them at once.
const BURST: Duration = Duration::from_millis(100);
/// When, after a track change, the cover is read again (once each), so a late one replaces whatever Windows showed first.
const ARTWORK_RETRY_AT: [Duration; 4] = [Duration::from_secs(1), Duration::from_secs(3), Duration::from_secs(6), Duration::from_secs(10)];
/// Drift beyond which a position counts as a seek and is sent again.
const SEEK_THRESHOLD: f64 = 1.5;
/// How often the position is sent anyway while lyrics are on screen.
const LYRICS_RESYNC: Duration = Duration::from_secs(5);

pub fn spawn(app: AppHandle) {
    thread::spawn(move || {
        let mut last: Option<NowPlaying> = None;
        let mut last_sent_at = SystemTime::now();
        let mut artwork = Artwork { key: String::new(), since: Instant::now(), data: None, source: None, tries: 0, changed_at: None };
        let mut watched: Option<Watched> = None;

        loop {
            // Screen off or suspending (standby.rs): no calls into the media service until it is back.
            if crate::standby::asleep() {
                thread::sleep(POLL);
                continue;
            }
            let Ok(manager) = manager() else {
                thread::sleep(Duration::from_secs(2));
                continue;
            };
            let shown = last.as_ref().map(|np| (np.app_id.as_str(), np.title.as_str())).unwrap_or_default();
            let pinned = app.state::<MediaState>().pinned();
            // Taken before the look: an event during it is for the next one.
            let (sessions_changed, media_changed) = {
                let mut w = WAKE.lock().unwrap();
                (std::mem::take(&mut w.sessions), std::mem::take(&mut w.media))
            };
            let (session, all, sources) = pick(&manager, shown, pinned.as_deref());
            watch(&mut watched, &manager, &all, sessions_changed);
            let playing = sources.iter().any(|s| s.is_playing);
            let current = session.and_then(|session| read(&session, &mut artwork, media_changed).ok()).map(|np| NowPlaying { sources, ..np });
            // Nothing found: is the manager still alive (e.g. after an Explorer restart)?
            if current.is_none() && manager.GetSessions().is_err() {
                forget(&manager);
            }
            let busy = playing || artwork.since.elapsed() <= ARTWORK_RETRY_AT[ARTWORK_RETRY_AT.len() - 1];
            let lost = last.is_some() && current.is_none();

            // While lyrics show, the frontend's extrapolated position is refreshed now and then, so lines don't drift.
            let resync = app.state::<MediaState>().2.load(Ordering::Relaxed)
                && current.as_ref().is_some_and(|np| np.is_playing)
                && last_sent_at.elapsed().is_ok_and(|d| d > LYRICS_RESYNC);
            if resync || changed(&last, &current, last_sent_at) {
                last_sent_at = SystemTime::now();
                *app.state::<MediaState>().0.lock().unwrap() = current.clone().map(|np| (np, last_sent_at));
                let _ = app.emit("media://update", &lean(&last, &current));
                last = current;
            }
            wait(busy, lost);
        }
    });
}

/// The session manager, requested once and shared by the poll and the commands: requesting one is a cross-process round
/// trip (about 8 ms). Requested again after `forget`.
static MANAGER: Mutex<Option<SessionManager>> = Mutex::new(None);

fn manager() -> windows::core::Result<SessionManager> {
    let mut shared = MANAGER.lock().unwrap();
    if let Some(manager) = shared.as_ref() {
        return Ok(manager.clone());
    }
    let manager = SessionManager::RequestAsync()?.join()?;
    *shared = Some(manager.clone());
    Ok(manager)
}

/// Drops a manager that stopped answering (an Explorer restart); a newer one already in its place stays.
fn forget(dead: &SessionManager) {
    let mut shared = MANAGER.lock().unwrap();
    if shared.as_ref() == Some(dead) {
        *shared = None;
    }
}

/// The shared manager and its sessions, for a command: one that stopped answering is replaced first.
fn live_manager() -> windows::core::Result<(SessionManager, Vec<Session>)> {
    let cached = manager()?;
    if let Ok(list) = cached.GetSessions() {
        return Ok((cached, list.into_iter().collect()));
    }
    forget(&cached);
    let fresh = manager()?;
    let all = sessions(&fresh);
    Ok((fresh, all))
}

/// What wakes the poll, set by `wake`.
struct Wake {
    /// A wake the poll has not seen yet.
    pending: bool,
    /// The last wake: `AFTER_WAKE` counts from it.
    at: Option<Instant>,
    /// A session came or went, so the poll subscribes to the sessions' events again.
    sessions: bool,
    /// An app's title or cover changed, so the poll reads the cover again (`read_again`).
    media: bool,
}

static WAKE: Mutex<Wake> = Mutex::new(Wake { pending: false, at: None, sessions: false, media: false });
static WOKEN: Condvar = Condvar::new();

/// Wakes the poll now: a GSMTC event (on a thread of Windows') or a command. `note` says what changed.
fn wake(note: fn(&mut Wake)) {
    let mut w = WAKE.lock().unwrap();
    w.pending = true;
    w.at = Some(Instant::now());
    note(&mut w);
    WOKEN.notify_one();
}

/// Waits `POLL` when `busy` or within `AFTER_WAKE` of a wake, else `IDLE_POLL`; the next wake ends it after `BURST`. `lost`: what
/// was shown just went, which counts as a wake, as a failed read or a dead manager would else leave the notch empty for `IDLE_POLL`.
fn wait(busy: bool, lost: bool) {
    let mut w = WAKE.lock().unwrap();
    if lost {
        w.at = Some(Instant::now());
    }
    let interval = if busy || w.at.is_some_and(|at| at.elapsed() < AFTER_WAKE) { POLL } else { IDLE_POLL };
    let (w, slept) = WOKEN.wait_timeout_while(w, interval, |w| !w.pending).unwrap();
    drop(w);
    if !slept.timed_out() {
        // Also bounds the reads of an app that raised events nonstop to about ten a second.
        thread::sleep(BURST);
    }
    WAKE.lock().unwrap().pending = false;
}

/// The events that wake the poll, on the manager and on each of its sessions.
struct Watched {
    manager: SessionManager,
    /// Each session with its PlaybackInfoChanged and MediaPropertiesChanged registrations.
    sessions: Vec<(Session, Option<i64>, Option<i64>)>,
}

/// Subscribes to a new manager's events, and to its sessions' again when they came or went (their number changed, or
/// SessionsChanged said so).
fn watch(watched: &mut Option<Watched>, manager: &SessionManager, all: &[Session], sessions_changed: bool) {
    match watched {
        Some(w) if w.manager == *manager => {
            if !sessions_changed && w.sessions.len() == all.len() {
                return;
            }
            for (session, playback, props) in w.sessions.drain(..) {
                if let Some(token) = playback {
                    let _ = session.RemovePlaybackInfoChanged(token);
                }
                if let Some(token) = props {
                    let _ = session.RemoveMediaPropertiesChanged(token);
                }
            }
        }
        // A new manager: the old one, gone with its sessions, takes its registrations along.
        _ => {
            let _ = manager.SessionsChanged(&TypedEventHandler::new(|_, _| {
                wake(|w| w.sessions = true);
                Ok(())
            }));
            let _ = manager.CurrentSessionChanged(&TypedEventHandler::new(|_, _| {
                wake(|_| ());
                Ok(())
            }));
        }
    }
    let sessions = all
        .iter()
        .map(|s| {
            let playback = s.PlaybackInfoChanged(&TypedEventHandler::new(|_, _| {
                wake(|_| ());
                Ok(())
            }));
            let props = s.MediaPropertiesChanged(&TypedEventHandler::new(|_, _| {
                wake(|w| w.media = true);
                Ok(())
            }));
            (s.clone(), playback.ok(), props.ok())
        })
        .collect();
    *watched = Some(Watched { manager: manager.clone(), sessions });
}

fn sessions(manager: &SessionManager) -> Vec<Session> {
    manager.GetSessions().map(|list| list.into_iter().collect()).unwrap_or_default()
}

fn app_id(session: &Session) -> String {
    session.SourceAppUserModelId().map(|id| id.to_string()).unwrap_or_default()
}

fn is_playing(session: &Session) -> bool {
    session.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).is_ok_and(|s| s == PlaybackStatus::Playing)
}

/// App ID, title and play state of each session. The title is only read for an app with several sessions (two
/// browser tabs), where the app alone can't tell them apart; reading it is a round trip per session.
fn describe(all: &[Session]) -> Vec<(String, String, bool)> {
    let ids: Vec<String> = all.iter().map(app_id).collect();
    all.iter()
        .zip(&ids)
        .map(|(s, id)| {
            let shared = ids.iter().filter(|other| *other == id).count() > 1;
            let title = if shared {
                s.TryGetMediaPropertiesAsync().and_then(|op| op.join()).and_then(|p| p.Title()).map(|h| h.to_string()).unwrap_or_default()
            } else {
                String::new()
            };
            (id.clone(), title, is_playing(s))
        })
        .collect()
}

fn candidates<'a>(info: &'a [(String, String, bool)], current: Option<&str>) -> Vec<Candidate<'a>> {
    info.iter().map(|(id, title, playing)| Candidate { app_id: id, title, playing: *playing, current: current == Some(id.as_str()) }).collect()
}

/// The session to show (`shown` = app and title shown so far, see media_pick.rs), every session and every app's state.
fn pick(manager: &SessionManager, shown: (&str, &str), pinned: Option<&str>) -> (Option<Session>, Vec<Session>, Vec<Source>) {
    let current = manager.GetCurrentSession().ok().map(|s| app_id(&s));
    let all = sessions(manager);
    let info = describe(&all);
    let chosen = choose(&candidates(&info, current.as_deref()), shown, pinned).map(|i| all[i].clone());
    // One row per app in the menu; two sessions of one browser are one choice.
    let mut unique: Vec<Source> = Vec::new();
    for s in info.into_iter().map(|(app_id, _, is_playing)| Source { app_id, is_playing }) {
        match unique.iter_mut().find(|u| u.app_id == s.app_id) {
            Some(u) => u.is_playing |= s.is_playing,
            None => unique.push(s),
        }
    }
    (chosen, all, unique)
}

/// Cover of the shown track: reloaded on a track change and when `read_again` says so after it.
struct Artwork {
    key: String,
    since: Instant,
    data: Option<Arc<str>>,
    /// The bytes `data` was made from, hashed: a reload that reads the same cover keeps it as it is, without shrinking it again.
    source: Option<u64>,
    tries: usize,
    /// When the app moved on to this track (FILETIME), while the timeline Windows holds may still be the last one's.
    changed_at: Option<i64>,
}

impl Artwork {
    fn reload(&mut self, props: &MediaProperties) {
        let bytes = props.Thumbnail().ok().and_then(|t| load_thumbnail(&t).ok());
        let source = bytes.as_deref().map(|b| {
            let mut hasher = DefaultHasher::new();
            b.hash(&mut hasher);
            hasher.finish()
        });
        if source != self.source {
            self.source = source;
            self.data = bytes.map(|b| cover_url(b).into());
        }
    }
}

/// Whether the shown track's cover is read again, `elapsed` after the change: at the ARTWORK_RETRY_AT times (`tries` counts them),
/// and until the last of them also when an app said its media changed. A browser sends the title first, the cover once it has it.
fn read_again(tries: &mut usize, elapsed: Duration, media_changed: bool) -> bool {
    let Some(at) = ARTWORK_RETRY_AT.get(*tries) else { return false };
    let due = elapsed >= *at;
    *tries += usize::from(due);
    due || media_changed
}

/// The state as the page gets it: a cover equal to the last sent one stays out of the event, it can be megabytes.
fn lean(last: &Option<NowPlaying>, current: &Option<NowPlaying>) -> Option<NowPlaying> {
    current.clone().map(|np| match last {
        Some(l) if l.artwork == np.artwork => NowPlaying { artwork: None, artwork_same: true, ..np },
        _ => np,
    })
}

fn read(session: &Session, artwork: &mut Artwork, media_changed: bool) -> windows::core::Result<NowPlaying> {
    let props = session.TryGetMediaPropertiesAsync()?.join()?;
    let title = props.Title()?.to_string();
    let artist = props.Artist()?.to_string();
    let app_id = session.SourceAppUserModelId()?.to_string();

    let key = format!("{app_id}\u{1}{title}\u{1}{artist}");
    if artwork.key != key {
        // Only a new track in the same player: on Crest's first look or a switch of player the timeline is that track's.
        artwork.changed_at = artwork.key.starts_with(&format!("{app_id}\u{1}")).then(now_filetime);
        artwork.key = key;
        artwork.since = Instant::now();
        artwork.tries = 0;
        artwork.reload(&props);
    } else if read_again(&mut artwork.tries, artwork.since.elapsed(), media_changed) {
        // Some apps deliver the cover shortly after the title, and until then
        // Windows may still hand out the previous track's cover (Spotifast).
        artwork.reload(&props);
    }

    let playback = session.GetPlaybackInfo()?;
    let is_playing = playback.PlaybackStatus()? == PlaybackStatus::Playing;
    let controls = playback.Controls().ok();
    let can_seek = controls.as_ref().and_then(|c| c.IsPlaybackPositionEnabled().ok()).unwrap_or(false);
    let offers = |f: fn(&windows::Media::Control::GlobalSystemMediaTransportControlsSessionPlaybackControls) -> windows::core::Result<bool>| {
        controls.as_ref().and_then(|c| f(c).ok()).unwrap_or(false)
    };
    // Apps that offer the control but report no state count as off.
    let shuffle = offers(|c| c.IsShuffleEnabled()).then(|| playback.IsShuffleActive().and_then(|v| v.Value()).unwrap_or(false));
    let repeat = offers(|c| c.IsRepeatEnabled()).then(|| match playback.AutoRepeatMode().and_then(|v| v.Value()) {
        Ok(RepeatMode::Track) => "track",
        Ok(RepeatMode::List) => "list",
        _ => "none",
    });
    let timeline = session.GetTimelineProperties()?;
    let mut duration = ticks_to_secs(timeline.EndTime()?.Duration - timeline.StartTime()?.Duration);
    let mut position = ticks_to_secs(timeline.Position()?.Duration);
    let updated = timeline.LastUpdatedTime()?.UniversalTime;

    // GSMTC reports the position only sporadically, so extrapolate to now.
    if is_playing {
        let elapsed = ticks_to_secs(now_filetime() - updated);
        if updated > 0 && (0.0..86_400.0).contains(&elapsed) {
            position += elapsed;
        }
    }
    if let Some(at) = artwork.changed_at {
        if updated >= at {
            artwork.changed_at = None;
        } else if past_end(position, duration) {
            // Some players move on without a new timeline: the last track's ran out, so the new one showed at its
            // end, lyrics too (issue #26). Counted from the change instead, length unknown until the app reports.
            // shortcut: keeps counting through a pause in that gap, fine while the app reports again within seconds.
            (position, duration) = (ticks_to_secs(now_filetime() - at), 0.0);
        }
    }
    if duration > 0.0 {
        position = position.clamp(0.0, duration);
    }

    Ok(NowPlaying { title, artist, artwork: artwork.data.clone(), is_playing, position, duration, can_seek, app_id, shuffle, repeat, sources: Vec::new(), artwork_same: false })
}

/// The largest cover read: a stream that goes on past it gives none.
const ARTWORK_MAX: usize = 10 * 1024 * 1024;
/// What each read asks for when the stream has no size.
const ARTWORK_CHUNK: u32 = 64 * 1024;
/// How far into a payload an image's signature is looked for, past a header of the app's own.
const HEADER_MAX: usize = 4096;

fn load_thumbnail(reference: &windows::Storage::Streams::IRandomAccessStreamReference) -> windows::core::Result<Vec<u8>> {
    let stream = reference.OpenReadAsync()?.join()?;
    // Size 0 is a stream still arriving (Amazon Music's, #121): it is read until it ends.
    let size = usize::try_from(stream.Size()?).unwrap_or(usize::MAX);
    if size > ARTWORK_MAX {
        return Err(windows::core::Error::empty());
    }
    let reader = DataReader::CreateDataReader(&stream)?;
    reader.SetInputStreamOptions(InputStreamOptions::Partial)?;
    read_all((size > 0).then_some(size), ARTWORK_MAX, |want| {
        let got = reader.LoadAsync(want)?.join()?;
        let mut chunk = vec![0u8; got as usize];
        reader.ReadBytes(&mut chunk)?;
        Ok(chunk)
    })
}

/// A stream's bytes from `next`, asked for what `expected` still lacks or `ARTWORK_CHUNK` without a size, until a read brings
/// nothing or `expected` is there. More than `max`, or nothing at all, is an error.
fn read_all(expected: Option<usize>, max: usize, mut next: impl FnMut(u32) -> windows::core::Result<Vec<u8>>) -> windows::core::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while expected.is_none_or(|n| bytes.len() < n) {
        let want = expected.map_or(ARTWORK_CHUNK, |n| u32::try_from(n - bytes.len()).unwrap_or(u32::MAX));
        let chunk = next(want)?;
        if chunk.is_empty() {
            break;
        }
        if bytes.len() + chunk.len() > max {
            return Err(windows::core::Error::empty());
        }
        bytes.extend(chunk);
    }
    if bytes.is_empty() {
        return Err(windows::core::Error::empty());
    }
    Ok(bytes)
}

/// The cover as a data URL. Bytes no format knows are a bitmap without its file header, which gets one, or an image after a
/// header of the app's own, which starts at its signature; else they go as they are. A large one is shrunk (`shrink`).
fn cover_url(mut bytes: Vec<u8>) -> String {
    if image::guess_format(&bytes).is_err() {
        if let Some(bmp) = dib_to_bmp(&bytes) {
            bytes = bmp;
        } else if let Some(at) = embedded_image(&bytes) {
            bytes.drain(..at);
        }
    }
    if let Some(small) = shrink(&bytes) {
        bytes = small;
    }
    format!("data:{};base64,{}", image_mime(&bytes), base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// The short side a cover is shrunk to, the one that fills the square it is drawn in: the largest, 140 px in the Music tool, is 630
/// real pixels where Windows' scaling and Crest's own Scale make 450 % together.
const COVER_SIDE: u32 = 640;
/// A cover past this many bytes is encoded again even when it has few enough pixels: a bitmap stores 3 or 4 bytes a pixel.
const COVER_BYTES: usize = 150 * 1024;

/// A BMP, PNG, JPEG or WebP cover over `COVER_SIDE` or `COVER_BYTES`, its short side at most `COVER_SIDE`: a PNG when it has
/// transparency, else a JPEG. It crosses to every window and is decoded several times in each, so megabytes cost there. None for
/// anything else, for one the new file would show differently, when decoding fails, or when it would come out no smaller, unless it
/// has so many pixels (twice the side) that decoding fewer is worth it.
fn shrink(bytes: &[u8]) -> Option<Vec<u8>> {
    use image::codecs::{jpeg::JpegEncoder, png::{PngDecoder, PngEncoder}};
    use image::ImageFormat::{Bmp, Jpeg, Png, WebP};
    use image::{imageops::FilterType, metadata::Orientation, DynamicImage, ImageDecoder, ImageEncoder, ImageReader, Limits};

    let format = image::guess_format(bytes).ok().filter(|f| matches!(f, Bmp | Png | Jpeg | WebP))?;
    let mut decoder = ImageReader::with_format(Cursor::new(bytes), format).into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    let side = width.min(height);
    // No cover is over 8 times as long as it is wide, and scaling such a picture could take gigabytes.
    if side <= COVER_SIDE && bytes.len() <= COVER_BYTES || width.max(height) / 8 > side {
        return None;
    }
    // What the browser does with the original has to survive: it turns a JPEG or PNG by its EXIF, but not a WebP, and applies the
    // colour profile. One that moves would stop at its first frame.
    let (turn, profile) = match format {
        // The header's flags, 0x02 animated and 0x20 a profile: the decoder would allocate whatever size the profile claims.
        WebP if bytes[12..].starts_with(b"VP8X") && bytes[20] & 0x22 != 0 => return None,
        WebP => (Orientation::NoTransforms, Vec::new()),
        Png if PngDecoder::with_limits(Cursor::new(bytes), Limits::default()).ok()?.is_apng().ok()? => return None,
        _ => (decoder.orientation().ok()?, decoder.icc_profile().ok()?.unwrap_or_default()),
    };
    // A grey or CMYK profile does not fit the RGB pixels that come out.
    if profile.get(16..20).is_some_and(|space| space != b"RGB ") {
        return None;
    }
    // As `ImageReader::decode` does: a header may claim more pixels than there is memory, and a failed allocation ends the app.
    Limits::default().reserve(decoder.total_bytes()).ok()?;
    let mut img = DynamicImage::from_decoder(decoder).ok()?;
    if img.color().has_alpha() {
        img = img.into_rgba8().into();
    }
    let alpha = img.as_rgba8().is_some_and(|img| img.pixels().any(|p| p[3] < 255));
    if side > COVER_SIDE {
        let to = |n: u32| (u64::from(n) * u64::from(COVER_SIDE) / u64::from(side)) as u32;
        // Weighted by the alpha while scaling, as the browser does: the colour hidden under transparent pixels stays out of the edges.
        if alpha {
            img = weigh(img, |c, a| (c * a + 127) / 255);
        }
        // From twice the size down an area average, a third of the filter's time on a 3000 px cover; closer to the size the
        // filter, as the average would alias there.
        img = if side >= 2 * COVER_SIDE {
            img.thumbnail_exact(to(width), to(height))
        } else {
            img.resize_exact(to(width), to(height), FilterType::Triangle)
        };
        if alpha {
            img = weigh(img, |c, a| (c * 255 + a / 2).checked_div(a).unwrap_or(0));
        }
    }
    img.apply_orientation(turn);
    let mut out = Vec::new();
    if alpha {
        let mut png = PngEncoder::new(&mut out);
        png.set_icc_profile(profile).ok()?;
        img.write_with_encoder(png).ok()?;
    } else {
        let mut jpeg = JpegEncoder::new_with_quality(&mut out, 90);
        jpeg.set_icc_profile(profile).ok()?;
        img.write_with_encoder(jpeg).ok()?;
    }
    (out.len() < bytes.len() || side >= 2 * COVER_SIDE).then_some(out)
}

/// Each colour through `f`, with its pixel's alpha.
pub(crate) fn weigh(img: image::DynamicImage, f: fn(u32, u32) -> u32) -> image::DynamicImage {
    let mut rgba = img.into_rgba8();
    for p in rgba.pixels_mut() {
        let a = u32::from(p[3]);
        for c in &mut p.0[..3] {
            *c = f(u32::from(*c), a).min(255) as u8;
        }
    }
    rgba.into()
}

/// Where a PNG, JPEG, GIF or WebP starts within the first `HEADER_MAX` bytes, the earliest of them.
fn embedded_image(bytes: &[u8]) -> Option<usize> {
    let head = &bytes[..bytes.len().min(HEADER_MAX)];
    let at = |sig: &[u8]| head.windows(sig.len()).position(|w| w == sig);
    let webp = head.windows(12).position(|w| w.starts_with(b"RIFF") && &w[8..] == b"WEBP");
    [at(b"\x89PNG\r\n\x1a\n"), at(b"\xff\xd8\xff"), at(b"GIF87a"), at(b"GIF89a"), webp].into_iter().flatten().min()
}

/// A device-independent bitmap (a `BITMAPINFOHEADER` or later, then the masks, the palette and the pixels) as a BMP file: the
/// 14-byte file header, which says where the pixels start, before it. None for anything else.
fn dib_to_bmp(dib: &[u8]) -> Option<Vec<u8>> {
    let u32_at = |at: usize| Some(u32::from_le_bytes(dib.get(at..at + 4)?.try_into().ok()?));
    let u16_at = |at: usize| Some(u16::from_le_bytes(dib.get(at..at + 2)?.try_into().ok()?));
    let header = u32_at(0)?;
    let (width, height) = (u32_at(4)? as i32, u32_at(8)? as i32);
    let (planes, bpp, compression) = (u16_at(12)?, u16_at(14)?, u32_at(16)?);
    if ![40, 52, 56, 108, 124].contains(&header) || planes != 1 || ![1, 4, 8, 16, 24, 32].contains(&bpp) || width <= 0 || height == 0 {
        return None;
    }
    // Only the 40-byte header has its colour masks after it (BI_BITFIELDS, BI_ALPHABITFIELDS); the later ones hold them.
    let masks = match (header, compression) {
        (40, 3) => 12,
        (40, 6) => 16,
        _ => 0,
    };
    let colors = match u32_at(32)? {
        0 if bpp <= 8 => 1u64 << bpp,
        n => u64::from(n),
    };
    let pixels = 14 + u64::from(header) + masks + colors * 4;
    let size = 14 + dib.len() as u64;
    if pixels >= size {
        return None;
    }
    let mut bmp = Vec::with_capacity(size as usize);
    bmp.extend(b"BM");
    bmp.extend(u32::try_from(size).ok()?.to_le_bytes());
    bmp.extend([0u8; 4]);
    bmp.extend((pixels as u32).to_le_bytes());
    bmp.extend(dib);
    Some(bmp)
}

/// MIME type from the image bytes. The stream's ContentType can't be trusted: for a file
/// without an extension (Spotifast's cover cache) Windows reports "image/jpeg,image/jpe,image/jpg",
/// and the commas break the data URL (issue #1).
fn image_mime(bytes: &[u8]) -> &'static str {
    match image::guess_format(bytes) {
        Ok(image::ImageFormat::Jpeg) => "image/jpeg",
        Ok(image::ImageFormat::WebP) => "image/webp",
        Ok(image::ImageFormat::Gif) => "image/gif",
        Ok(image::ImageFormat::Bmp) => "image/bmp",
        _ => "image/png",
    }
}

/// Only emit when something visible changed or the user seeked.
fn changed(last: &Option<NowPlaying>, current: &Option<NowPlaying>, last_sent_at: SystemTime) -> bool {
    match (last, current) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            if a.title != b.title || a.artist != b.artist || a.is_playing != b.is_playing
                || a.artwork != b.artwork || a.duration != b.duration || a.app_id != b.app_id
                || a.can_seek != b.can_seek || a.shuffle != b.shuffle || a.repeat != b.repeat || a.sources != b.sources
            {
                return true;
            }
            let elapsed = last_sent_at.elapsed().map(|d| d.as_secs_f64()).unwrap_or(0.0);
            let expected = if a.is_playing { a.position + elapsed } else { a.position };
            (expected - b.position).abs() > SEEK_THRESHOLD
        }
        _ => true,
    }
}

/// A timeline that ran out: after a track change in the same player, it is the previous track's.
fn past_end(position: f64, duration: f64) -> bool {
    duration > 0.0 && position >= duration - 1.0
}

/// WinRT times are 100 ns ticks.
fn ticks_to_secs(ticks: i64) -> f64 {
    ticks as f64 / 10_000_000.0
}

/// Now as FILETIME (100 ns ticks since 1601), matching `DateTime::UniversalTime`.
fn now_filetime() -> i64 {
    const EPOCH_DIFF_SECS: i64 = 11_644_473_600;
    let since_unix = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    (since_unix.as_secs() as i64 + EPOCH_DIFF_SECS) * 10_000_000 + since_unix.subsec_nanos() as i64 / 100
}

#[cfg(test)]
mod tests {
    use super::*;

    fn playing(cover: Option<&str>) -> Option<NowPlaying> {
        Some(NowPlaying {
            title: "Song".into(),
            artist: "Artist".into(),
            artwork: cover.map(Arc::from),
            is_playing: true,
            position: 1.0,
            duration: 100.0,
            can_seek: true,
            app_id: "Spotify.exe".into(),
            shuffle: None,
            repeat: None,
            sources: Vec::new(),
            artwork_same: false,
        })
    }

    #[test]
    fn a_cover_is_sent_once() {
        let (a, b) = (playing(Some("cover-a")), playing(Some("cover-b")));
        assert_eq!(lean(&None, &a).unwrap().artwork.as_deref(), Some("cover-a"));
        let same = lean(&a, &a).unwrap();
        assert!(same.artwork.is_none() && same.artwork_same);
        assert_eq!(lean(&a, &b).unwrap().artwork.as_deref(), Some("cover-b"));
        assert!(lean(&a, &None).is_none());
    }

    #[test]
    fn only_a_timeline_that_ran_out_counts_as_the_last_tracks() {
        assert!(past_end(212.0, 147.0) && past_end(146.5, 147.0));
        assert!(!past_end(0.3, 147.0), "a fresh timeline posted just before the title");
        assert!(!past_end(30.0, 0.0), "a stream has no end");
    }

    /// A stream handing out `chunks` in turn, then nothing; records how much each read asked for.
    fn source(chunks: &[&[u8]]) -> (Vec<Vec<u8>>, Vec<u32>) {
        (chunks.iter().rev().map(|c| c.to_vec()).collect(), Vec::new())
    }

    #[test]
    fn a_stream_of_known_size_is_read_in_one_go() {
        let (mut left, mut asked) = source(&[b"abcdef", b"never read"]);
        let got = read_all(Some(6), 100, |want| {
            asked.push(want);
            Ok(left.pop().unwrap_or_default())
        });
        assert_eq!(got.unwrap(), b"abcdef");
        assert_eq!(asked, vec![6]);
    }

    #[test]
    fn a_stream_without_a_size_is_read_until_it_ends() {
        // Size 0, as Amazon Music's (#121): chunks as they arrive, until a read brings nothing.
        let (mut left, mut asked) = source(&[b"ab", b"cde", b"f"]);
        let got = read_all(None, 100, |want| {
            asked.push(want);
            Ok(left.pop().unwrap_or_default())
        });
        assert_eq!(got.unwrap(), b"abcdef");
        assert_eq!(asked, vec![ARTWORK_CHUNK; 4]);
        // A known size whose stream ends early keeps what came.
        let (mut left, _) = source(&[b"abc"]);
        assert_eq!(read_all(Some(6), 100, |_| Ok(left.pop().unwrap_or_default())).unwrap(), b"abc");
    }

    #[test]
    fn an_empty_endless_or_failing_stream_gives_no_cover() {
        assert!(read_all(None, 100, |_| Ok(Vec::new())).is_err());
        assert!(read_all(None, 10, |_| Ok(vec![1; 4])).is_err(), "past the cap");
        assert!(read_all(None, 10, |_| Err(windows::core::Error::empty())).is_err());
    }

    fn decoded(url: &str) -> (&str, Vec<u8>) {
        let (head, data) = url.strip_prefix("data:").unwrap().split_once(";base64,").unwrap();
        (head, base64::engine::general_purpose::STANDARD.decode(data).unwrap())
    }

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    const JPEG: &[u8] = b"\xff\xd8\xff\xe0\0\x10JFIF\0";

    #[test]
    fn a_cover_keeps_its_bytes_and_type() {
        assert_eq!(decoded(&cover_url(JPEG.to_vec())), ("image/jpeg", JPEG.to_vec()));
        assert_eq!(decoded(&cover_url(PNG.to_vec())), ("image/png", PNG.to_vec()));
        let bmp = b"BM\x3a\0\0\0\0\0\0\0\x36\0\0\0\x28\0\0\0".to_vec();
        assert_eq!(decoded(&cover_url(bmp.clone())), ("image/bmp", bmp));
        // Bytes no signature names go as before.
        assert_eq!(decoded(&cover_url(b"???".to_vec())), ("image/png", b"???".to_vec()));
    }

    #[test]
    fn an_image_after_a_header_starts_at_its_signature() {
        let mut payload = b"\x10\0\0\0header of the app".to_vec();
        payload.extend_from_slice(PNG);
        assert_eq!(decoded(&cover_url(payload)), ("image/png", PNG.to_vec()));
        let mut payload = vec![0u8; 24];
        payload.extend_from_slice(JPEG);
        assert_eq!(decoded(&cover_url(payload)), ("image/jpeg", JPEG.to_vec()));
    }

    /// A 2x2 bitmap without its file header (a DIB), bottom-up: `bpp` 24, or 32 with BI_BITFIELDS masks after the header.
    fn dib(bpp: u16) -> Vec<u8> {
        let mut d = Vec::new();
        d.extend(40u32.to_le_bytes());
        d.extend(2i32.to_le_bytes());
        d.extend(2i32.to_le_bytes());
        d.extend(1u16.to_le_bytes());
        d.extend(bpp.to_le_bytes());
        d.extend((if bpp == 32 { 3u32 } else { 0 }).to_le_bytes());
        d.extend([0u8; 20]);
        if bpp == 32 {
            for mask in [0x00FF_0000u32, 0x0000_FF00, 0x0000_00FF] {
                d.extend(mask.to_le_bytes());
            }
        }
        // Rows bottom to top, blue green red: the bottom row red then green, the top blue then white.
        let px: [[u8; 3]; 4] = [[0, 0, 255], [0, 255, 0], [255, 0, 0], [255, 255, 255]];
        for row in px.chunks(2) {
            for p in row {
                d.extend(p);
                if bpp == 32 {
                    d.push(255);
                }
            }
            if bpp == 24 {
                d.extend([0, 0]); // rows pad to 4 bytes
            }
        }
        d
    }

    #[test]
    fn a_bare_bitmap_gets_its_file_header() {
        for bpp in [24, 32] {
            let url = cover_url(dib(bpp));
            let (mime, bytes) = decoded(&url);
            assert_eq!(mime, "image/bmp");
            let img = image::load_from_memory_with_format(&bytes, image::ImageFormat::Bmp).unwrap().to_rgb8();
            assert_eq!(img.dimensions(), (2, 2));
            assert_eq!(img.get_pixel(0, 0).0, [0, 0, 255], "{bpp} bpp: top left blue");
            assert_eq!(img.get_pixel(1, 1).0, [0, 255, 0], "{bpp} bpp: bottom right green");
        }
        assert!(dib_to_bmp(&dib(24)[..20]).is_none(), "cut short");
        assert!(dib_to_bmp(b"not a bitmap header at all, no").is_none());
    }

    /// A gradient of `width` x `height` in `format`, its top half translucent when `alpha`.
    fn picture(width: u32, height: u32, alpha: bool, format: image::ImageFormat) -> Vec<u8> {
        let a = |y: u32| if alpha && y < height / 2 { 100 } else { 255 };
        let rgba = image::RgbaImage::from_fn(width, height, |x, y| image::Rgba([x as u8, y as u8, 128, a(y)]));
        let img = if alpha { image::DynamicImage::ImageRgba8(rgba) } else { image::DynamicImage::ImageRgba8(rgba).to_rgb8().into() };
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), format).unwrap();
        out
    }

    #[test]
    fn a_large_cover_is_shrunk_to_a_jpeg() {
        // A bare bitmap as some players hand it over: 1200 x 900 at 3 bytes a pixel, 3 MB. Its short side fills the square.
        let bmp = picture(1200, 900, false, image::ImageFormat::Bmp);
        let url = cover_url(bmp[14..].to_vec());
        let (mime, bytes) = decoded(&url);
        assert_eq!(mime, "image/jpeg");
        assert_eq!(image::load_from_memory(&bytes).unwrap().to_rgb8().dimensions(), (853, 640));
        assert!(bytes.len() < bmp.len() / 10, "{} bytes", bytes.len());
        // Few enough pixels but too many bytes: encoded again at its size.
        let url = cover_url(picture(400, 400, false, image::ImageFormat::Bmp));
        let (mime, bytes) = decoded(&url);
        assert_eq!(mime, "image/jpeg");
        assert_eq!(image::load_from_memory(&bytes).unwrap().to_rgb8().dimensions(), (400, 400));
    }

    #[test]
    fn a_large_cover_with_transparency_stays_a_png() {
        let url = cover_url(picture(1300, 1300, true, image::ImageFormat::Png));
        let (mime, bytes) = decoded(&url);
        assert_eq!(mime, "image/png");
        let img = image::load_from_memory(&bytes).unwrap().to_rgba8();
        assert_eq!(img.dimensions(), (640, 640));
        assert!(img.get_pixel(0, 0)[3] < 255 && img.get_pixel(0, 639)[3] == 255);
    }

    #[test]
    fn the_colour_under_transparent_pixels_stays_out_of_the_edges() {
        let shrunk = |pixel: fn(u32, u32) -> [u8; 4]| {
            let mut png = Vec::new();
            let img = image::RgbaImage::from_fn(1300, 1300, |x, y| image::Rgba(pixel(x, y)));
            img.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            image::load_from_memory_with_format(&shrink(&png).unwrap(), image::ImageFormat::Png).unwrap().to_rgba8()
        };
        // White on transparent black, with a slanted edge.
        let logo = shrunk(|x, y| [if x > y { 255 } else { 0 }; 4]);
        assert!(logo.pixels().any(|p| (1..255).contains(&p[3])));
        assert!(logo.pixels().all(|p| p[3] == 0 || p[0] == 255));
        assert!(shrunk(|_, _| [0; 4]).pixels().all(|p| p[3] == 0), "all transparent stays so");
    }

    #[test]
    fn a_shrunk_cover_stays_upright_and_keeps_its_colour_profile() {
        use image::codecs::{jpeg::{JpegDecoder, JpegEncoder}, png::{PngDecoder, PngEncoder}, webp::WebPEncoder};
        use image::{ImageDecoder, ImageEncoder};
        // A photo stored on its side (EXIF orientation 6): its left, black here, belongs at the top.
        let exif = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0".to_vec();
        let img = image::RgbImage::from_fn(1400, 1300, |x, _| image::Rgb([if x < 700 { 0 } else { 255 }; 3]));
        let jpeg = |space: &[u8]| {
            let profile = [&[0; 16], space, &[0; 108]].concat();
            let mut out = Vec::new();
            let mut encoder = JpegEncoder::new(&mut out);
            encoder.set_exif_metadata(exif.clone()).unwrap();
            encoder.set_icc_profile(profile.clone()).unwrap();
            img.write_with_encoder(encoder).unwrap();
            (out, profile)
        };
        let (cover, profile) = jpeg(b"RGB ");
        let small = shrink(&cover).unwrap();
        assert_eq!(JpegDecoder::new(Cursor::new(&small)).unwrap().icc_profile().unwrap().as_ref(), Some(&profile));
        let small = image::load_from_memory(&small).unwrap().to_luma8();
        assert_eq!(small.dimensions(), (640, 689));
        assert!(small.get_pixel(320, 100)[0] < 20 && small.get_pixel(320, 600)[0] > 235);
        assert!(shrink(&jpeg(b"CMYK").0).is_none(), "a profile that does not fit RGB pixels");

        let mut png = Vec::new();
        let mut encoder = PngEncoder::new(&mut png);
        encoder.set_icc_profile(profile.clone()).unwrap();
        image::RgbaImage::from_pixel(1300, 1300, image::Rgba([90; 4])).write_with_encoder(encoder).unwrap();
        let small = shrink(&png).unwrap();
        assert_eq!(PngDecoder::new(Cursor::new(&small)).unwrap().icc_profile().unwrap().as_ref(), Some(&profile));

        let webp = |profile: &[u8]| {
            let mut out = Vec::new();
            let mut encoder = WebPEncoder::new_lossless(&mut out);
            encoder.set_exif_metadata(exif.clone()).unwrap();
            encoder.set_icc_profile(profile.to_vec()).unwrap();
            img.write_with_encoder(encoder).unwrap();
            out
        };
        let small = image::load_from_memory(&shrink(&webp(b"")).unwrap()).unwrap();
        assert_eq!((small.width(), small.height()), (689, 640), "a browser does not turn a WebP");
        assert!(shrink(&webp(&profile)).is_none(), "a WebP with a profile");
    }

    /// A PNG chunk: `data` starts with its name.
    fn png_chunk(data: &[u8]) -> Vec<u8> {
        let mut crc = flate2::Crc::new();
        crc.update(data);
        [&(data.len() as u32 - 4).to_be_bytes(), data, &crc.sum().to_be_bytes()].concat()
    }

    #[test]
    fn a_picture_too_long_or_too_large_to_scale_is_left_alone() {
        // 8 times as long as it is wide is the most, whichever way it lies.
        assert!(shrink(&picture(1600, 200, false, image::ImageFormat::Bmp)).is_some());
        assert!(shrink(&picture(1608, 200, false, image::ImageFormat::Bmp)).is_none());
        assert!(shrink(&picture(200, 1608, false, image::ImageFormat::Bmp)).is_none());
        // A header that claims a million pixels a side, 3 TB of them.
        let png = picture(700, 700, false, image::ImageFormat::Png);
        let million = 1_000_000u32.to_be_bytes();
        let header = png_chunk(&[b"IHDR", &million[..], &million, &png[24..29]].concat());
        assert!(shrink(&[&png[..8], &header, &png[33..]].concat()).is_none());
    }

    #[test]
    fn a_cover_that_moves_is_left_alone() {
        // A PNG that says it has two frames, in a chunk after its signature and header.
        let png = picture(1300, 1300, false, image::ImageFormat::Png);
        assert!(shrink(&png).is_some());
        assert!(shrink(&[&png[..33], &png_chunk(b"acTL\0\0\0\x02\0\0\0\0"), &png[33..]].concat()).is_none());

        // A WebP as the only frame of an animated one.
        let webp = picture(1300, 1300, false, image::ImageFormat::WebP);
        assert!(shrink(&webp).is_some());
        let chunk = |name: &[u8], data: &[u8]| [name, &(data.len() as u32).to_le_bytes(), data].concat();
        let size = [0x13, 5, 0, 0x13, 5, 0]; // 1300 - 1, twice
        let frame = chunk(b"ANMF", &[&[0; 6][..], &size, &[100, 0, 0, 0], &webp[12..]].concat());
        let moving = [b"WEBP".to_vec(), chunk(b"VP8X", &[&[2, 0, 0, 0][..], &size].concat()), chunk(b"ANIM", &[0; 6]), frame].concat();
        assert!(shrink(&chunk(b"RIFF", &moving)).is_none());
    }

    #[test]
    fn a_cover_that_would_grow_is_shrunk_only_from_twice_the_side() {
        let jpeg = |side: u32, quality: u8| {
            let mut out = Vec::new();
            let img = image::RgbImage::from_fn(side, side, |x, y| image::Rgb([(x * 7 ^ y * 13) as u8, (x * y / 50) as u8, (x + y) as u8]));
            img.write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)).unwrap();
            out
        };
        assert!(shrink(&jpeg(700, 30)).is_none());
        let large = jpeg(1300, 5);
        assert!(shrink(&large).is_some_and(|small| small.len() > large.len()));
    }

    #[test]
    fn a_gif_or_a_small_cover_is_left_alone() {
        // 800 x 800 and 300 KB, but a GIF may move.
        let mut gif = b"GIF89a\x20\x03\x20\x03".to_vec();
        gif.resize(300 * 1024, 0);
        assert_eq!(decoded(&cover_url(gif.clone())), ("image/gif", gif));
        let jpeg = picture(300, 300, false, image::ImageFormat::Jpeg);
        assert_eq!(decoded(&cover_url(jpeg.clone())), ("image/jpeg", jpeg));
    }

    #[test]
    fn a_wake_cuts_the_wait_short_and_keeps_the_poll_fast_for_a_while() {
        let waited = |busy, lost| {
            let started = Instant::now();
            wait(busy, lost);
            started.elapsed()
        };
        let long_ago = || WAKE.lock().unwrap().at = None;
        wake(|w| w.media = true);
        let woken = waited(false, false);
        assert!(woken < IDLE_POLL / 2, "woken: {woken:?}");
        assert!(WAKE.lock().unwrap().media, "what changed is there for the next look");
        let after = waited(false, false);
        assert!((POLL..IDLE_POLL).contains(&after), "right after a wake: {after:?}");
        long_ago();
        let idle = waited(false, false);
        assert!(idle >= IDLE_POLL, "long after: {idle:?}");
        for (busy, lost) in [(true, false), (false, true), (false, false)] {
            let pace = waited(busy, lost);
            assert!((POLL..IDLE_POLL).contains(&pace), "busy {busy}, lost {lost}: {pace:?}");
        }
    }

    #[test]
    fn a_late_cover_is_read_when_the_app_says_so_and_at_the_retry_times() {
        let ms = Duration::from_millis;
        let mut tries = 0;
        assert!(!read_again(&mut tries, ms(500), false));
        assert!(read_again(&mut tries, ms(250), true) && read_again(&mut tries, ms(350), true));
        // The events before it take none of the retries away.
        let read: Vec<u64> = (1..=30).map(|look| look * 400).filter(|at| read_again(&mut tries, ms(*at), false)).collect();
        assert_eq!(read, [1200, 3200, 6000, 10_000]);
        assert!(!read_again(&mut tries, ms(10_400), true), "past the last one the cover stays, as nothing else would replace it");
    }
}
