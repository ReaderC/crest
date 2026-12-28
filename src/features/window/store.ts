import { askNotch } from "../../lib/tauriTransport";
import { isNotchWindow } from "../../lib/windowKind";
import { createStore } from "../../lib/store";
import { noWinApis } from "../../platform/native";
import { windowShell, type HotkeyState, type ScreenBehavior } from "../../platform/services";
import { settings, updateSettings, type Settings } from "../../settings/store";
import { hotkeysPaused } from "../launcher/shortcuts";
import { fullscreen } from "../system/gaming";
import { todoOnBar } from "../taskbar/widgets";
import { todoActions } from "../todos/store";
import { conflicts, label, launcherKeys, normalize, toolConflicts, type HotkeyKind } from "./hotkeys";
import type { WindowSettings } from "./model";

/** What the window rules call for right now (display.rs): the line is drawn here, hiding happens in Rust. */
export const screen = createStore<ScreenBehavior>("normal");

/** The closed look after the rules: a "line" rule turns any style into the idle line. */
export function effectiveIdleStyle(idle: Settings["display"]["idleStyle"], behavior = screen.get()): Settings["display"]["idleStyle"] {
  return behavior === "line" ? "line" : idle;
}

/** Each shortcut's state for the settings; "duplicate" = an earlier Crest shortcut has the combination. */
export const hotkeyStatus = createStore<Record<HotkeyKind, HotkeyState | "duplicate">>({ open: "active", hide: "unset", resize: "unset", find: "unset", mic: "unset", search: "unset", todoDone: "unset", translateSelection: "unset", translateOcr: "unset", ocr: "unset" });
/** The same for the tools' own shortcuts, by tool id; a tool that is off has none registered and no entry. */
export const toolHotkeyStatus = createStore<Record<string, HotkeyState | "duplicate">>({});

export function updateBehavior(patch: Partial<WindowSettings> | ((b: WindowSettings) => Partial<WindowSettings>)) {
  updateSettings((s) => ({ behavior: { ...s.behavior, ...(typeof patch === "function" ? patch(s.behavior) : patch) } }));
}

let lastHotkeys = "";
let applying: Promise<unknown> = Promise.resolve();
/** While a shortcut is being recorded, none is registered: Windows would take the keys before the page sees them. */
let paused = false;

export function pauseHotkeys(on: boolean) {
  // The notch registers the shortcuts: a recording in the settings window pauses them there.
  if (!isNotchWindow) return askNotch({ kind: "pauseHotkeys", on });
  if (paused === on) return;
  paused = on;
  applyHotkeys();
}

/** The launcher's Alt+N keys while they are switched on and the tool is on (src/features/launcher/store.ts); a Crest shortcut on one of them yields. */
export function takenByLauncher(s: Settings = settings.get()): string[] {
  const on = s.launcher.hotkeys && s.tools.some((x) => x.id === "launcher" && x.enabled);
  return launcherKeys(on ? (s.launcher.favorites?.length ?? 0) : 0);
}

