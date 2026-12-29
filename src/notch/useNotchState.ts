import { isNotchWindow } from "../lib/windowKind";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createStore } from "../lib/store";
import { keyboardFocus, setPinned } from "../platform/native";
import { hoverDelayMs, settings } from "../settings/store";
import { closeDelayMs } from "../features/window/model";
import { fullscreen } from "../features/system/gaming";
import { hoverDelayNow, isFullscreenHold, openModeNow } from "./focusRules";
import { canClearVisitHoldOnLeave, canClearVisitHoldOnVisit } from "./visitHold";

export type NotchStatus = "closed" | "peek" | "open";

/** Grace period on leave, so slipping off briefly doesn't close it (the close delay in the settings). */
const closeDelay = () => closeDelayMs[settings.get().behavior.closeDelay];

/*
 * "Hold": while dragging (seeking, drag and drop) the notch stays open and
 * clickable even if the cursor leaves briefly. A counter, so several places
 * can hold at once.
 */
const holds = createStore(0);

export function holdOpen(on: boolean) {
  holds.set((n) => Math.max(0, n + (on ? 1 : -1)));
  // The hit-test pin belongs to the notch: a picker in the settings window holds nothing there.
  if (isNotchWindow) setPinned(holds.get() > 0);
}

/** Whether something holds the notch open; in a bar's window its panel stays open meanwhile as the window loses the focus (BarPanel.tsx). */
export const held = () => holds.get() > 0;

/*
 * After work done away from the notch (a colour picked elsewhere on the screen) the result should stay in view, and
 * switching to a narrower or shorter tool (the dock, the wheel, a link in a tool) can leave the pointer outside the new
 * panel: the notch does not close on its own until the pointer has been over it again. A click elsewhere still closes
 * it. Moves while the panel is still resizing do not count, as the old, bigger panel is under the pointer then (#29).
 */
let awaitVisit = false;
let awaitFrom = 0;
export function stayUntilVisit() {
  awaitVisit = true;
  awaitFrom = performance.now();
}
/** The pointer moved over the notch. */
export function visited() {
  if (canClearVisitHoldOnVisit(awaitVisit, awaitFrom, performance.now())) awaitVisit = false;
}

/*
 * Pin (top right): the notch stays open even when the cursor leaves or another
 * app takes focus, e.g. to drag files from Explorer or copy a key from the
 * browser. Unlike `holdOpen`, the window stays click-through outside the notch.
 * Esc / the shortcut close and unpin it.
 */
export const pinned = createStore(false);
// With Behind on, a notch kept open goes back under the windows and the keyboard to the app in front, as when it closes. The end of the
// pin is told only as the notch closes (Notch.tsx): told here, one closing under the windows would first come out over them.
const backUnder = () => pinned.get() && settings.get().behavior.behind && keyboardFocus(false, true);
pinned.subscribe(backUnder);
// So does one kept open already as Behind is turned on.
let wasBehind = settings.get().behavior.behind;
settings.subscribe(() => {
  const { behind } = settings.get().behavior;
  if (behind !== wasBehind) {
    wasBehind = behind;
    backUnder();
  }
});

export function togglePin() {
  pinned.set((p) => !p);
}

/*
 * The pointer is on a button of a closed-notch notice (snooze, done, dismiss), or has just used one. Hovering
 * must not open the notch then, or the button would vanish before the click. Cleared when the pointer leaves.
 */
export const noticeHover = createStore(false);

/** The notch is open: the closed row and its notices (a break, say) are not on screen. */
export const notchOpen = createStore(false);

/**
 * Notch state machine:
 *
 *   closed ──hover──▶ peek ──hover held / click──▶ open
 *     ▲                 │                               │
 *     └────leave────┘◀──leave (grace) / Esc / click outside
 *
 *   Shortcut: closed ⇄ open directly, no peek and no delay.
 *   While typing, holding or pinned, leaving doesn't close.
 *
 *   close()   close on purpose (Esc, shortcut), also unpins.
 *   dismiss() close casually (click outside, focus loss), not when pinned.
 */
