import { test } from "node:test";
import assert from "node:assert/strict";
import { MUSE_STALE_MS, parseMuse } from "./muse.ts";
import { WAIT_DOWNGRADE_MS, displaySessions, trackWaits, type AgentSession } from "./sessions.ts";

const NOW = Date.UTC(2026, 11, 25, 0, 37, 15);
const MIN = 60_000;

const status = (activity: unknown, extra: Record<string, unknown> = {}, context: Record<string, unknown> = {}) =>
  JSON.stringify({ phase: "running", alive_at: NOW - 2_000, ...extra, context: { agent_activity: activity, last_node_command: "files.write", last_node_command_ended_at: null, ...context } });

test("the four activities become the list's phases, the command riding along", () => {
  const waiting = parseMuse(status("needs_approval"), NOW)!;
  assert.equal(waiting.phase, "waiting");
  assert.equal(waiting.provider, "muse");
  assert.equal(waiting.title, "Muse");
  assert.equal(waiting.waitingFor, "permission prompt");
  assert.equal(waiting.detail, "files.write");
  assert.equal(waiting.sessionId, null);
  assert.equal(waiting.startedAt, null);
  assert.equal(parseMuse(status("working"), NOW)?.phase, "working");
  assert.equal(parseMuse(status("working"), NOW)?.detail, "files.write");
  assert.equal(parseMuse(status("responding"), NOW)?.phase, "working");
  // Waiting on a subagent is work in flight, not the user being needed.
  assert.equal(parseMuse(status("waiting_for_subagent"), NOW)?.phase, "working");
  const idle = parseMuse(status("idle"), NOW)!;
  assert.equal(idle.phase, "idle");
  // Idle names no command: the last one is over, and saying it would read as current work.
  assert.equal(idle.detail, null);
  assert.equal(idle.waitingFor, null);
});

test("an activity this code does not know is kept and shown neutrally", () => {
  const row = parseMuse(status("dreaming"), NOW)!;
  assert.equal(row.phase, "other");
  assert.equal(row.state, "dreaming");
});

test("no row when the app is not running, the heartbeat is stale, or the shape is wrong", () => {
  assert.equal(parseMuse(status("idle", { phase: "stopped" }), NOW), null);
  assert.equal(parseMuse(status("idle", { phase: null }), NOW), null);
  assert.equal(parseMuse(status("idle", { alive_at: NOW - MUSE_STALE_MS - 1 }), NOW), null);
  assert.equal(parseMuse(status("idle", { alive_at: NOW + MUSE_STALE_MS + 1 }), NOW), null);
  assert.equal(parseMuse(status("idle", { alive_at: "soon" }), NOW), null);
  assert.equal(parseMuse(status(null), NOW), null);
  assert.equal(parseMuse("not json", NOW), null);
  assert.equal(parseMuse("[]", NOW), null);
  assert.equal(parseMuse(JSON.stringify({ phase: "running", alive_at: NOW }), NOW), null);
});

test("alive_at counts in seconds, milliseconds and as an ISO time", () => {
  assert.ok(parseMuse(status("idle", { alive_at: (NOW - 2_000) / 1000 }), NOW));
  assert.ok(parseMuse(status("idle", { alive_at: new Date(NOW - 2_000).toISOString() }), NOW));
  assert.equal(parseMuse(status("idle", { alive_at: new Date(NOW - MUSE_STALE_MS - MIN).toISOString() }), NOW), null);
});

test("a wait past ten minutes shows as idle, and leaving waiting ends it", () => {
  const waiting = parseMuse(status("needs_approval"), NOW)!;
  const other: AgentSession = { ...waiting, key: "x", provider: "claude", title: "Fix the spring", phase: "working", waitingFor: null };
  // Seen waiting since NOW, read every few seconds since (trackWaits keeps the start; a gap would restart it).
  const waitsAt = (now: number) => new Map([["muse", { since: NOW, seen: now }]]);
  assert.equal(displaySessions([waiting, other], waitsAt(NOW + 9 * MIN), NOW + 9 * MIN)[0].phase, "waiting");
  const shown = displaySessions([waiting, other], waitsAt(NOW + WAIT_DOWNGRADE_MS), NOW + WAIT_DOWNGRADE_MS);
  const muse = shown.find((s) => s.key === "muse")!;
  assert.equal(muse.phase, "idle");
  assert.equal(muse.downgraded, true);
  // The working session outranks the downgraded one again.
  assert.equal(shown[0].key, "x");
  // Working again: the wait is forgotten, and the next wait starts from zero.
  const working = parseMuse(status("working"), NOW)!;
  const cleared = trackWaits(waitsAt(NOW + WAIT_DOWNGRADE_MS), [working], NOW + WAIT_DOWNGRADE_MS + MIN);
  assert.equal(cleared.size, 0);
  const again = trackWaits(cleared, [waiting], NOW + WAIT_DOWNGRADE_MS + 2 * MIN);
  assert.equal(displaySessions([waiting], again, NOW + WAIT_DOWNGRADE_MS + 2 * MIN)[0].phase, "waiting");
});
