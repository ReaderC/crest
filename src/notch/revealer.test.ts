// When the page asks Rust to bring the hidden notch out (revealer.ts). Node cannot load the services and settings it imports, so the
// hook hands it this file's fakes instead, as in nav.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const revealerUrl = new URL("./revealer.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== revealerUrl) return next(specifier, context);
    return specifier === "./reveal" ? next("./reveal.ts", context) : { url: import.meta.url, shortCircuit: true };
  },
});

export const isNotchWindow = true, settings = {};
let asked: string[] = [];
export const display = { alert: (on: boolean, above = false) => void asked.push((on ? "out" : "in") + (above ? ", above" : "")) };
let hiddenChanged = () => {};
export const windowShell = { onHidden: (cb: () => void) => void (hiddenChanged = cb) };

test("a scheduled power action comes out on its own, above the windows, and asks again when Rust drops the alerts", async (t) => {
  Object.assign(globalThis, { window: globalThis });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { reveal, revealPower } = (await import("./revealer.ts")) as typeof import("./revealer");
  const step = (run: () => void) => (run(), t.mock.timers.tick(450), asked.splice(0));

  assert.deepEqual(step(() => reveal("notice", true)), ["out"]);
  assert.deepEqual(step(() => hiddenChanged()), [], "no click reaches its card there: it would stay over every window");
  assert.deepEqual(step(() => revealPower(true)), ["out, above"]);
  assert.deepEqual(step(() => revealPower(true)), []);
  assert.deepEqual(step(() => hiddenChanged()), ["out, above"], "its last seconds must be seen");
  assert.deepEqual(step(() => revealPower(false)), ["in, above"], "whether the notice is still out only Rust knows");
  assert.deepEqual(step(() => (revealPower(false), hiddenChanged())), []);
  assert.deepEqual(step(() => reveal("notice", false)), ["in"]);
});
