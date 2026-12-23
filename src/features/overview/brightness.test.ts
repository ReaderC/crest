import { test } from "node:test";
import assert from "node:assert/strict";
import { BRIGHTNESS_STEP_DEFAULT, BRIGHTNESS_STEPS, keepLevel, lastLevel, normalizeBrightnessStep, wheelBrightness } from "./brightness.ts";

test("the wheel step is one of the offered ones, 2 % (the old fixed step) otherwise", () => {
  assert.deepEqual([...BRIGHTNESS_STEPS], [1, 2, 5, 10]);
  assert.equal(BRIGHTNESS_STEP_DEFAULT, 2);
  for (const s of BRIGHTNESS_STEPS) assert.equal(normalizeBrightnessStep(s), s);
  for (const bad of [undefined, null, 0, 3, -5, 100, "5", 2.5, NaN]) assert.equal(normalizeBrightnessStep(bad), 2);
});

test("a wheel notch moves the brightness by the step, up when turned away, held to 0..100", () => {
  assert.equal(wheelBrightness(50, -100, 5), 55);
  assert.equal(wheelBrightness(50, 100, 5), 45);
  assert.equal(wheelBrightness(50, -3, 1), 51);
  assert.equal(wheelBrightness(97, -100, 5), 100);
  assert.equal(wheelBrightness(4, 100, 10), 0);
  assert.equal(wheelBrightness(100, -100, 10), 100);
  assert.equal(wheelBrightness(0, 100, 2), 0);
  // A sideways scroll has no vertical part: no change.
  assert.equal(wheelBrightness(50, 0, 5), 50);
});

test("a view starts at the level its monitor had last, and knows nothing of another one", () => {
  const laptop = { name: "1" }, tv = { name: "2" };
  assert.equal(lastLevel(laptop), undefined);
  keepLevel(laptop, 60);
  assert.equal(lastLevel(laptop), 60);
  assert.equal(lastLevel(tv), undefined);
  keepLevel(tv, null); // read, and nothing to set there
  assert.equal(lastLevel(tv), null);
  assert.equal(lastLevel(laptop), undefined);
  // A bar has no monitor to tell and stays on its own.
  keepLevel(null, 40);
  assert.equal(lastLevel(null), 40);
});
