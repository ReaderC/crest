import { test } from "node:test";
import assert from "node:assert/strict";
import { quotaLevel, newQuotaTracker, detectRise, armTrack, observeTrack, newerCard, topNotice } from "./notices.ts";

const p = (used: number, error: string | null = null) => [{ id: "claude" as const, plan: null, error, updatedAt: 0, windows: [{ kind: "session", usedPercent: used, resetsAt: null, windowSecs: null }] }];

test("levels", () => { assert.equal(quotaLevel(69.9), 0); assert.equal(quotaLevel(70), 1); assert.equal(quotaLevel(90), 2); });

test("no alert on first read, alert on rise, none on stay or fall", () => {
  const t = newQuotaTracker();
  assert.equal(detectRise(t, p(95)), null);
  assert.equal(detectRise(t, p(96)), null);
  const u = newQuotaTracker(); detectRise(u, p(50));
  assert.deepEqual(detectRise(u, p(72)), { provider: "claude", kind: "session", used: 72, resetsAt: null });
  assert.equal(detectRise(u, p(75)), null);
  assert.equal(detectRise(u, p(91))?.used, 91);
  assert.equal(detectRise(u, p(40)), null);
  assert.equal(detectRise(u, p(80, "offline")), null);
});

test("track gate", () => {
  const g = { until: null };
  armTrack(g, 0, true); assert.equal(observeTrack(g, false, 1000), false); assert.equal(observeTrack(g, true, 4000), true);
  assert.equal(observeTrack(g, true, 4100), false);
  armTrack(g, 0, true); assert.equal(observeTrack(g, true, 6000), false);
  armTrack(g, 0, false); assert.equal(observeTrack(g, true, 100), false);
});

test("the newer of two cards sharing the row shows", () => {
  assert.equal(newerCard(null, null), null);
  assert.deepEqual(newerCard({ at: 1 }, null), { card: { at: 1 }, second: false });
  assert.deepEqual(newerCard(null, { at: 1 }), { card: { at: 1 }, second: true });
  assert.deepEqual(newerCard({ at: 2 }, { at: 1 }), { card: { at: 2 }, second: false });
  assert.deepEqual(newerCard({ at: 1 }, { at: 2 }), { card: { at: 2 }, second: true });
});

test("priority", () => {
  const none = { recording: false, power: false, timer: false, ask: false, translate: false, saved: false, download: false, status: false, notice: false, quota: false, track: false, refused: false, calendar: false, reminder: false, breaks: false, water: false, whatsnew: false };
  const all = { recording: true, power: true, timer: true, ask: true, translate: true, saved: true, download: true, status: true, notice: true, quota: true, track: true, refused: true, calendar: true, reminder: true, breaks: true, water: true, whatsnew: true };
  assert.equal(topNotice(all), "recording");
  assert.equal(topNotice(all, true), "power");
  assert.equal(topNotice(all, true, true), "power");
  assert.equal(topNotice({ ...all, power: false }, true), "recording");
  assert.equal(topNotice({ ...all, recording: false }), "power");
  assert.equal(topNotice({ ...all, recording: false, power: false }), "timer");
  assert.equal(topNotice({ ...all, recording: false, power: false, timer: false }), "ask");
  assert.equal(topNotice({ ...all, recording: false, power: false, timer: false, ask: false }), "translate");
  assert.equal(topNotice({ ...all, recording: false, power: false, timer: false, ask: false, translate: false }), "saved");
  assert.equal(topNotice({ ...all, recording: false, power: false, timer: false, ask: false, translate: false, saved: false }), "download");
  assert.equal(topNotice({ ...none, timer: true, status: true, notice: true, quota: true, track: true, reminder: true, water: true }), "timer");
  assert.equal(topNotice({ ...none, status: true, notice: true, quota: true, track: true, reminder: true }), "status");
  assert.equal(topNotice({ ...none, notice: true, quota: true, track: true, reminder: true }), "notice");
  assert.equal(topNotice({ ...none, quota: true, track: true, reminder: true }), "quota");
  assert.equal(topNotice({ ...none, track: true, calendar: true, reminder: true, water: true }), "track");
  assert.equal(topNotice({ ...none, calendar: true, reminder: true, water: true }), "calendar");
  // A refused power action waits for what ends by itself, but not behind a to-do that may stay due for days.
  assert.equal(topNotice({ ...none, calendar: true, breaks: true, refused: true }), "calendar");
  assert.equal(topNotice({ ...none, breaks: true, refused: true, reminder: true }), "breaks");
  assert.equal(topNotice({ ...none, refused: true, reminder: true, water: true }), "refused");
  assert.equal(topNotice({ ...all, power: false }, false, true), "refused", "a hidden notch is out for it only a moment");
  assert.equal(topNotice({ ...none, reminder: true, water: true }), "reminder");
  assert.equal(topNotice({ ...none, breaks: true, water: true, whatsnew: true }), "breaks");
  assert.equal(topNotice({ ...none, water: true, whatsnew: true }), "water");
  assert.equal(topNotice({ ...none, whatsnew: true }), "whatsnew");
  assert.equal(topNotice(none), null);
});
