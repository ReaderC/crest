/** This many quick clicks on the notch toggle focus mode (EXIT_CLICKS in hit_test.rs counts the ones that leave it). */
export const FOCUS_CLICKS = 3;

/**
 * Whether a click series began on the notch: on the closed notch, or on the open panel's header, where the closed notch sits (with Open on
 * hover the panel is often open by the first click). Never on a control or inside a tool, where a triple click selects or presses something.
 */
export function startsOnNotch(open: boolean, onHeader: boolean, interactive: boolean): boolean {
  return !interactive && (!open || onHeader);
}

/**
 * Whether a click toggles focus mode: only with its switch on (display.focusClicks), only in a series that began on the notch, and only
 * on its third click, whatever lies under it by then (on the bottom edge the opening panel puts the dock there). A fourth does nothing.
 */
export function togglesFocus(clicks: number, enabled: boolean, onNotch: boolean): boolean {
  return enabled && onNotch && clicks === FOCUS_CLICKS;
}

/** How the notch opens on hover while a full-screen app (such as a game) is in front (#213). */
export type FullscreenOpen = "normal" | "hold" | "click";

/** Default and allowed range (ms) for holding the pointer on the notch in full screen (#213). */
export const FULLSCREEN_HOLD_MS = 1500;
export const FULLSCREEN_HOLD_MIN = 500;
export const FULLSCREEN_HOLD_MAX = 3000;
export const FULLSCREEN_HOLD_STEP = 100;

/** Normalizes a saved `fullscreenOpen` setting, migrating the earlier boolean `fullscreenClick`. */
export function normalizeFullscreenOpen(saved: unknown, legacyClick?: unknown): FullscreenOpen {
  if (saved === "hold" || saved === "click" || saved === "normal") return saved;
  return legacyClick === true ? "click" : "normal";
}

/** Normalizes a saved `fullscreenHoldMs` value within [500, 3000] in 100 ms steps. */
export function normalizeFullscreenHoldMs(saved: unknown): number {
  if (typeof saved !== "number" || !Number.isFinite(saved)) return FULLSCREEN_HOLD_MS;
  const clamped = Math.min(FULLSCREEN_HOLD_MAX, Math.max(FULLSCREEN_HOLD_MIN, saved));
  return Math.round(clamped / FULLSCREEN_HOLD_STEP) * FULLSCREEN_HOLD_STEP;
}

/** Open on hover or only on click right now: with "click" in full screen, a full-screen app in front makes hovering only peek (#213). */
export function openModeNow(openMode: "hover" | "click", fullscreenOpen: FullscreenOpen, fullscreen: boolean): "hover" | "click" {
  return fullscreen && fullscreenOpen === "click" ? "click" : openMode;
}

/** Whether full-screen hover-hold is active right now (shows the subtle top progress border while peeking, #213). */
export function isFullscreenHold(openMode: "hover" | "click", fullscreenOpen: FullscreenOpen, fullscreen: boolean): boolean {
  return openMode === "hover" && fullscreen && fullscreenOpen === "hold";
}

/** Hover delay right now: with "hold" in full screen, hovering must stay for at least `holdMs` before opening (#213). */
export function hoverDelayNow(delayMs: number, fullscreenOpen: FullscreenOpen, fullscreen: boolean, holdMs = FULLSCREEN_HOLD_MS): number {
  return fullscreen && fullscreenOpen === "hold" ? Math.max(delayMs, holdMs) : delayMs;
}

/** Whether a click opens the notch: not when it is open already, and in focus mode only on a card, whose click opens the notch and so ends focus mode. */
export function clickOpens(open: boolean, focus: boolean, cardShown: boolean): boolean {
  return !open && (!focus || cardShown);
}

/** In focus mode the closed shape stays the line: with the line look, and with the half transparent one over the idle line, unless a card needs the notch — the recognition card breaks the line look too, or it would be clipped into the strip. */
export function focusLine(look: "dim" | "line", idleIsLine: boolean, cardShown: boolean): boolean {
  return !cardShown && (look === "line" || idleIsLine);
}
