// When a break makes its sound (store.ts), under the real break rules. Node cannot load the rest of what store.ts imports, so the hook
// hands it this file's fakes instead, as in water/store.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../../lib/storeCore.ts";

export { inQuiet } from "../notices/rules.ts";

const storeUrl = new URL("./store.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== storeUrl) return next(specifier, context);
    return specifier === "./breaks" ? next("./breaks.ts", context) : { url: import.meta.url, shortCircuit: true };
  },
});

export const createStore = <T>(initial: T) => makeStore(initial, null);
export const settings = makeStore({ display: { idleStyle: "capsule" }, dock: { edge: "top" }, notices: { quiet: { on: false } } }, null);
export const [focusMode, notchOpen, closedEdit, fullscreen, calendarDue] = Array.from({ length: 5 }, () => makeStore(false, null));
export const [asks, dueTasks] = [makeStore([], null), makeStore([], null)];
export const [privacy, screen] = [makeStore({}, null), makeStore("normal", null)];
export const recording = makeStore({ phase: "idle" }, null);
export const timer = makeStore({ finished: false }, null);
export const systemControls = { focus: async () => ({ active: false }) };
export const presentingNow = () => false;
export const across = () => false;
export const reveal = () => {};
export const idleSeconds = async () => 0;
const played: string[] = [];
export const playNoticeSound = (sound: string) => played.push(sound);

test("a break sounds as it shows, and not again when it comes back from behind the open notch (#276)", async (t) => {
  Object.assign(globalThis, { window: globalThis });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: new Date(2026, 5, 10, 12).getTime() });
  const { breakShown, breaksActions, startBreaks } = (await import("./store.ts")) as typeof import("./store");
  /** Time at the PC, one poll at a time. */
  const work = async (seconds: number) => {
    for (let s = 0; s < seconds; s += 15) {
      t.mock.timers.tick(15_000);
      await new Promise(setImmediate);
    }
  };

  startBreaks();
  breaksActions.setConfig({ on: true, microEveryMin: 5, sound: "tones" });
  await work(285);
  assert.deepEqual(played, []);
  await work(30);
  assert.equal(breakShown.get()?.kind, "micro");
  assert.deepEqual(played, ["tones"]);

  notchOpen.set(true);
  assert.equal(breakShown.get(), null);
  notchOpen.set(false);
  await work(15);
  assert.equal(breakShown.get()?.kind, "micro");
  assert.deepEqual(played, ["tones"], "the same break, back on the notch");

  await work(345);
  assert.deepEqual(played, ["tones", "tones"], "the next one");
});
