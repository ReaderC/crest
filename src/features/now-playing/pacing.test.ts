import { test } from "node:test";
import assert from "node:assert/strict";
import { EPSILON, FRAME_MS, LATE_MS, due, moved, napMs, rests } from "./pacing.ts";

/**
 * The frames that draw over two seconds on a display at `hz`, as gaps in frames between them. The timestamps are off by up to
 * 0.1 ms, as requestAnimationFrame's are on a real one.
 */
function gaps(hz: number, every: number): number[] {
  const period = 1000 / hz;
  const at = (k: number) => k * period + (((k * 7919) % 11) - 5) * 0.02;
  const drawn = [0];
  for (let k = 1; k * period < 2000; k++) if (due(at(k), at(drawn[drawn.length - 1]), every)) drawn.push(k);
  return drawn.slice(1).map((k, i) => k - drawn[i]);
}

test("the four small bars draw whole frames at about 30 fps on every common refresh rate", () => {
  for (const hz of [50, 59.94, 60, 75, 90, 100, 120, 144, 165, 240, 360]) {
    const g = gaps(hz, FRAME_MS.bars);
    assert.equal(new Set(g).size, 1, `${hz} Hz: uneven gaps ${[...new Set(g)]}`);
    const fps = hz / g[0];
    assert.ok(fps >= 25 && fps <= 31, `${hz} Hz: ${fps.toFixed(1)} fps`);
  }
});

test("the Music tool's Spectrum and Wave keep about 60 fps, evenly", () => {
  for (const look of ["spectrum", "wave"] as const)
    for (const hz of [60, 120, 144, 165, 240]) {
      const g = gaps(hz, FRAME_MS[look]);
      assert.equal(new Set(g).size, 1, `${look} at ${hz} Hz: uneven gaps ${[...new Set(g)]}`);
      const fps = hz / g[0];
      assert.ok(fps >= 55 && fps <= 75, `${look} at ${hz} Hz: ${fps.toFixed(1)} fps`);
    }
});

test("the four bars nap between drawn frames and wake before the next one that can draw, even on a 15.6 ms timer", () => {
  // Windows' default timer tick, the most a timer may wait on battery.
  const tick = 1000 / 64;
  assert.ok(napMs(FRAME_MS.bars) > 0);
  assert.ok(napMs(FRAME_MS.bars) + tick < FRAME_MS.bars);
  // Spectrum and Wave draw every frame or every other at 144 Hz: no room for a nap, they keep requestAnimationFrame.
  for (const look of ["spectrum", "wave"] as const) assert.ok(napMs(FRAME_MS[look]) <= 0, look);
});

/** On a display at `hz`, after the bars drew at 0: when the next frame that draws comes, and how many vsyncs before it a nap of `nap` ms wakes the page for nothing. */
function napOn(hz: number, nap: number) {
  const period = 1000 / hz;
  let k = 1;
  while (!due(k * period, 0, FRAME_MS.bars)) k++;
  return { draws: k * period, empty: k - 1 - Math.floor(nap / period) };
}

test("on punctual timers the bars nap past the vsyncs that cannot draw and still wake before the one that does", () => {
  for (const hz of [60, 120, 144, 165, 240]) {
    const nap = napMs(FRAME_MS.bars, 1000 / hz, 0.5);
    const { draws, empty } = napOn(hz, nap);
    assert.ok(nap + LATE_MS <= draws, `${hz} Hz: a nap of ${nap.toFixed(1)} ms may miss the frame at ${draws.toFixed(1)}`);
    // 165 Hz keeps one: its last vsync that cannot draw (30.3 ms) is too close to the frame interval of the bars.
    assert.equal(empty, hz === 165 ? 1 : 0, `${hz} Hz`);
    assert.ok(empty < napOn(hz, napMs(FRAME_MS.bars)).empty, `${hz} Hz: no better than the short nap`);
  }
});

test("a late timer, as on Windows' 15.6 ms tick on battery, or a frame interval not yet known keeps the short nap", () => {
  for (const hz of [60, 120, 165, 240]) {
    assert.equal(napMs(FRAME_MS.bars, 1000 / hz, LATE_MS), napMs(FRAME_MS.bars));
    assert.equal(napMs(FRAME_MS.bars, 1000 / hz, 1000 / 64), napMs(FRAME_MS.bars));
    assert.equal(napMs(FRAME_MS.bars, 1000 / hz), napMs(FRAME_MS.bars));
  }
  assert.equal(napMs(FRAME_MS.bars, Infinity, 0), napMs(FRAME_MS.bars));
  assert.equal(napMs(FRAME_MS.bars, 0, 0), napMs(FRAME_MS.bars));
  // Spectrum and Wave keep requestAnimationFrame either way.
  for (const look of ["spectrum", "wave"] as const) assert.ok(napMs(FRAME_MS[look], 1000 / 144, 0) <= 0, look);
});

test("a frame interval measured on another refresh rate never makes the nap miss the frame that draws", () => {
  const rates = [50, 59.94, 60, 75, 90, 100, 120, 144, 165, 240, 360];
  for (const measured of rates)
    for (const hz of rates) {
      const nap = napMs(FRAME_MS.bars, 1000 / measured, 0);
      assert.ok(nap + LATE_MS <= napOn(hz, nap).draws, `measured at ${measured} Hz, shown at ${hz} Hz`);
    }
});

test("a bar is written only once it moved by a visible amount", () => {
  assert.equal(moved(0.5, 0.5), false);
  assert.equal(moved(0.5 + EPSILON / 2, 0.5), false);
  assert.equal(moved(0.5 - EPSILON * 1.5, 0.5), true);
  // Nothing drawn yet (-1): the first frame writes every bar.
  assert.equal(moved(0.24, -1), true);
});

test("the loop sleeps once the bars stand where they are heading, never while they breathe", () => {
  const at = [0.24, 0.5, 0.7, 0.3];
  const near = at.map((v) => v + EPSILON / 2);
  // Paused and settled, or reduced motion.
  assert.equal(rests(near, at, false, false), true);
  // Playing on steady real levels: nothing moves until the next ones arrive, and those wake the loop.
  assert.equal(rests(near, at, true, true), true);
  // Playing on silence or without levels: the breathing and the synthetic motion move the bars by themselves.
  assert.equal(rests(near, at, true, false), false);
  // A bar still on its way.
  assert.equal(rests([0.24, 0.5, 0.75, 0.3], at, false, false), false);
  assert.equal(rests([0.24, 0.5, 0.75, 0.3], at, true, true), false);
});
