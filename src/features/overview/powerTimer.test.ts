import { test } from "node:test";
import assert from "node:assert/strict";
import { POWER_TIMER_FINAL_S, POWER_TIMER_GAP_MS, POWER_TIMER_STALE_MS, defaultTimeValue, powerTimerAfterGap, powerTimerFraction, powerTimerLeft, powerTimerState, powerTimerWarning, scheduleAfter, scheduleAt } from "./powerTimer.ts";

test("scheduleAfter: valid delays and out-of-range rejection", () => {
  const now = new Date(2026, 11, 17, 22, 0, 0, 0).getTime();
  assert.deepEqual(scheduleAfter("shutdown", 30, now), { action: "shutdown", startedAt: now, endsAt: now + 30 * 60_000 });
  assert.deepEqual(scheduleAfter("sleep", 120, now), { action: "sleep", startedAt: now, endsAt: now + 120 * 60_000 });
  assert.equal(scheduleAfter("shutdown", 0, now), null);
  assert.equal(scheduleAfter("shutdown", -10, now), null);
  assert.equal(scheduleAfter("shutdown", 24 * 60 + 1, now), null);
  assert.equal(scheduleAfter("shutdown", Number.NaN, now), null);
});

test("scheduleAt: later today vs rolls over to tomorrow, and rejects invalid input", () => {
  const now = new Date(2026, 11, 17, 22, 15, 0, 0).getTime();
  const sameDay = scheduleAt("shutdown", "23:30", now)!;
  assert.equal(sameDay.action, "shutdown");
  assert.equal(sameDay.endsAt, new Date(2026, 11, 17, 23, 30, 0, 0).getTime());

  // Already passed today -> schedules for tomorrow.
  const tomorrow = scheduleAt("hibernate", "01:00", now)!;
  assert.equal(tomorrow.action, "hibernate");
  assert.equal(tomorrow.endsAt, new Date(2026, 11, 18, 1, 0, 0, 0).getTime());

  // Exact same minute -> rolls over to tomorrow rather than firing immediately.
  const exact = scheduleAt("lock", "22:15", now)!;
  assert.equal(exact.endsAt, new Date(2026, 11, 18, 22, 15, 0, 0).getTime());

  assert.equal(scheduleAt("shutdown", "25:00", now), null);
  assert.equal(scheduleAt("shutdown", "12:60", now), null);
  assert.equal(scheduleAt("shutdown", "abc", now), null);
});

test("powerTimerLeft and powerTimerState: wait, fire, and stale cancel after sleep", () => {
  const now = 1_000_000;
  const timer = scheduleAfter("shutdown", 15, now)!;
  assert.equal(powerTimerLeft(timer, now), 15 * 60_000);
  assert.equal(powerTimerState(timer, now), "wait");
  assert.equal(powerTimerState(timer, timer.endsAt - 1), "wait");

  // Reached endsAt normally -> fires.
  assert.equal(powerTimerLeft(timer, timer.endsAt), null);
  assert.equal(powerTimerState(timer, timer.endsAt), "fire");
  assert.equal(powerTimerState(timer, timer.endsAt + 10_000), "fire");

  // PC slept well past endsAt -> stale, cancelled without firing.
  assert.equal(powerTimerState(timer, timer.endsAt + POWER_TIMER_STALE_MS + 1), "stale");
  assert.equal(powerTimerState(null, now), "none");
  assert.equal(powerTimerLeft(null, now), null);
});

test("powerTimerFraction: the ring empties from scheduling to the due time", () => {
  const now = 1_000_000;
  const timer = scheduleAfter("shutdown", 10, now)!;
  assert.equal(powerTimerFraction(timer, now), 1);
  assert.equal(powerTimerFraction(timer, now + 5 * 60_000), 0.5);
  assert.equal(powerTimerFraction(timer, timer.endsAt), 0);
  assert.equal(powerTimerFraction(null, now), 0);
});

