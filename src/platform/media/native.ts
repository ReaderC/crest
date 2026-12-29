import { isNotchWindow, isTaskbarWindow } from "../../lib/windowKind";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { accentFrom } from "../../lib/accent";
import { isMac } from "../native";
import type { MediaSource, NowPlaying, RepeatMode, SourceInfo } from "./types";

/** Shape of the data from Rust (src-tauri/src/media.rs). */
interface NativeNowPlaying {
  title: string;
  artist: string;
  artwork: string | null;
  isPlaying: boolean;
  position: number;
  duration: number;
  canSeek: boolean;
  appId: string;
  shuffle: boolean | null;
  repeat: RepeatMode | null;
  sources: { appId: string; isPlaying: boolean }[];
  /** The cover is left out because it is the one of the previous event. */
  artworkSame?: boolean;
}

function livePositionOf(np: NowPlaying): number {
  return np.isPlaying ? np.position + (performance.now() - np.updatedAt) / 1000 : np.position;
}

export function createNativeMedia(): MediaSource {
  let state: NowPlaying | null = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());
  // Ignore Rust's old positions briefly after a seek, otherwise the bar jumps back.
  let seekGuardUntil = 0;
  // A new track often arrives without a cover (GSMTC sends it ~0.5 s later): keep the
  // old one meanwhile instead of flashing the note icon.
  let artHoldUntil = 0;
  let artHoldTimer: number | undefined;
  const ART_HOLD_MS = 1500;

  let lastRaw: NativeNowPlaying | null = null;

  const apply = (np: NativeNowPlaying | null) => {
    if (np?.artworkSame) {
      // Nothing to take the cover from yet (an event before the first answer): ask for the whole state.
      if (!lastRaw) return void invoke<NativeNowPlaying | null>("media_get").then(apply);
      np = { ...np, artwork: lastRaw.artwork, artworkSame: false };
    }
    lastRaw = np;
    if (np && state && performance.now() < seekGuardUntil && np.title === state.title) {
      np = { ...np, position: livePositionOf(state) };
    }
    if (!np) {
      state = null;
      return notify();
    }
    if (!np.artwork && state?.artwork) {
      if (np.title !== state.title) {
        artHoldUntil = performance.now() + ART_HOLD_MS;
        const raw = np;
        window.clearTimeout(artHoldTimer);
        // Nothing newer (including a cover) by then → take the state without a cover.
        artHoldTimer = window.setTimeout(() => lastRaw === raw && apply(raw), ART_HOLD_MS + 50);
      }
      if (performance.now() < artHoldUntil) np = { ...np, artwork: state.artwork };
    }
    // Keep the accent of the previous cover until the new one is computed, no flash.
    const sameArtwork = state?.artwork === np.artwork;
    state = { ...np, accent: sameArtwork && state ? state.accent : "#ffffff", updatedAt: performance.now() };
    notify();
    if (!sameArtwork) {
      void accentFrom(np.artwork).then((accent) => {
        if (state && state.artwork === np.artwork) {
          state = { ...state, accent };
          notify();
        }
      });
    }
  };

  // The notch and the bar, whose panel shows Now playing, follow the playing song from Rust (and work out its colours); the controls
  // below work from any window.
  if (isNotchWindow || isTaskbarWindow) {
    void invoke<NativeNowPlaying | null>("media_get").then(apply);
    void listen<NativeNowPlaying | null>("media://update", (e) => apply(e.payload));
  }

  // React immediately instead of waiting for GSMTC (~400 ms); Rust corrects afterwards.
  const optimistic = (patch: Partial<NowPlaying>) => {
    if (!state) return;
    state = { ...state, ...patch, updatedAt: performance.now() };
    notify();
  };
  // Rust only emits on changes. If the app ignored the command, nothing changes there
  // and the optimistic state would stick, so take Rust's state again shortly after.
  let resyncTimer: number | undefined;
  const resync = () => {
    window.clearTimeout(resyncTimer);
    resyncTimer = window.setTimeout(() => void invoke<NativeNowPlaying | null>("media_get").then(apply), 1500);
  };
  const control = (action: string, position?: number, on?: boolean) => {
    // Refused, as with nothing playing: the state read again says so, and it is no crash for the log (startCrashLog).
    void invoke("media_control", { action, position, on }).catch(() => {}).finally(resync);
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    toggle() {
      if (state) {
        const elapsed = state.isPlaying ? (performance.now() - state.updatedAt) / 1000 : 0;
        optimistic({ isPlaying: !state.isPlaying, position: state.position + elapsed });
      }
      control("toggle");
    },
    next: () => control("next"),
    previous: () => control("previous"),
    seek(position) {
      seekGuardUntil = performance.now() + 1200;
      optimistic({ position });
      control("seek", position);
    },
    openSource: () => invoke<boolean>("media_open_source").catch(() => false),
    toggleShuffle() {
      // The target as shown, so a second click before Rust answers doesn't flip it back.
      const on = !state?.shuffle;
      if (state?.shuffle != null) optimistic({ shuffle: on });
      control("shuffle", undefined, on);
    },
    cycleRepeat() {
      // Spotify on a Mac has repeat on or off, no single track.
      const twoStates = isMac && state?.appId === "Spotify";
      if (state?.repeat) optimistic({ repeat: state.repeat === "none" ? "list" : state.repeat === "list" && !twoStates ? "track" : "none" });
      control("repeat");
    },
    pin: (appId) => void invoke("media_pin", { appId }),
    // A plain switch in Rust, so only the notch turns it, also for a bar's lyrics (lyrics.ts): another window turning it off would
    // stop the refresh under the notch's lyrics.
    lyricsShown: (on) => void (isNotchWindow && invoke("media_lyrics", { on })),
    sources: () => invoke<SourceInfo[]>("media_sources").catch(() => []),
  };
}
