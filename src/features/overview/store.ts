import { askNotch } from "../../lib/tauriTransport";
import { isNotchWindow } from "../../lib/windowKind";
import { createStore } from "../../lib/store";
import { isMac } from "../../platform/native";
import { keepAwake, systemControls } from "../../platform/services";
import { notchOpen } from "../../notch/useNotchState";
import { awakeStart, type Awake } from "./awake";
import type { OverviewPowerAction } from "./powerActions";
import { powerTimerAfterGap, powerTimerState, powerTimerWarning, type PowerTimer, type PowerWarning } from "./powerTimer";

/** Keep awake; never saved, so Crest always starts with it off. */
export const awake = createStore<Awake>(null);

let ends: number | undefined;

/** On for `minutes` (null = until turned off). The backend ends a timed one by itself; this only follows. */
export function startAwake(minutes: number | null) {
  // Only the notch holds the state and may set it in Rust (the bar and the settings window may not): another window asks the
  // notch, whose request handler calls this function there (src/features/settings/window/shared.ts).
  if (!isNotchWindow) return askNotch({ kind: "awake", minutes });
  const next = awakeStart(minutes, Date.now());
  awake.set(next);
  window.clearTimeout(ends);
  if (next?.endsAt != null) ends = window.setTimeout(() => awake.set(null), next.endsAt - Date.now());
  void keepAwake(true, minutes).catch(() => stopAwake());
}

export function stopAwake() {
  if (!isNotchWindow) return askNotch({ kind: "awakeOff" });
  window.clearTimeout(ends);
  awake.set(null);
  if (!isMac) void keepAwake(false, null).catch(() => {});
}

// A reloaded notch starts off, so the backend must too. Another window loading must not end the notch's keep-awake.
if (!isMac && isNotchWindow) void keepAwake(false, null).catch(() => {});

/** Scheduled power action (#159); never saved, so Crest never runs a leftover shutdown after restarting. */
export const powerTimer = createStore<PowerTimer | null>(null);
/** Current warning mark or 10 s countdown published by the 1 s interval (immune to long-timeout sleep drift). */
export const powerWarning = createStore<PowerWarning | null>(null);
/** A power action the system refused, kept until Overview has told it (Notch.tsx): whoever scheduled it may be away. */
export interface PowerRefusal {
  action: OverviewPowerAction;
  error: unknown;
  /** A scheduled one that came to an open panel, perhaps left open with nobody there. */
  left?: boolean;
}
export const powerRefused = createStore<PowerRefusal | null>(null);

/** Overview showed `refusal` since `from` and goes. After less than a second it stays: it came as the panel was closing, or the pointer only crossed the notch. */
export function refusalTold(refusal: PowerRefusal, from: number) {
  if (powerRefused.get() === refusal && Date.now() - from > 1000) powerRefused.set(null);
}
// The close of the panel it came to tells nothing: from there it waits as one that came to the closed notch.
notchOpen.subscribe(() => {
  const refusal = powerRefused.get();
  if (refusal?.left && !notchOpen.get()) powerRefused.set({ ...refusal, left: false });
});

let powerTick: number | undefined;

function publishWarning(next: PowerWarning | null) {
  const prev = powerWarning.get();
  if (prev?.final === next?.final && prev?.seconds === next?.seconds) return;
  powerWarning.set(next);
}

export function cancelPowerTimer() {
  window.clearInterval(powerTick);
  powerTick = undefined;
  powerTimer.set(null);
  publishWarning(null);
}

/** Starts a scheduled power action; replaces any previous one. Cancels silently if the PC slept past the due time. */
export function startPowerTimer(next: PowerTimer) {
  // The taskbar has its own stores and cannot show the notch's warnings.
  if (!isNotchWindow) return;
  window.clearInterval(powerTick);
  powerRefused.set(null);
  powerTimer.set(next);
  let lastTick = Date.now();
  publishWarning(powerTimerWarning(next, lastTick));
  // Checked once a second rather than one long setTimeout so sleep drift is detected cleanly.
  powerTick = window.setInterval(() => {
    const now = Date.now();
    const gap = now - lastTick;
    lastTick = now;
    const cur = powerTimer.get();
    if (!cur) return cancelPowerTimer();
    const restarted = powerTimerAfterGap(cur, now, gap);
    if (restarted) {
      powerTimer.set(restarted);
      publishWarning(powerTimerWarning(restarted, now));
      return;
    }
    const state = powerTimerState(cur, now);
    if (state === "wait") {
      publishWarning(powerTimerWarning(cur, now));
      return;
    }
    cancelPowerTimer();
    if (state === "fire") void systemControls.power(cur.action).catch((error) => powerRefused.set({ action: cur.action, error, left: notchOpen.get() }));
  }, 1000);
}
