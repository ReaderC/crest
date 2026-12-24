import { isNotchWindow } from "../lib/windowKind";
import { display, windowShell } from "../platform/services";
import { settings } from "../settings/store";
import { alertsReveal, withReason } from "./reveal";

/** After the last reason ends, the window stays out this long, so an alert's own exit plays. */
const TAIL_MS = 450;
let reasons: Set<string> = new Set();
let out = false;
let tail = 0;

/** Brings the hidden notch out for `reason` (on) or lets it go back (off) once no reason is left. The notch's own window only. */
export function reveal(reason: string, on: boolean) {
  if (!isNotchWindow) return;
  reasons = withReason(reasons, reason, on);
  clearTimeout(tail);
  if (reasons.size > 0) {
    if (!out) display.alert((out = true));
  } else if (out) {
    tail = window.setTimeout(() => display.alert((out = false)), TAIL_MS);
  }
}

let power = false;
let powerTail = 0;

/** The same for a scheduled power action (`powerReveal`), which Rust keeps apart: over the windows also with Behind on, and gone without the others. */
export function revealPower(on: boolean) {
  if (!isNotchWindow || on === power) return;
  power = on;
  clearTimeout(powerTail);
  if (on) display.alert(true, true);
  else powerTail = window.setTimeout(() => display.alert(false, true), TAIL_MS);
}

// Rust drops every alert as the reason to hide changes (display.rs `sync`). Only the power action asks again, as its last seconds must be seen;
// a notice that waits for an answer goes with the notch, since no click reaches it there.
if (isNotchWindow)
  windowShell.onHidden(() => {
    if (power) display.alert(true, true);
  });

/** Whether alerts bring the notch out now because it is off (#137). */
export function alertsRevealNow(): boolean {
  const s = settings.get();
  return alertsReveal(s.behavior, s.taskbar.enabled);
}
