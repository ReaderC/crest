import { askNotch } from "../../lib/tauriTransport";
import { isNotchWindow } from "../../lib/windowKind";
import { createStore } from "../../lib/store";
import { alarmRinging, decodeSound, playNotice } from "../../lib/sound";
import { holdOpen } from "../../notch/useNotchState";
import { noticeSource, systemControls, windowShell, type IncomingNotice, type NoticeSourceStatus } from "../../platform/services";
import { focusMode } from "../../notch/focus";
import { settings, updateSettings } from "../../settings/store";
import { presentingNow, privacy } from "../privacy/store";
import { fullscreen } from "../system/gaming";
import { screen } from "../window/store";
import { addNotice, removeApp, removeNotice, removeToasts, sameKey, type Notice } from "./history";
import { quietNow, rememberApp, route, ruleFor, setRule, setSound, soundFor, type Moment, type NoticeRule, type NoticeSoundSetting } from "./rules";
import { applyPart, livePart, nextExpiry, type PartMessage, type ScriptPart } from "./scriptParts";
import { addAsk, removeAsk, type Ask } from "./asks";

/*
 * Live notices: every notice from Rust (`notices://in`) goes through the app's rule, quiet hours and presentation
 * mode, into the history, and pops up in the closed notch when nothing keeps it quiet. The history lives in memory
 * only: notification texts are never written to disk.
 */

/** How long a notice stays in the closed notch. */
export const POP_MS = 6000;

export const history = createStore<Notice[]>([]);
/** The notice showing in the closed notch now (NoticeLayer). */
export const popping = createStore<Notice | null>(null);
export const sourceStatus = createStore<NoticeSourceStatus>({ access: "unspecified", mode: "off", pipe: false, pipeFailed: false });
/**
 * The toasts still in Windows' notification centre per lower-case app id, for the bar's Unread widget; null while the Windows source
 * does not run. In memory only, like the history.
 */
export const waiting = createStore<Record<string, number> | null>(null);

/** A status from Rust, with the last counts it holds: a notch that reloaded, or listened late, has them before the next change. */
function takeStatus(s: NoticeSourceStatus) {
  sourceStatus.set(s);
  if (s.counts !== undefined) waiting.set(s.counts);
}

let popTimer: number | undefined;
let nextId = 0;

// Notices wait for each other here, so reading the focus state cannot reorder them.
let queue = Promise.resolve();

/** Custom closed-row parts from `crest-notify part` (the "script" part draws them). */
export const scriptParts = createStore<ScriptPart[]>([]);
let partTimer: number | undefined;

function receivePart(m: PartMessage) {
  scriptParts.set((list) => applyPart(list, m, Date.now()));
  schedulePrune();
}

function schedulePrune() {
  window.clearTimeout(partTimer);
  const at = nextExpiry(scriptParts.get());
  if (at === null) return;
  partTimer = window.setTimeout(() => {
    scriptParts.set((list) => list.filter(livePart(Date.now())));
    schedulePrune();
  }, Math.max(0, at - Date.now()) + 50);
}

/** Questions from `crest-notify ask`, oldest first; the first one shows in the closed notch until answered. */
export const asks = createStore<Ask[]>([]);

/*
 * An ask is work the user started, so quiet hours, focus and full screen do not hold it back, and it stays until
 * answered. It is not kept in the history. Off for its source, while presenting (its text could be a command on a
 * shared screen), or when nothing can show it (focus mode as a line, the window hidden by a rule or the shortcut),
 * it is answered "no choice" at once, so the caller falls back to its own prompt without waiting.
 */
let windowHidden = false;

function receiveAsk(a: Ask) {
  const s = settings.get().notices;
  const unseen = windowHidden || screen.get() === "hide" || (focusMode.get() && settings.get().display.focusStyle === "line");
  if (!s.enabled || ruleFor(s.rules, a.appId) === "hide" || presentingNow() || unseen) return noticeSource.answer(a.id, null);
  const apps = rememberApp(s.apps, a.appId, a.appName);
  if (apps !== s.apps) updateSettings((cur) => ({ notices: { ...cur.notices, apps } }));
  asks.set((list) => addAsk(list, a));
}