/** Crest's shortcuts as they can be registered: Find on screen and the taskbar's own shortcuts are Windows-only. */
export function usableHotkeys(s: Settings = settings.get()): Record<HotkeyKind, string> {
  return noWinApis ? { ...s.behavior.hotkeys, find: "", search: "", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" } : s.behavior.hotkeys;
}

/** The tools' own shortcuts that can work now, `[tool id, shortcut]`: tools that are on, in dock order. */
export function activeToolHotkeys(s: Settings = settings.get()): [string, string][] {
  const keys = s.behavior.toolHotkeys;
  return s.tools.filter((x) => x.enabled && keys[x.id]).map((x) => [x.id, keys[x.id]]);
}

/** Registers the saved shortcuts in Rust (translate selection, OCR translate and standalone OCR among them); a duplicate is not sent, so it can't take the other one's place. */
function applyHotkeys() {
  const h = usableHotkeys(), launcher = takenByLauncher(), tools = activeToolHotkeys();
  const s = settings.get();
  // The bar's search only with the bar on, and resting over a full-screen app or in gaming mode as Alt+1..6 do: those keep Alt+Space.
  const barSearch = !noWinApis && s.taskbar.enabled && !hotkeysPaused(s.gaming.mode, fullscreen.get());
  const barTodo = !noWinApis && todoOnBar(s.taskbar);
  // The selection is copied with Ctrl+C: Windows-only. It stands apart from the Translate tool, so the
  // shortcut works with the tool off; clearing the binding in the settings is how it is switched off.
  const translateSel = !noWinApis;
  const key = `${s.translate.uia}|${s.translate.doubleCopy}|${paused}|${h.open}|${h.hide}|${h.resize}|${h.find}|${h.mic}|${barSearch ? h.search : ""}|${barTodo ? h.todoDone : ""}|${translateSel ? h.translateSelection : ""}|${translateSel ? h.translateOcr : ""}|${translateSel ? h.ocr : ""}|${launcher.join()}|${JSON.stringify(tools)}`;
  if (key === lastHotkeys) return;
  lastHotkeys = key;
  const clash = conflicts(h, launcher);
  const toolClash = toolConflicts(h, tools, launcher);
  const send = (k: HotkeyKind) => (paused || clash[k] ? "" : normalize(k, h[k]));
  const config = {
    open: send("open"),
    hide: send("hide"),
    resize: send("resize"),
    find: send("find"),
    mic: send("mic"),
    search: barSearch ? send("search") : "",
    todoDone: barTodo ? send("todoDone") : "",
    translateSelection: translateSel ? send("translateSelection") : "",
    translateOcr: translateSel ? send("translateOcr") : "",
    ocr: translateSel ? send("ocr") : "",
    translateUia: translateSel && s.translate.uia,
    // Recording a shortcut pauses the double-copy hook too: Ctrl+C presses while recording
    // are the user typing a combination, not asking for a translation.
    translateDoubleCopy: translateSel && !paused && s.translate.doubleCopy,
    tools: paused ? [] : tools.filter(([id]) => !toolClash[id]).map(([id, keys]) => ({ id, keys })),
    openLabel: label(h.open),
  };
  const wasPaused = paused;
  // One registration at a time: Rust swaps the whole set.
  applying = applying
    .then(() => windowShell.applyHotkeys(config))
    .then((r) => {
      if (wasPaused) return;
      const status = (k: HotkeyKind) => (clash[k] ? "duplicate" : (r[k] ?? "unset"));
      hotkeyStatus.set({ open: status("open"), hide: status("hide"), resize: status("resize"), find: status("find"), mic: status("mic"), search: status("search"), todoDone: status("todoDone"), translateSelection: status("translateSelection"), translateOcr: status("translateOcr"), ocr: status("ocr") });
      toolHotkeyStatus.set(Object.fromEntries(tools.map(([id]) => [id, toolClash[id] ? "duplicate" : (r.tools?.[id] ?? "unset")])));
    })
    .catch(() => {
      // A failed registration is not remembered as applied: the next settings change retries.
      if (lastHotkeys === key) lastHotkeys = "";
    });
}

/** Uncaught errors in the page go to crash.log (shell.rs); a few per session, so a loop can't flood it. */
export function startCrashLog() {
  let left = 20;
  const log = (text: string) => left-- > 0 && windowShell.crashLog(text);
  window.addEventListener("error", (e) => {
    // Chromium reports a harmless ResizeObserver note as an error; the springs trigger it routinely.
    if (e.message?.startsWith("ResizeObserver loop")) return;
    log(`${e.message} at ${e.filename}:${e.lineno}:${e.colno}\n${e.error?.stack ?? ""}`);
  });
  // Only the first line: a rejected value can carry a whole response body.
  window.addEventListener("unhandledrejection", (e) => {
    const reason = String(e.reason).split("\n")[0];
    // A Mac or Linux has no handler for the Windows-only commands, which some stores call at start: expected, not worth a crash.log line.
    if (noWinApis && /^Command \S+ not found$/.test(reason)) return;
    log(`unhandled rejection: ${reason}`);
  });
}

export function startWindowBehavior() {
  startCrashLog();
  void windowShell.screen().then((b) => screen.set(b));
  windowShell.onScreen((b) => screen.set(b));
  windowShell.onTodoDoneKey(() => {
    if (!noWinApis && todoOnBar(settings.get().taskbar)) todoActions.doneNext();
  });
  applyHotkeys();
  settings.subscribe(applyHotkeys);
  fullscreen.subscribe(applyHotkeys);
}
