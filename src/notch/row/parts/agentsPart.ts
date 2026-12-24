// What the closed row's agents part shows: the one session that most wants the user, in the panel's words. Pure.

import { displaySessions, type AgentSession, type Phase, type Waits } from "../../../features/agents/sessions.ts";

/** The phases worth a place in the closed row, most urgent first. Done, stopped and unknown stay in the panel. */
const SHOWN: readonly Phase[] = ["waiting", "failed", "working", "idle"];

export interface AgentsPartState {
  phase: Phase;
  /** The session the part names: Muse's row is its source, a Claude Code row its session title. */
  title: string;
  /** How many sessions share that phase, this one included. */
  count: number;
}

/**
 * The part's state, or null when nothing is worth showing (no sessions, or only finished ones). A wait past ten
 * minutes counts as idle here as in the panel, so an ignored choice card does not hold the row orange.
 */
export function agentsPartState(sessions: readonly AgentSession[], waits: Waits, now: number): AgentsPartState | null {
  const shown = displaySessions(sessions, waits, now);
  for (const phase of SHOWN) {
    const inPhase = shown.filter((s) => s.phase === phase);
    if (inPhase.length) return { phase, title: inPhase[0].title, count: inPhase.length };
  }
  return null;
}