/** A click on an option, or null when the question was closed without one. */
export function answerAsk(id: number, choice: string | null) {
  asks.set((list) => removeAsk(list, id));
  noticeSource.answer(id, choice);
}

/** A notice from a plugin that may show them; it goes through the same rules, quiet hours and history. */
export const receivePluginNotice = (input: IncomingNotice) => receive(input);

function receive(input: IncomingNotice) {
  if (!settings.get().notices.enabled) return;
  queue = queue.then(moment).then((m) => ingest(input, m)).catch(console.error);
}

/** What can keep a notice quiet now. Windows' focus is read when one arrives instead of polling; a failed read counts as focus off. */
async function moment(): Promise<Moment> {
  const focus = await systemControls.focus().then((f) => f.active, () => false);
  const d = new Date();
  return { presenting: presentingNow(), now: d.getHours() * 60 + d.getMinutes(), fullscreen: fullscreen.get(), focus, focusMode: focusMode.get() };
}

function ingest(input: IncomingNotice, m: Moment) {
  const s = settings.get().notices;
  if (!s.enabled) return;
  const apps = rememberApp(s.apps, input.appId, input.appName);
  // A new app: its first notice already had its Windows banner and sound, the next ones only pop up here (syncWindows).
  if (apps !== s.apps) updateSettings((cur) => ({ notices: { ...cur.notices, apps } }));
  else if (input.source === "windows") syncWindows(true);
  const where = route(input.appId, s, m);
  if (where === "drop") return;
  const n: Notice = { ...input, id: `${Date.now()}-${nextId++}` };
  const inPlace = history.get().some((old) => sameKey(old, n));
  history.set((list) => addNotice(list, n, Date.now()));
  // The newest notice takes the closed notch; an update with the same replace key refreshes it there, without a sound.
  if (where === "pop") {
    pop(n);
    if (!inPlace) playNoticeSound(soundFor(s, input.appId));
  }
}

/*
 * Crest's own sound when a notice pops up (issue #31), with the card rather than Windows' sound before it. The picked
 * file is decoded once, and again after another pick (refreshStatus); a missing or broken file plays Ding instead of nothing.
 */
let fileSound: Promise<AudioBuffer | null> | null = null;

export function playNoticeSound(sound: NoticeSoundSetting) {
  if (sound === "off") return;
  if (sound !== "file") return playNotice(sound);
  fileSound ??= noticeSource.readSound().then(decodeSound).catch(() => null);
  void fileSound.then((buffer) => playNotice(buffer ?? "ding"));
}

/** A reminder's own sound, unless what keeps every notice quiet does now, or a timer's alarm rings. */
export async function playReminderSound(sound: NoticeSoundSetting) {
  if (sound === "off") return;
  const m = await moment();
  if (!quietNow(settings.get().notices.quiet, m) && !alarmRinging()) playNoticeSound(sound);
}

/** Why the last picked file was refused: "format", "size", or the file system's words. */
export const soundFileError = createStore<string | null>(null);

/** Asks for a sound file, one for notices and reminders; once copied, `use` makes it the sound and it plays once. */
export async function pickSoundFile(use: (sound: NoticeSoundSetting) => void) {
  // The picker takes the pointer off the notch; it stays open meanwhile.
  holdOpen(true);
  try {
    const name = await noticeSource.pickSound();
    if (name === null) return;
    fileSound = null;
    soundFileError.set(null);
    updateSettings((cur) => ({ notices: { ...cur.notices, soundFile: name } }));
    refreshStatus();
    use("file");
    playNoticeSound("file");
  } catch (e) {
    soundFileError.set(String(e));
  } finally {
    holdOpen(false);
  }
}

/*
 * Windows' banners and sound stay off only while Crest pops the notices up (and plays its own sound) itself: turning
 * off live notices or the Windows source, Windows taking the access back or the source failing brings them back, so
 * nothing is left without any banner or sound. Only apps whose rule is "show" lose theirs, and the sound only those Crest
 * plays one for (soundFor). banners.rs marks what it turned off.
 */
