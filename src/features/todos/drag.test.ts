import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeSpeed } from "./drag.ts";

test("a drag scrolls the project list near its edges only, faster towards them", () => {
  assert.equal(edgeSpeed(150, 100, 200), 0);
  assert.ok(edgeSpeed(101, 100, 200) < edgeSpeed(115, 100, 200));
  assert.ok(edgeSpeed(115, 100, 200) < 0);
  assert.ok(edgeSpeed(199, 100, 200) > edgeSpeed(185, 100, 200));
  assert.ok(edgeSpeed(185, 100, 200) > 0);
  // Over the tool bar or the header nothing scrolls.
  assert.equal(edgeSpeed(99, 100, 200), 0);
  assert.equal(edgeSpeed(201, 100, 200), 0);
});

test("a list shorter than both edges still stands still in its middle", () => {
  assert.equal(edgeSpeed(110, 100, 120), 0);
  assert.ok(edgeSpeed(105, 100, 120) < 0);
  assert.ok(edgeSpeed(115, 100, 120) > 0);
  assert.equal(edgeSpeed(100, 100, 100), 0);
});
