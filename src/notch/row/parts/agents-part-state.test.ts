import { test } from "node:test";
import assert from "node:assert/strict";
import { agentsPartState } from "./agents-part-state.ts";
import { WAIT_DOWNGRADE_MS, type AgentSession, type Phase } from "../../../features/agents/sessions.ts";

const NOW = Date.UTC(2026, 11, 25, 0, 37, 15);

const row = (key: string, title: string, phase: Phase): AgentSession => ({
  key,
  provider: key === "muse" ? "muse" : "claude",
  title,
  cwd: "",
  kind: "",
  startedAt: null,
  sessionId: null,
  state: null,
  status: null,
  waitingFor: null,
  detail: null,
  phase,
});

test("the most urgent phase wins, waiting over working over idle", () => {
  const sessions = [row("muse", "Muse", "idle"), row("a", "Fix the spring", "working"), row("b", "Update deps", "waiting")];
  assert.deepEqual(agentsPartState(sessions, new Map(), NOW), { phase: "waiting", title: "Update deps", count: 1 });
  assert.equal(agentsPartState(sessions.slice(0, 2), new Map(), NOW)?.phase, "working");
  assert.deepEqual(agentsPartState([row("muse", "Muse", "idle")], new Map(), NOW), { phase: "idle", title: "Muse", count: 1 });
});

test("sessions sharing the top phase are counted", () => {
  const sessions = [row("muse", "Muse", "waiting"), row("a", "Fix the spring", "waiting"), row("b", "Docs", "idle")];
  assert.equal(agentsPartState(sessions, new Map(), NOW)?.count, 2);
});

test("finished or unknown sessions alone show nothing", () => {
  assert.equal(agentsPartState([], new Map(), NOW), null);
  assert.equal(agentsPartState([row("a", "Notes", "done"), row("b", "Old", "stopped"), row("c", "New", "other")], new Map(), NOW), null);
});

test("a wait past ten minutes no longer holds the row", () => {
  const sessions = [row("muse", "Muse", "waiting"), row("a", "Fix the spring", "working")];
  const waits = new Map([["muse", { since: NOW - WAIT_DOWNGRADE_MS, seen: NOW }]]);
  assert.deepEqual(agentsPartState(sessions, waits, NOW), { phase: "working", title: "Fix the spring", count: 1 });
  assert.equal(agentsPartState([sessions[0]], waits, NOW)?.phase, "idle");
});