let statusSeen = false;
const sendBanners = whenChanged((hide, apps) =>
  noticeSource.banners(hide, apps).catch((e: unknown) => {
    // The Store build cannot change Windows' settings and opened them for the user instead: the switch goes back off.
    if (hide && String(e) === "settings") updateSettings((cur) => ({ notices: { ...cur.notices, hideBanners: false } }));
  }),
);
// The Store build cannot mute Windows' sound and refuses; its settings row says where the user turns it off.
const sendSounds = whenChanged((mute, apps) => noticeSource.sounds(mute, apps).catch(() => {}));

function syncWindows(again = false) {
  const n = settings.get().notices, st = sourceStatus.get();
  const on = n.enabled && n.windows;
  const shown = Object.keys(n.apps).filter((a) => ruleFor(n.rules, a) === "show");
  const ringing = shown.filter((a) => soundFor(n, a) !== "off");
  // Before the first status, or while the source is still starting, its state is unknown: wait rather than give the
  // banners and the sound back for a moment.
  if (on && (n.hideBanners || ringing.length > 0) && (!statusSeen || (st.access === "allowed" && st.mode === "off"))) return;
  const live = on && st.access === "allowed" && st.mode !== "failed";
  const hide = live && n.hideBanners, mute = live && ringing.length > 0;
  // `again`: an app Windows gave a fresh key (reinstalled, reset) is turned off again; Rust skips the ones already off.
  sendBanners(hide, hide ? shown : [], again);
  sendSounds(mute, mute ? ringing : [], again);
}

/** `send` only when what it sends changed, or `again` while it turns something off. */
function whenChanged(send: (off: boolean, apps: string[]) => Promise<unknown>) {
  let last: string | null = null;
  return (off: boolean, apps: string[], again: boolean) => {
    const key = `${off}|${apps.join("\n")}`;
    if (key === last && !(again && off)) return;
    last = key;
    void send(off, apps);
  };
}

// The notch alone tells Rust which banners and sounds to keep.
if (isNotchWindow) {
  settings.subscribe(() => syncWindows());
  sourceStatus.subscribe(() => {
    statusSeen = true;
    syncWindows();
  });
  syncWindows();
}

function pop(n: Notice) {
  popping.set(n);
  window.clearTimeout(popTimer);
  popTimer = window.setTimeout(() => popping.set(null), POP_MS);
}

export function dismissPop() {
  window.clearTimeout(popTimer);
  popping.set(null);
}

/** Ids Windows gave these notices' toasts, for removing them from the notification centre too. */
const windowsIds = (list: Notice[]) => list.flatMap((n) => (n.source === "windows" && typeof n.windowsId === "number" ? [n.windowsId] : []));

/** The history lives in the notch, which also takes the toast out of the notification centre, so another window asks the notch. */
export function deleteNotice(id: string) {
  if (!isNotchWindow) return askNotch({ kind: "noticeDelete", id });
  noticeSource.removeWindows(windowsIds(history.get().filter((n) => n.id === id)));
  history.set((list) => removeNotice(list, id));
  if (popping.get()?.id === id) dismissPop();
}

/*
 * The other way round: a toast that left the notification centre leaves Crest too, say once its app withdrew it
 * because the message was read there (issue #30). In the queue, so a toast withdrawn right after it came in is not
 * added back by the notice still on its way.
 */
function forgetToasts(ids: number[]) {
  queue = queue
    .then(() => {
      history.set((list) => removeToasts(list, ids));
      const shown = popping.get();
      if (shown && !history.get().includes(shown)) dismissPop();
    })
    .catch(console.error);
}

/** Deletes every notice the way `deleteNotice` deletes one, so another window asks the notch here too. */
export function clearHistory() {
  if (!isNotchWindow) return askNotch({ kind: "noticesClear" });
  noticeSource.removeWindows(windowsIds(history.get()));
  history.set([]);
  dismissPop();
}

