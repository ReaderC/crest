import { test } from "node:test";
import assert from "node:assert/strict";
import { FRESH_MS, SAVED_FOR_MS, STALE_AFTER_MS, dayAt, isStale, savedForecast, shownForecast } from "./stale.ts";

const HOUR = 60 * 60_000;
const data = { current: { temp: 12 }, daily: [{ date: "2026-11-01" }, { date: "2026-11-02" }, { date: "2026-11-03" }] };
const saved = { key: "51.47,-0.36", at: 1_000_000, data };

test("the saved forecast stands in for a failed fetch: same place, not too old, past days dropped", () => {
  const got = savedForecast(saved, "51.47,-0.36", saved.at + 3 * HOUR, "2026-11-02");
  assert.deepEqual(got, { current: { temp: 12 }, daily: [{ date: "2026-11-02" }, { date: "2026-11-03" }], savedAt: saved.at });
  assert.equal(savedForecast(null, "51.47,-0.36", saved.at, "2026-11-02"), null);
  assert.equal(savedForecast(saved, "48.85,2.35", saved.at, "2026-11-02"), null);
  assert.equal(savedForecast(saved, "51.47,-0.36", saved.at + SAVED_FOR_MS + 1, "2026-11-02"), null);
});

test("the day is the place's own, by its offset, and the PC's without one", () => {
  assert.equal(dayAt(Date.parse("2026-12-29T01:00:00Z"), -8 * 3600), "2026-12-28");
  assert.equal(dayAt(Date.parse("2026-12-28T20:00:00Z"), 9 * 3600), "2026-12-29");
  assert.equal(dayAt(new Date(2026, 6, 1, 0, 30).getTime()), "2026-07-01");
  assert.equal(dayAt(new Date(2026, 11, 31, 23, 30).getTime()), "2026-12-31");
});

test("a window that fetches nothing shows a forecast saved minutes ago as current and an older one as saved", () => {
  assert.deepEqual(shownForecast(saved, "51.47,-0.36", saved.at + FRESH_MS - 1, "2026-11-01"), { ...data, savedAt: undefined });
  const older = shownForecast(saved, "51.47,-0.36", saved.at + FRESH_MS, "2026-11-02");
  assert.deepEqual(older, { current: { temp: 12 }, daily: [{ date: "2026-11-02" }, { date: "2026-11-03" }], savedAt: saved.at });
  assert.equal(shownForecast(saved, "48.85,2.35", saved.at, "2026-11-02"), null);
  assert.equal(shownForecast(null, "51.47,-0.36", saved.at, "2026-11-02"), null);
});

test("a forecast fetched just now or a few minutes ago is current, a saved one from hours ago is not", () => {
  assert.equal(isStale(undefined, 5 * HOUR), false);
  assert.equal(isStale(1_000_000, 1_000_000 + STALE_AFTER_MS), false);
  assert.equal(isStale(1_000_000, 1_000_000 + STALE_AFTER_MS + 1), true);
});
