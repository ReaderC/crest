import { useEffect } from "react";
import { createStore } from "../../lib/store";
import { barParts, rowVisible } from "../../notch/row/visibility";
import { windowShell } from "../../platform/services";
import { settings } from "../../settings/store";
import { fetchAgentsText, fetchMuseText } from "./api";
import { parseMuse } from "./muse";
import { parseAgents, sortSessions, trackWaits, type AgentSession, type Waits } from "./sessions";

/** The next Claude Code reading starts this long after the last one ended, so two never overlap. The CLI is a process
 * start each time, so it keeps the panel's old rhythm even while the closed row shows the part. */
const POLL_MS = 10_000;
/** Muse is one small file read, so its row can keep up with the app: approval cards show within a couple of seconds. */
const MUSE_POLL_MS = 2_000;
/** With these there is nothing to read until something changes on the PC; the refresh button tries again. */
const GIVE_UP = new Set(["not-found", "too-old"]);

export type AgentsError = "not-found" | "too-old" | "invalid" | "timeout" | "too-big" | "failed";

export interface AgentsState {
  /** Claude Code's sessions and Muse's row merged, in show order, waits not yet downgraded (displaySessions). */
  sessions: AgentSession[];
  /** Entries of the Claude Code list that were no sessions or past the cap. */
  skipped: number;
  waits: Waits;
  /** Set after a failed Claude Code reading. Its last sessions stay (marked as old by the page) unless the CLI is
   * missing or too old. Muse never sets this: no row is its only failure. */
  error: AgentsError | null;
  loading: boolean;
  /** When the last good reading of either source came (ms). */
  updatedAt: number | null;
}

export const agents = createStore<AgentsState>({ sessions: [], skipped: 0, waits: new Map(), error: null, loading: false, updatedAt: null });

/** The two sources as last read; the store holds them merged. */
let claudeSessions: AgentSession[] = [];
let museRow: AgentSession | null = null;

function publish(now: number) {
  const sessions = sortSessions(museRow ? [...claudeSessions, museRow] : claudeSessions);
  agents.set((s) => ({ ...s, sessions, waits: trackWaits(s.waits, sessions, now), updatedAt: now }));
}

const KNOWN = new Set<string>(["not-found", "too-old", "invalid", "timeout", "too-big", "failed"]);

let claudeInFlight: Promise<void> | null = null;
let claudeGaveUp = false;

async function loadClaude(): Promise<void> {
  try {
    const parsed = parseAgents(await fetchAgentsText());
    if (parsed.ok) {
      claudeSessions = parsed.sessions;
      agents.set((s) => ({ ...s, skipped: parsed.skipped, error: null, loading: false }));
      publish(Date.now());
    } else failClaude(parsed.reason);
  } catch (e) {
    const code = String(e);
    // A reading refused because another one was still running: that one answers.
    if (code === "busy") agents.set((s) => ({ ...s, loading: false }));
    else failClaude(KNOWN.has(code) ? (code as AgentsError) : "failed");
  }
}

function failClaude(error: AgentsError) {
  const gone = GIVE_UP.has(error);
  claudeGaveUp = gone;
  if (gone) claudeSessions = [];
  agents.set((s) => ({ ...s, skipped: gone ? 0 : s.skipped, error, loading: false }));
  // The Muse row, if there is one, stays; without it the list is the old Claude Code one, marked old by the page.
  if (gone) publish(Date.now());
}

/** One Claude Code reading; asked again while one runs it joins that one. */
function refreshClaude(): Promise<void> {
  if (claudeInFlight) return claudeInFlight;
  agents.set((s) => ({ ...s, loading: true }));
  claudeInFlight = loadClaude().finally(() => {
    claudeInFlight = null;
  });
  return claudeInFlight;
}

let museInFlight = false;

async function loadMuse(): Promise<void> {
  if (museInFlight) return;
  museInFlight = true;
  try {
    museRow = parseMuse(await fetchMuseText(), Date.now());
  } catch {
    // No Muse to show. Not an error: most PCs have no Muse app, and the list is Claude Code's alone there.
    museRow = null;
  } finally {
    museInFlight = false;
  }
  publish(Date.now());
}

// ---------- When anything is read at all ----------

/** Mounted views: the tool is on screen, so the notch is open. */
let viewers = 0;
/** The window is hidden (the hide shortcut or an app rule) while the notch is still open on this tool. */
let hidden = false;
let claudeTimer: ReturnType<typeof setTimeout> | null = null;
let museTimer: ReturnType<typeof setInterval> | null = null;

/** The closed row's agents part is on and the row is on screen: the part keeps both sources read, like the rings do. */
const partOn = () => (settings.get().closed.parts.agents && rowVisible.get()) || barParts.get().includes("agents");
const active = () => (viewers > 0 && !hidden) || partOn();

function stopTimers() {
  if (claudeTimer) clearTimeout(claudeTimer);
  if (museTimer) clearInterval(museTimer);
  claudeTimer = null;
  museTimer = null;
}

function scheduleClaude() {
  if (!active() || claudeGaveUp || claudeTimer) return;
  claudeTimer = setTimeout(() => {
    claudeTimer = null;
    void pollClaude();
  }, POLL_MS);
}

async function pollClaude() {
  if (!active() || claudeGaveUp) return;
  await refreshClaude();
  scheduleClaude();
}

/** Starts or stops the readings to match what is on screen. Called on every change of that, and once at start. */
function apply() {
  if (!active()) return stopTimers();
  if (!museTimer) {
    void loadMuse();
    museTimer = setInterval(() => void loadMuse(), MUSE_POLL_MS);
  }
  if (!claudeTimer && !claudeInFlight && !claudeGaveUp) void pollClaude();
}

/** The closed row's part reads while it shows: settings and row visibility drive that, as with the usage rings. */
export function startAgentsPolling() {
  apply();
  settings.subscribe(apply);
  rowVisible.subscribe(apply);
  barParts.subscribe(apply);
}

/** The refresh button: read both now, and go on polling after a CLI that was missing has turned up. */
export function refreshAgentsNow() {
  claudeGaveUp = false;
  if (claudeTimer) clearTimeout(claudeTimer);
  claudeTimer = null;
  void loadMuse();
  void pollClaude();
}

/** For the Agents view: it reads while mounted (the notch is open on this tool), never otherwise. */
export function useAgentsViewer() {
  useEffect(() => {
    // Opening the tool is a fresh look: a CLI installed since the last one is found without the refresh button.
    if (viewers++ === 0) claudeGaveUp = false;
    apply();
    const off = windowShell.onHidden((h) => {
      hidden = h;
      apply();
    });
    return () => {
      off();
      viewers--;
      apply();
    };
  }, []);
}
