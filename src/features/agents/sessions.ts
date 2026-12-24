// Claude Code sessions from the text of `claude agents --json`: the parser, the order, the wait timer. Pure, so tests can run it.
// The fields are the documented ones (cwd, kind, startedAt, id, state, pid, status, waitingFor, sessionId, name); anything
// else is ignored, and a value this code does not know is kept as it came and shown neutrally.

/** How a row looks. `other`: a state or status of a newer Claude Code, shown with its own words. */
export type Phase = "waiting" | "failed" | "working" | "idle" | "done" | "stopped" | "other";

export interface AgentSession {
  /** Unique in the list; the session's UUID when it has one. */
  key: string;
  /** Where the row came from: a Claude Code session, or the Muse desktop app's one global state (muse.ts). */
  provider: "claude" | "muse";
  /** The session's name, else the last folder of its working folder; "" when there is neither. */
  title: string;
  cwd: string;
  /** "interactive" or "background"; a value this code does not know is kept. */
  kind: string;
  /** Unix ms. */
  startedAt: number | null;
  /** Only a real UUID: it goes into a command the user pastes into a terminal. */
  sessionId: string | null;
  state: string | null;
  status: string | null;
  waitingFor: string | null;
  /** A short extra for the row's second line (Muse: the command it last ran); null when there is none. */
  detail: string | null;
  phase: Phase;
  /** Set by displaySessions: waiting so long that the row shows as idle (see WAIT_DOWNGRADE_MS). */
  downgraded?: boolean;
}

export type ParseResult = { ok: true; sessions: AgentSession[]; skipped: number } | { ok: false; reason: "too-old" | "invalid" };

/** More than this is cut: the list only has to stay drawable. */
export const MAX_SESSIONS = 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Control characters, and the ones that reverse the direction of what follows (a name could swap its own letters).
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A short text from the CLI, or null: no control or direction characters, trimmed, cut at `max`. */
function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(CONTROL, "").trim();
  return s ? s.slice(0, max) : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** "C:\Users\me\app" → "app", "/" → "/". */
export function lastFolder(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : cwd;
}

/**
 * What a row shows. The live `status` (busy, waiting, idle) outranks a background session's `state`, which can lag a turn
 * behind; failed and stopped are ends and win. `blocked` and `waiting` both mean the session needs the user.
 */
export function phaseOf(state: string | null, status: string | null): Phase {
  if (state === "failed") return "failed";
  if (state === "stopped") return "stopped";
  if (status === "waiting" || state === "blocked") return "waiting";
  if (status === "busy" || state === "working") return "working";
  if (state === "done") return "done";
  if (status === "idle") return "idle";
  return "other";
}

const RANK: Record<Phase, number> = { waiting: 0, failed: 1, working: 2, idle: 3, done: 4, stopped: 5, other: 6 };

function compare(a: AgentSession, b: AgentSession): number {
  return RANK[a.phase] - RANK[b.phase] || (b.startedAt ?? -Infinity) - (a.startedAt ?? -Infinity) || a.title.localeCompare(b.title);
}

/**
 * The sessions in the order to show them: the ones waiting for the user first, then failed, working, idle, done, stopped,
 * unknown; within a group the newest first. Entries that are no objects are skipped (counted in `skipped`).
 * "too-old": the text is no JSON at all, which is what a Claude Code without `agents --json` prints (a count and its subagents).
 */
