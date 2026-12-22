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

/** Poll FPS once a second while mounted and `active` (the readings in the closed row during gaming). */
export function useFpsPolling(active = true) {
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const load = () => void fetchFps().then((r) => alive && fps.set({ value: r.fps, error: r.error })).catch(() => {});
    load();
    const id = setInterval(load, 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [active]);
}