test("powerTimerWarning: 5 min, 2 min, 1 min and 30 s marks, then a 10 s countdown", () => {
  const now = 1_000_000;
  const timer = scheduleAfter("shutdown", 15, now)!;
  const at = (leftMs: number) => powerTimerWarning(timer, timer.endsAt - leftMs);
  assert.equal(at(10 * 60_000), null);
  assert.deepEqual(at(300_000), { final: false, seconds: 300 });
  assert.deepEqual(at(296_000), { final: false, seconds: 300 });
  assert.equal(at(293_000), null);
  assert.deepEqual(at(120_000), { final: false, seconds: 120 });
  assert.deepEqual(at(59_500), { final: false, seconds: 60 });
  assert.deepEqual(at(30_000), { final: false, seconds: 30 });
  assert.equal(at(20_000), null);
  assert.deepEqual(at(10_000), { final: true, seconds: 10 });
  assert.deepEqual(at(9_200), { final: true, seconds: 10 });
  assert.deepEqual(at(1), { final: true, seconds: 1 });
  assert.equal(powerTimerWarning(timer, timer.endsAt), null);
  assert.equal(powerTimerWarning(null, now), null);

  // A mark longer than the whole timer is skipped: a 1-minute timer warns at 30 s, not at its start.
  const short = scheduleAfter("lock", 1, now)!;
  assert.equal(powerTimerWarning(short, now), null);
  assert.deepEqual(powerTimerWarning(short, short.endsAt - 30_000), { final: false, seconds: 30 });
});

test("powerTimerAfterGap: waking near or within a minute past due restarts a fresh 10 s countdown", () => {
  const now = 1_000_000;
  const timer = scheduleAfter("shutdown", 15, now)!;
  // Normal 1 s tick never restarts.
  assert.equal(powerTimerAfterGap(timer, timer.endsAt, 1000), null);
  // Waking with plenty of time left (> 10 s) keeps the original schedule.
  assert.equal(powerTimerAfterGap(timer, timer.endsAt - 30_000, POWER_TIMER_GAP_MS + 1000), null);
  // Waking 30 s after due (within 60 s stale window) restarts a fresh 10 s countdown.
  const wakeAfter = timer.endsAt + 30_000;
  const restarted = powerTimerAfterGap(timer, wakeAfter, 60_000);
  assert.deepEqual(restarted, { ...timer, endsAt: wakeAfter + POWER_TIMER_FINAL_S * 1000, restarted: true });
  // Waking more than 60 s past due is stale and does not restart.
  assert.equal(powerTimerAfterGap(timer, timer.endsAt + POWER_TIMER_STALE_MS + 1, 120_000), null);
});

test("defaultTimeValue formats 24h HH:MM with zero padding", () => {
  const now = new Date(2026, 11, 17, 8, 5, 0, 0).getTime();
  assert.equal(defaultTimeValue(now, 30), "08:35");
  assert.equal(defaultTimeValue(now, 60), "09:05");
});

test("a second sleep inside the fresh countdown gets its own ten seconds", () => {
  let timer = scheduleAfter("shutdown", 15, 1_000_000)!;
  const due = timer.endsAt;
  let last = due - 1000, fired: number | null = null;
  // Awake 30 s late, asleep again three seconds later for twenty.
  for (const s of [30, 31, 32, 33, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63]) {
    const at = due + s * 1000, next = powerTimerAfterGap(timer, at, at - last);
    last = at;
    if (next) timer = next;
    else if (fired === null && powerTimerState(timer, at) === "fire") fired = s;
  }
  assert.equal(fired, 63);
});

test("a hidden page the browser slows to a tick a minute still runs the action", () => {
  const now = new Date(2026, 11, 23, 23, 0).getTime();
  let timer = scheduleAfter("shutdown", 15, now)!;
  let fired: number | null = null;
  for (let tick = now + 60_000; tick <= now + 30 * 60_000 && fired === null; tick += 60_000) {
    const restarted = powerTimerAfterGap(timer, tick, 60_000);
    if (restarted) timer = restarted;
    else if (powerTimerState(timer, tick) === "fire") fired = tick;
  }
  assert.equal(fired, now + 16 * 60_000, "one fresh countdown, then it runs");
});