/** Only writes the rule: the notch drops the notices of an app it hides (startNotices), whichever window set it. */
export function setAppRule(appId: string, rule: NoticeRule) {
  updateSettings((cur) => ({ notices: { ...cur.notices, rules: setRule(cur.notices.rules, appId, rule) } }));
}

/** An app's own sound; null: the one for every app again. */
export function setAppSound(appId: string, sound: NoticeSoundSetting | null) {
  updateSettings((cur) => ({ notices: { ...cur.notices, sounds: setSound(cur.notices.sounds, appId, sound) } }));
}

/** Windows refused the access request itself (no prompt); the settings then point to Windows Settings. */
export const requestFailed = createStore(false);

/** Asks Windows for access to notifications (its prompt shows only the first time). */
export async function requestAccess() {
  const access = await noticeSource.requestAccess();
  requestFailed.set(access === "request-failed");
  if (access !== "request-failed") sourceStatus.set((s) => ({ ...s, access }));
}

/**
 * Reads the sources' state again (the settings page does this when it opens and when its window gets the focus back). The notch
 * reads it, so it gives Windows' banners and sound back on what it learns and starts a source that waited for access; the
 * settings window gets the result over the bridge.
 */
export function refreshStatus() {
  if (!isNotchWindow) return askNotch({ kind: "refresh", what: "notices" });
  // The sound file is read again too: one picked under the same name changes nothing in the settings that the notch could see.
  fileSound = null;
  void noticeSource.status().then(takeStatus);
}

let started = false;

/** Listens for notices and switches the Rust sources with the settings. */
export function startNotices() {
  if (started) return;
  started = true;
  noticeSource.onNotice(receive);
  noticeSource.onToastsGone(forgetToasts);
  noticeSource.onStatus(takeStatus);
  noticeSource.onCount(waiting.set);
  noticeSource.onPart(receivePart);
  noticeSource.onAsk(receiveAsk);
  noticeSource.onAskClosed((id) => asks.set((list) => removeAsk(list, id)));
  windowShell.onHidden((hidden) => (windowHidden = hidden));
  refreshStatus();
  // A notice on screen goes as soon as presentation mode starts or an app goes fullscreen; open questions go when presenting starts.
  const hideWhenPresenting = () => {
    if ((presentingNow() || fullscreen.get()) && popping.get()) dismissPop();
    if (presentingNow()) asks.get().forEach((a) => answerAsk(a.id, null));
  };
  privacy.subscribe(hideWhenPresenting);
  settings.subscribe(hideWhenPresenting);
  fullscreen.subscribe(hideWhenPresenting);

  let last = "";
  const apply = () => {
    const { enabled, windows, cli } = settings.get().notices;
    const key = `${enabled && windows}|${enabled && cli}`;
    if (key === last) return;
    last = key;
    noticeSource.configure(enabled && windows, enabled && cli);
    // Switched off: nothing of what was read stays on screen or in memory, but the action centre is left alone.
    if (!enabled) {
      history.set([]);
      dismissPop();
    }
    // Rust answers the open questions "no choice" when the channel closes.
    if (!(enabled && cli)) {
      scriptParts.set([]);
      asks.set([]);
    }
  };
  apply();
  settings.subscribe(apply);

  // An app hidden here or in the settings window leaves the history and the screen.
  let seen = settings.get().notices;
  settings.subscribe(() => {
    const now = settings.get().notices;
    if (now.rules !== seen.rules) {
      for (const app of Object.keys(now.rules).filter((a) => now.rules[a] === "hide" && seen.rules[a] !== "hide")) {
        history.set((list) => removeApp(list, app));
        if (popping.get()?.appId.toLowerCase() === app) dismissPop();
      }
    }
    seen = now;
  });
}

/** Master switch. Turning it on also shows the history page in the tool bar. */
export function setNoticesEnabled(on: boolean) {
  updateSettings((cur) => ({
    notices: { ...cur.notices, enabled: on },
    tools: on ? cur.tools.map((t) => (t.id === "notices" ? { ...t, enabled: true } : t)) : cur.tools,
  }));
}
