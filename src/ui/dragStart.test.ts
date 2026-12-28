import { test } from "node:test";
import assert from "node:assert/strict";
import { dragStarts } from "./dragStart.ts";

const from = { x: 100, y: 100 };

test("a press becomes a drag after 6 px in any direction, so a click with a shaky hand stays a click", () => {
  assert.equal(dragStarts(from, { clientX: 104, clientY: 103, buttons: 1 }), false);
  assert.equal(dragStarts(from, { clientX: 106, clientY: 100, buttons: 1 }), true);
  assert.equal(dragStarts(from, { clientX: 96, clientY: 95, buttons: 1 }), true);
});

test("without the left button held there is no drag", () => {
  assert.equal(dragStarts(from, { clientX: 150, clientY: 100, buttons: 0 }), false);
  assert.equal(dragStarts(from, { clientX: 150, clientY: 100, buttons: 2 }), false);
});
