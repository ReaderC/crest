import { islandOff } from "../features/window/model.ts";

/**
 * Why the hidden notch is out for a moment (display.rs `display_alert`): a status alert shown everywhere, or any alert while the notch
 * is off and its alerts are wanted (#137). One flag in Rust, so every reason goes through one set: one ending never hides another.
 */
export function withReason(reasons: ReadonlySet<string>, reason: string, on: boolean): Set<string> {
  const next = new Set(reasons);
  if (on) next.add(reason);
  else next.delete(reason);
  return next;
}

/** Whether an alert brings the notch out because the notch is off and its alerts are wanted. Pure. */
export function alertsReveal(b: { island: boolean; islandAlerts: boolean }, barOn: boolean): boolean {
  return islandOff(b, barOn) && b.islandAlerts;
}

/**
 * Whether a scheduled power action brings the notch out (revealer.ts `revealPower`). Hidden by a rule, the hide shortcut or the notch
 * off: only for its last ten seconds and a refusal, for the earlier warnings leave time to come back. Under the windows (Behind on): for
 * every warning. Pure.
 */
export function powerReveal(warning: { final: boolean } | null, refused: boolean, hidden: boolean, behind: boolean): boolean {
  return hidden ? refused || warning?.final === true : behind && (refused || warning !== null);
}

/**
 * Whether the notch draws nothing: hidden by Rust (a rule, the hotkey, the notch off) and out only for an alert, with none showing. Its
 * window keeps the last frame it drew while hidden and shows it for an instant at the next reveal, so that frame must be empty, also of a
 * panel left open: opened on purpose, the notch is no longer hidden. Pure.
 */
export function bare(hidden: boolean, notice: boolean): boolean {
  return hidden && !notice;
}