export function useNotchState(onOpening?: RefObject<(() => void) | null>) {
  const [status, setStatusState] = useState<NotchStatus>("closed");
  const [hold, setHold] = useState<{ ms: number; run: number } | null>(null);
  const statusRef = useRef<NotchStatus>("closed");
  const hovering = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const holdSeq = useRef(0);

  const setStatus = useCallback(
    (s: NotchStatus) => {
      const opening = s === "open" && statusRef.current !== "open";
      statusRef.current = s;
      // The tool it opens on is picked before the open panel's first render, in the same task, so that render already shows it.
      // Open first: a notice's hover open navigates as on the open notch, and an open() from there finds it open.
      if (opening) {
        notchOpen.set(true);
        onOpening?.current?.();
      }
      setStatusState(s);
      if (s !== "peek") setHold(null);
      if (notchOpen.get() !== (s === "open")) notchOpen.set(s === "open");
    },
    [onOpening],
  );

  const later = useCallback(
    (ms: number, s: NotchStatus) => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        if (s === "open" && statusRef.current === "peek" && noticeHover.get()) return;
        setStatus(s);
      }, ms);
    },
    [setStatus],
  );

  const open = useCallback(() => {
    window.clearTimeout(timer.current);
    setStatus("open");
  }, [setStatus]);

  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    awaitVisit = false;
    pinned.set(false);
    setStatus("closed");
  }, [setStatus]);

  const dismiss = useCallback(() => {
    // Held (dragging, Windows Hello dialog in front) counts like pinned.
    if (holds.get() > 0) return;
    // Kept open, one the tray or a tool's shortcut brought in front goes back under the windows.
    if (pinned.get()) return void backUnder();
    window.clearTimeout(timer.current);
    awaitVisit = false;
    setStatus("closed");
  }, [setStatus]);

  /** For the shortcut: open/close directly without peek. Returns the new state. */
  const toggle = useCallback((): NotchStatus => {
    if (statusRef.current === "open") {
      close();
      return "closed";
    }
    open();
    return "open";
  }, [open, close]);

  const onPointerEnter = useCallback(() => {
    hovering.current = true;
    visited();
    window.clearTimeout(timer.current);
    if (statusRef.current === "closed") {
      setStatus("peek");
      // "Click" mode, or "click" in full screen (#213): only nudge, open on click; "hold" in full screen waits `fullscreenHoldMs`.
      const s = settings.get();
      const fs = fullscreen.get();
      if (openModeNow(s.openMode, s.fullscreenOpen, fs) === "hover") {
        const delay = hoverDelayNow(hoverDelayMs[s.hoverDelay], s.fullscreenOpen, fs, s.fullscreenHoldMs);
        setHold(isFullscreenHold(s.openMode, s.fullscreenOpen, fs) ? { ms: delay, run: ++holdSeq.current } : null);
        later(delay, "open");
      } else {
        setHold(null);
      }
    }
  }, [setStatus, later]);

  /*
   * A press inside the panel proves the pointer is over it, even when no hover enter was
   * seen: a card's button (a recognition result handed to Translate) opens the panel under
   * a pointer already inside, and hover was off while the card showed. Without this, the
   * text field's focus hold ending on the press (clicking the language select) reads as
   * "hold ended, cursor outside" and closes the panel under the click.
   */
  const pointerInside = useCallback(() => {
    hovering.current = true;
    visited();
    window.clearTimeout(timer.current);
  }, []);

  const onPointerLeave = useCallback(() => {
    const wasHovering = hovering.current;
    hovering.current = false;
    noticeHover.set(false);
    window.clearTimeout(timer.current);
    if (canClearVisitHoldOnLeave(awaitVisit, awaitFrom, performance.now(), wasHovering)) awaitVisit = false;
    if (statusRef.current === "peek") setStatus("closed");
    else if (statusRef.current === "open" && mayAutoClose()) later(closeDelay(), "closed");
  }, [setStatus, later]);

  // Hold ended and the cursor is outside → handle the missed leave now.
  useEffect(
    () =>
      holds.subscribe(() => {
        if (!hovering.current && statusRef.current === "open" && mayAutoClose()) {
          later(closeDelay(), "closed");
        }
      }),
    [later],
  );

  // Off a notice button but still on the notch (peeking) → the hover delay starts again.
  useEffect(
    () =>
      noticeHover.subscribe(() => {
        const s = settings.get();
        const fs = fullscreen.get();
        if (!noticeHover.get() && hovering.current && statusRef.current === "peek" && openModeNow(s.openMode, s.fullscreenOpen, fs) === "hover") {
          const delay = hoverDelayNow(hoverDelayMs[s.hoverDelay], s.fullscreenOpen, fs, s.fullscreenHoldMs);
          setHold(isFullscreenHold(s.openMode, s.fullscreenOpen, fs) ? { ms: delay, run: ++holdSeq.current } : null);
          later(delay, "open");
        }
      }),
    [later],
  );

  // Unpinned and the cursor is outside → close now.
  useEffect(
    () =>
      pinned.subscribe(() => {
        if (!pinned.get() && !hovering.current && statusRef.current === "open" && mayAutoClose()) later(closeDelay(), "closed");
      }),
    [later],
  );

  // Esc closes directly.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(timer.current);
    };
  }, [close]);

  return { status, hold, open, close, dismiss, toggle, onPointerEnter, onPointerLeave, pointerInside };
}

function mayAutoClose(): boolean {
  return !pinned.get() && holds.get() === 0 && !awaitVisit && !isEditing();
}

function isEditing(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
}
