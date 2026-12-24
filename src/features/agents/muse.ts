// The Muse desktop app as one Agents row, from the status fields Rust picks out of its run.json
// (src-tauri/src/muse.rs). Pure, so tests can run it. Muse has no sessions to list and no title to show: it has one
// global state, so the row is called Muse and says what that state is. Anything unexpected — no app, an old
// heartbeat, a shape this code does not know — is no row at all, never an error in the list.

import type { AgentSession, Phase } from "./sessions";

/** The heartbeat is older than this: the app is gone (or hung), whatever the file last said. */
export const MUSE_STALE_MS = 120_000;

// Control characters, and the ones that reverse the direction of what follows (as in sessions.ts).
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(CONTROL, "").trim();
  return s ? s.slice(0, max) : null;
}

/** agent_activity in the list's words. `responding` is the final answer being written: still working.
 * `waiting_for_*` (a subagent, a browser task) is work still in flight, not the user being needed. */
function phaseOf(activity: string): Phase {
  if (activity.startsWith("waiting_for_")) return "working";
  switch (activity) {
    case "needs_approval":
      return "waiting";
    case "working":
    case "responding":
      return "working";
    case "idle":
      return "idle";
    default:
      return "other";
  }
}

/** alive_at as epoch ms, however Muse wrote it: a number in seconds or milliseconds, or an ISO time. */
function aliveMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v > 1e12 ? v : v * 1000;
  if (typeof v === "string") {
    const at = Date.parse(v);
    return Number.isFinite(at) ? at : null;
  }
  return null;
}

/**
 * The Muse row from the text Rust returned, or null when there is nothing to show: not running, a heartbeat gone
 * stale, or no activity this code knows how to read. An activity value it does not know is kept and shown neutrally,
 * like a newer Claude Code's (sessions.ts).
 */
export function parseMuse(raw: string, now: number): AgentSession | null {
  let data: unknown;
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const root = data as Record<string, unknown>;
  if (root.phase !== "running") return null;
  const alive = aliveMs(root.alive_at);
  // A heartbeat from the future is a clock that moved, not a live app to trust longer than the stale window.
  if (alive === null || now - alive > MUSE_STALE_MS || alive - now > MUSE_STALE_MS) return null;
  const context = typeof root.context === "object" && root.context !== null && !Array.isArray(root.context) ? (root.context as Record<string, unknown>) : null;
  const activity = text(context?.agent_activity, 40);
  if (!activity) return null;
  const phase = phaseOf(activity);
  const command = text(context?.last_node_command, 60);
  return {
    key: "muse",
    provider: "muse",
    title: "Muse",
    cwd: "",
    kind: "desktop",
    // launched_at would be the app's runtime, not a session's; showing it as one would mislead, so no time at all.
    startedAt: null,
    sessionId: null,
    state: activity,
    status: null,
    // The approval is what it waits for, as with Claude Code's "permission prompt"; the command names it exactly.
    waitingFor: phase === "waiting" ? "permission prompt" : null,
    detail: phase === "waiting" || phase === "working" ? command : null,
    phase,
  };
}
