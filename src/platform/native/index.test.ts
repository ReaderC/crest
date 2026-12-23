// What the page sends Rust (index.ts), and when. Node cannot load what index.ts imports, so the hook hands it this file's fakes instead,
// as in notch/viewZoom.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const NATIVE = new URL("./index.ts", import.meta.url).href;
registerHooks({
  resolve: (specifier, context, nextResolve) => (context.parentURL === NATIVE ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

// ---------- What index.ts imports ----------

const sent: unknown[] = [];
export const invoke = async (cmd: string, args: unknown) => void sent.push([cmd, args]);
export const isNotchWindow = true;
const unused = () => assert.fail("not asked for here");
export { unused as listen, unused as getCurrentWindow, unused as getCurrentWebviewWindow };

const load = async () => {
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: {} }, devicePixelRatio: 1, innerWidth: 760, innerHeight: 532 });
  return (await import("./index.ts")) as typeof import("./index");
};
const calls = () => sent.splice(0);

test("Rust hears of the hit zone when it moves or changes size, not when it is reported again as it was", async () => {
  const { setHitRect } = await load();
  const tells = (rect: { x: number; y: number; w: number; h: number }) => {
    setHitRect(rect);
    const now = calls();
    if (now.length) assert.deepEqual(now, [["set_hit_rect", { rect }]]);
    return now.length === 1;
  };
  assert.equal(tells({ x: 100, y: 8, w: 200, h: 30 }), true);
  // Its size and its place are both reported in a frame.
  assert.equal(tells({ x: 100, y: 8, w: 200, h: 30 }), false);
  // By a fraction too: a page's px can be more than one of the screen's.
  assert.equal(tells({ x: 99.5, y: 8, w: 200, h: 30 }), true);
  assert.equal(tells({ x: 99.5, y: 8, w: 201, h: 30 }), true);
  assert.equal(tells({ x: 99.5, y: 8, w: 201, h: 30.1 }), true);
  assert.equal(tells({ x: 99.5, y: 8, w: 201, h: 30.1 }), false);
  assert.equal(tells({ x: 100, y: 8, w: 200, h: 30 }), true);
  // The same zone on a page of another scale or size: on Linux Rust shapes the window anew with the panel's scale (hit_test.rs input_zones).
  for (const page of [{ devicePixelRatio: 1.25 }, { innerWidth: 608 }, { innerHeight: 426 }]) {
    Object.assign(globalThis, page);
    assert.equal(tells({ x: 100, y: 8, w: 200, h: 30 }), true);
    assert.equal(tells({ x: 100, y: 8, w: 200, h: 30 }), false);
  }
});

test("the memory target and the click-through are sent the first time and when they change", async () => {
  const { setMemoryLow, setPassthrough } = await load();
  for (const low of [false, false, true, true, false]) setMemoryLow(low);
  assert.deepEqual(calls(), [false, true, false].map((low) => ["memory_low", { low }]));
  for (const on of [false, false, true, false, false]) setPassthrough(on);
  assert.deepEqual(calls(), [false, true, false].map((on) => ["set_passthrough", { on }]));
});
