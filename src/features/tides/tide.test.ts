import { test } from "node:test";
import assert from "node:assert/strict";
import { availableDays, dayPoints, dayRange, extremes, heightAt, nextExtreme, rateAt, readoutTop, scaleTicks, tideState, turnProgress, turnStanding, turnsInWindow, untilParts, type TideExtreme, type TidePoint } from "./tide.ts";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 25);
/** A semidiurnal tide: a cosine of 12.4 h, amplitude 1.2 m, sampled hourly for three days. */
const semi: TidePoint[] = Array.from({ length: 73 }, (_, i) => ({
  at: T0 + i * H,
  height: 1.2 * Math.cos((i / 12.4) * 2 * Math.PI),
}));

test("a semidiurnal tide turns about every 6.2 hours, alternating", () => {
  const ex = extremes(semi);
  assert.ok(ex.length >= 10 && ex.length <= 12, `got ${ex.length}`);
  for (let i = 1; i < ex.length; i++) {
    assert.notEqual(ex[i].kind, ex[i - 1].kind);
    const gap = (ex[i].at - ex[i - 1].at) / H;
    assert.ok(gap > 5.5 && gap < 7, `gap ${gap}`);
  }
  for (const e of ex) assert.ok(Math.abs(Math.abs(e.height) - 1.2) < 0.05, `height ${e.height}`);
});

test("the vertex sits between the hours, not on them", () => {
  // Peak between hour 0 and 1 of the cosine: the first high water is refined off the hour.
  const ex = extremes(semi.slice(0, 20));
  assert.equal(ex[0].kind, "low");
  assert.ok(ex[0].at % H !== 0, "refined off the hour");
});

test("one peak, flat water, and nothing", () => {
  const peak: TidePoint[] = [0, 0.5, 1, 0.5, 0].map((height, i) => ({ at: T0 + i * H, height }));
  assert.deepEqual(extremes(peak).map((e) => e.kind), ["high"]);
  const flat: TidePoint[] = Array.from({ length: 25 }, (_, i) => ({ at: T0 + i * H, height: 0.3 }));
  assert.deepEqual(extremes(flat), []);
  assert.deepEqual(extremes([]), []);
  assert.equal(nextExtreme(flat, T0), null);
});

test("height now eases between hours and stops at the ends", () => {
  assert.equal(heightAt(semi, T0), semi[0].height);
  const mid = heightAt(semi, T0 + H / 2)!;
  assert.ok(mid < semi[0].height && mid > semi[1].height);
  assert.equal(heightAt(semi, T0 - 1), null);
  assert.equal(heightAt([], T0), null);
});

test("rising after low water, falling after high, still at the turn", () => {
  const ex = extremes(semi);
  const low = ex.find((e) => e.kind === "low")!;
  const high = ex.find((e) => e.kind === "high")!;
  assert.equal(tideState(semi, low.at + 2 * H), "rising");
  assert.equal(tideState(semi, high.at + 2 * H), "falling");
  assert.equal(tideState(semi, high.at), "still");
  const flat: TidePoint[] = Array.from({ length: 25 }, (_, i) => ({ at: T0 + i * H, height: 0.3 }));
  assert.equal(tideState(flat, T0 + 12 * H), "still");
});

test("the next turning point and the countdown to it", () => {
  const next = nextExtreme(semi, T0 + H)!;
  assert.ok(next.at > T0 + H);
  assert.deepEqual(untilParts(T0, T0 + 2 * H + 14 * 60_000), { hours: 2, minutes: 14 });
  assert.deepEqual(untilParts(T0 + H, T0), { hours: 0, minutes: 0 });
});

test("a day's points follow the place's clock, not the PC's", () => {
  // UTC+8: local midnight is 16:00 UTC the day before.
  const day = dayPoints(semi, 8 * 3600, T0 + 20 * H, 0);
  // 00:00 through the next midnight, so the curve spans the day its axis claims.
  assert.equal(day.length, 25);
  assert.equal(day[0].at, T0 + 16 * H);
  assert.equal(dayPoints(semi, 8 * 3600, T0 + 20 * H, 1)[0].at, T0 + 40 * H);
});

