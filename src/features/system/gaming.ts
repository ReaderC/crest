import { useEffect } from "react";
import { createStore } from "../../lib/store";
import { display, fetchFps } from "../../platform/services";
import { settings } from "../../settings/store";
import { gamingKeepsVisible, gamingLive, normalizeGamingMonitor, type GamingMonitor } from "./gamingRules";

export { gamingKeepsVisible, gamingLive, normalizeGamingMonitor, type GamingMonitor };

/** Fullscreen app on the notch's monitor (from display.rs). */
export const fullscreen = createStore(false);
/** Fullscreen app on any monitor (from display.rs). */
export const fullscreenAny = createStore(false);

export function startGamingWatch() {
  display.onFullscreen((on) => fullscreen.set(on));
  display.onFullscreenAny((on) => fullscreenAny.set(on));
  // Crest may start under a fullscreen app, whose event came before the listener.
  void display.fullscreen().then((on) => on && fullscreen.set(on));
  void display.fullscreenAny().then((on) => on && fullscreenAny.set(on));
}

/** Is the closed notch showing FPS and load right now? */
export function useGamingLive(): boolean {
  const mode = settings.use((s) => s.gaming.mode);
  const target = settings.use((s) => (s.display.monitorMode === "all" ? "fullscreen" : s.gaming.monitor));
  return gamingLive(mode, fullscreen.use(), target, fullscreenAny.use());
}

export const fps = createStore<{ value: number | null; error: string | null }>({ value: null, error: null });

/**
 * Poll FPS once a second while mounted and `active` (the readings in the closed row during gaming). `settle` is for the settings, which
 * only show whether counting works, while every poll keeps the trace session running: it stops at the second answer, as the first one
 * starts the session and still has the last attempt's error (fps.rs), and asks again when the window gets the focus or `again` changes.
 */
export function useFpsPolling(active = true, settle = false, again?: unknown) {
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let stop = () => {};
    const start = () => {
      stop();
      let answers = 0;
      const load = () =>
        void fetchFps()
          .then((r) => {
            if (!alive) return;
            fps.set({ value: r.fps, error: r.error });
            if (settle && ++answers === 2) window.clearInterval(id);
          })
          .catch(() => {});
      const id = window.setInterval(load, 1000);
      stop = () => window.clearInterval(id);
      load();
    };
    start();
    if (settle) window.addEventListener("focus", start);
    return () => {
      alive = false;
      stop();
      window.removeEventListener("focus", start);
    };
  }, [active, settle, again]);
}