export function parseAgents(raw: string): ParseResult {
  const s = raw.replace(/^\uFEFF/, "").trim();
  if (!s) return { ok: false, reason: "invalid" };
  if (!/^[[{]/.test(s)) return { ok: false, reason: "too-old" };
  let data: unknown;
  try {
    data = JSON.parse(s);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (!Array.isArray(data)) return { ok: false, reason: "invalid" };

  const taken = new Set<string>();
  const sessions: AgentSession[] = [];
  let skipped = 0;
  for (const row of data.slice(0, MAX_SESSIONS) as unknown[]) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      skipped++;
      continue;
    }
    const r = row as Record<string, unknown>;
    const cwd = text(r.cwd, 300) ?? "";
    const id = text(r.id, 64);
    const pid = num(r.pid);
    const sessionId = text(r.sessionId, 64);
    const state = text(r.state, 40);
    const status = text(r.status, 40);
    let key = sessionId ?? (id ? `bg:${id}` : pid !== null ? `pid:${pid}` : `row:${sessions.length}`);
    for (let n = 2; taken.has(key); n++) key = `${sessionId ?? id ?? pid ?? "row"}#${n}`;
    taken.add(key);
    const startedAt = num(r.startedAt);
    sessions.push({
      key,
      provider: "claude",
      title: text(r.name, 120) ?? (cwd ? lastFolder(cwd) : ""),
      cwd,
      kind: text(r.kind, 40) ?? "",
      startedAt: startedAt !== null && startedAt > 0 ? startedAt : null,
      sessionId: sessionId && UUID.test(sessionId) ? sessionId : null,
      state,
      status,
      waitingFor: text(r.waitingFor, 60),
      detail: null,
      phase: phaseOf(state, status),
    });
  }
  skipped += Math.max(0, data.length - MAX_SESSIONS);
  return { ok: true, sessions: sortSessions(sessions), skipped };
}

/** The sessions in the order to show them (see parseAgents), for merging the two sources in the store. */
export function sortSessions(sessions: readonly AgentSession[]): AgentSession[] {
  return [...sessions].sort(compare);
}

/** What the user pastes into a terminal to pick the session up again. */
export function resumeCommand(sessionId: string): string {
  return `claude --resume ${sessionId}`;
}

// ---------- How long it has been waiting ----------

// The JSON says nothing about when a session began to wait, so it is counted from when Crest first saw it waiting.

/** Two sightings further apart than this are not one wait: the notch was closed in between, the session may have worked meanwhile. */
export const WAIT_GAP_MS = 20_000;

export type Waits = ReadonlyMap<string, { since: number; seen: number }>;

/** The waits after a new reading: a session still waiting keeps its start, one that is not waiting any more is forgotten. */
export function trackWaits(prev: Waits, sessions: readonly AgentSession[], now: number): Waits {
  const next = new Map<string, { since: number; seen: number }>();
  for (const s of sessions) {
    if (s.phase !== "waiting") continue;
    const before = prev.get(s.key);
    next.set(s.key, { since: before && now - before.seen <= WAIT_GAP_MS ? before.since : now, seen: now });
  }
  return next;
}

/** How long Crest has seen the session waiting, in ms (0: not waiting, or only just seen). */
export function waitedMs(waits: Waits, key: string, now: number): number {
  const w = waits.get(key);
  return w ? Math.max(0, now - w.since) : 0;
}

/** Whole days, hours and minutes of a span (negative counts as none). */
export function spanParts(ms: number): { d: number; h: number; m: number } {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  return { d: Math.floor(min / 1440), h: Math.floor((min % 1440) / 60), m: min % 60 };
}

/**
 * A wait longer than this stops asking for attention: the row and the closed-notch part show idle instead of waiting.
 * Muse counts an unanswered choice card as needing approval, and one the user means to ignore would otherwise keep
 * the notch orange for good; a real approval is answered long before this. The wait itself keeps counting (the panel
 * still names it), and any change of state ends the downgrade with the wait.
 */
export const WAIT_DOWNGRADE_MS = 10 * 60_000;

/** The sessions as shown: a wait past WAIT_DOWNGRADE_MS reads as idle, marked downgraded; everything else as it came. */
export function displaySessions(sessions: readonly AgentSession[], waits: Waits, now: number): AgentSession[] {
  return sortSessions(sessions.map((s) => (s.phase === "waiting" && waitedMs(waits, s.key, now) >= WAIT_DOWNGRADE_MS ? { ...s, phase: "idle" as Phase, downgraded: true } : s)));
}