test("a place a day behind still has its now on today's curve", () => {
  // New York (UTC-5) seen from China on 25 Dec noon: there it is 24 Dec 23:40, the day's last hour.
  const now = Date.UTC(2026, 11, 25, 4, 40);
  const day = dayPoints(semi, -5 * 3600, now, 0);
  assert.equal(new Date(day[0].at - 5 * H).getUTCDate(), 24);
  assert.ok(now >= day[0].at && now <= day[day.length - 1].at, "now inside the drawn window");
  assert.ok(heightAt(day, now) !== null, "now has a height in the last hour");
});

test("the days on offer are the days with heights, stubs left out", () => {
  // Nine full days and an eight-hour stub, as the marine model answers (store.ts).
  const pts: TidePoint[] = Array.from({ length: 9 * 24 + 8 }, (_, i) => ({ at: T0 + i * H, height: 0 }));
  assert.deepEqual(availableDays(pts, 0, T0), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(availableDays([], 0, T0), []);
});

test("scale lines are round heights inside the range, as many as the drawn height fits uncrowded", () => {
  // A 7.1 m range on the panel's 104px plot: five lines at a 1.5 m step would stand 22px apart, under the 24px the
  // 14px labels need, so four lines at 2 m (29px apart) cover the edges instead of −2/0/+2 alone.
  assert.deepEqual(scaleTicks(-3.38, 3.75, 104), [-3, -1, 1, 3]);
  assert.deepEqual(scaleTicks(-0.4, 1.3, 104), [-0.4, 0, 0.4, 0.8, 1.2]);
  // A taller plot carries more lines at the same spacing, a shorter one fewer.
  assert.deepEqual(scaleTicks(-3.38, 3.75, 200), [-3, -2, -1, 0, 1, 2, 3]);
  assert.deepEqual(scaleTicks(-3.38, 3.75, 60), [-3, 0, 3]);
  assert.deepEqual(scaleTicks(1, 1, 104), []);
});

test("dots clamp to the drawn day's edges, outside turns dotted against the edge", () => {
  // Tonight's 23:37 high water against a curve drawn 00:00–23:00, and yesterday's against tomorrow's: both still get
  // a dot, at the nearer edge and their own height, so no listed high water looks missing from the curve.
  const turns: TideExtreme[] = [
    { kind: "high", at: T0 - 23 * 60_000, height: 3.65 },
    { kind: "low", at: T0 + 5 * H, height: -3.37 },
    { kind: "high", at: T0 + 23 * H + 37 * 60_000, height: 3.65 },
  ];
  const dots = turnsInWindow(turns, T0, T0 + 23 * H);
  assert.deepEqual(dots.map((e) => e.at), [T0, T0 + 5 * H, T0 + 23 * H]);
  assert.deepEqual(dots.map((e) => e.height), [3.65, -3.37, 3.65]);
  // Inside the window nothing moves, edges included.
  assert.deepEqual(turnsInWindow([{ kind: "high", at: T0, height: 1 }, { kind: "low", at: T0 + 23 * H, height: 0 }], T0, T0 + 23 * H).map((e) => e.at), [T0, T0 + 23 * H]);
});

test("rate, progress, range and standing for the stat cards", () => {
  // Mid-rise of the cosine (low at 6.2 h, high at 12.4 h): moving up, near the fastest.
  const mid = T0 + 9.3 * H;
  const rate = rateAt(semi, mid);
  assert.ok(rate !== null && rate > 0.4, `rate ${rate}`);
  assert.equal(rateAt([], mid), null);
  const prog = turnProgress(semi, mid);
  assert.equal(prog.prev?.kind, "low");
  assert.equal(prog.next?.kind, "high");
  assert.ok(prog.percent > 40 && prog.percent < 60, `percent ${prog.percent}`);
  const turns = extremes(semi.slice(0, 25));
  const range = dayRange(turns);
  assert.ok(range && Math.abs(range.range - 2.4) < 0.1, `range ${range?.range}`);
  assert.equal(dayRange(turns.filter((e) => e.kind === "high")), null);
  assert.equal(turnStanding(turns[0], turns[0].at + 1, null), "past");
  assert.equal(turnStanding(turns[1], turns[0].at, turns[1].at), "next");
  assert.equal(turnStanding(turns[2], turns[0].at, turns[1].at), "later");
});

test("progress minutes before a turn just after midnight is near done, not zero", () => {
  // New York from the user's screenshot: points start at local midnight, low water 01:11, now 01:07 — the
  // previous turn fell yesterday, outside the points, and the card read 0% four minutes before the turn.
  const heights = [-1.35, -1.44, -1.4, -0.9, -0.2, 0.35, 0.53, 0.35, -0.2, -0.9, -1.4, -1.8, -1.4];
  const pts: TidePoint[] = heights.map((height, i) => ({ at: T0 + i * H, height }));
  const prog = turnProgress(pts, T0 + 67 * 60_000);
  assert.equal(prog.prev, null);
  assert.equal(prog.next?.kind, "low");
  assert.ok(prog.percent >= 98, `percent ${prog.percent}`);
  // With yesterday in the points (the store's past_days), the real previous turn gives the same reading.
  const withYesterday: TidePoint[] = Array.from({ length: 24 }, (_, i) => ({
    at: T0 - (24 - i) * H,
    height: 1.2 * Math.cos(((i - 18) / 12.4) * 2 * Math.PI),
  })).concat(pts);
  const real = turnProgress(withYesterday, T0 + 67 * 60_000);
  assert.ok(real.prev && real.percent > 90, `percent ${real.percent}`);
});

test("the readout sits on the far side of the curve, clear of height labels", () => {
  const h = 132, labelH = 22;
  // High water (curve near the top): the readout goes below the curve, not pinned over it.
  const high = readoutTop(0.5, 14, [16, 14, 14, 16, 20], h, []);
  assert.ok(high >= 20 + 9, `below the curve, got ${high}`);
  // Low water: above the curve, its box ending clear of it.
  const low = readoutTop(0.5, 118, [112, 116, 118, 116, 112], h, []);
  assert.ok(low + labelH <= 112 - 9, `above the curve, got ${low}`);
  // Mid-tide rising steeply: whichever side, the box clears the curve across its width.
  const steep = readoutTop(0.5, 66, [96, 80, 66, 52, 38], h, []);
  assert.ok(steep >= 96 + 9 || steep + labelH <= 38 - 9, `clear of the steep curve, got ${steep}`);
  // A height label where the readout would land (below a high water): it moves off it.
  const dodged = readoutTop(0.5, 14, [16, 14, 14, 16, 20], h, [{ x: 0.5, top: 29 }]);
  assert.ok(dodged >= 29 + 14 || dodged + labelH <= 29, `off the height label, got ${dodged}`);
  // A far-off height label changes nothing, and the box never leaves the curve area.
  assert.equal(readoutTop(0.5, 14, [16, 14, 14, 16, 20], h, [{ x: 0.95, top: 29 }]), high);
  // Hysteresis: just past the middle the readout keeps its side; well into the other half it flips.
  const keptBelow = readoutTop(0.5, 72, [72], h, [], true);
  assert.ok(keptBelow >= 72, `keeps below past the middle, got ${keptBelow}`);
  const keptAbove = readoutTop(0.5, 60, [60], h, [], false);
  assert.ok(keptAbove + labelH <= 60, `keeps above past the middle, got ${keptAbove}`);
  assert.ok(readoutTop(0.5, 100, [100], h, [], true) + labelH <= 100, "flips when deep in the lower half");
  for (const y of [0, 10, 66, 122, 132]) {
    const top = readoutTop(0.5, y, [y], h, []);
    assert.ok(top >= 0 && top <= h - labelH, `inside for y=${y}, got ${top}`);
  }
});
