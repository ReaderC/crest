import { createStore } from "../../lib/store";
import { capture, type FoundLine } from "../../platform/services";
import { presentingNow } from "../privacy/store";

export type FindState = { phase: "idle" | "reading" | "ready" | "error"; lines: FoundLine[]; error: string | null };

/** What the screens said, in memory only and only while the Find page is open (FindView clears it). */
export const found = createStore<FindState>({ phase: "idle", lines: [], error: null });

let run = 0;
/**
 * The scan already running, if any. Opening the page asks for a scan, and in
 * development StrictMode runs that effect, its cleanup, and the effect again: the
 * second ask must attach to the scan the first one started, not start another —
 * Rust reads one scan at a time and would turn the second away as busy, while the
 * first one's result was discarded as superseded, so the page showed an error
 * without ever waiting. The same attach covers closing and reopening the page
 * while a scan is still running.
 */
let pending: Promise<FoundLine[]> | null = null;

/** Reads every screen again; an older read that finishes late is ignored. */
export function scanScreens() {
  const id = ++run;
  // Other screens may not be the shared ones, so presentation mode reads nothing.
  if (presentingNow()) return found.set({ phase: "error", lines: [], error: "presenting" });
  found.set({ phase: "reading", lines: [], error: null });
  if (!pending) {
    const scan = capture.findScan();
    pending = scan;
    const settle = () => {
      if (pending === scan) pending = null;
    };
    scan.then(settle, settle);
  }
  pending
    .then((lines) => id === run && found.set({ phase: "ready", lines, error: null }))
    .catch((e) => id === run && found.set({ phase: "error", lines: [], error: String(e) }));
}

export function forgetScreens() {
  run++;
  found.set({ phase: "idle", lines: [], error: null });
  // The pending scan is left running: it cannot be cancelled, and reopening the
  // page attaches to it instead of asking Rust for a second scan it would refuse.
}
