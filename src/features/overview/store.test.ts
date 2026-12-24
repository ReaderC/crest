// What a scheduled power action leaves behind (store.ts), under the real timer rules. Node cannot load the rest of what store.ts
// imports, so the hook hands it this file's fakes instead, as in notch/nav.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../../lib/storeCore.ts";

const storeUrl = new URL("./store.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== storeUrl) return next(specifier, context);
    return specifier.startsWith("./") ? next(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
});

export const createStore = <T>(initial: T) => makeStore(initial, null);
export const isNotchWindow = true, isMac = false;
export const askNotch = () => {}, keepAwake = () => Promise.resolve();
export const notchOpen = makeStore(false, null);
const ran: string[] = [];
let answer = () => Promise.resolve();
export const systemControls = { power: (action: string) => (ran.push(action), answer()) };

test("a scheduled action the system refuses is remembered with its reason until another is scheduled; one it takes leaves nothing", async (t) => {
  Object.assign(globalThis, { window: globalThis });
  const { powerRefused, powerTimer, startPowerTimer } = (await import("./store.ts")) as typeof import("./store");
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const schedule = (action: "shutdown" | "sleep") => startPowerTimer({ action, startedAt: Date.now(), endsAt: Date.now() + 2000 });
  const due = async () => {
    for (let i = 0; i < 2; i++) t.mock.timers.tick(1000);
    await new Promise(setImmediate);
  };

  answer = () => Promise.reject("denied");
  schedule("shutdown");
  assert.equal(powerRefused.get(), null);
  await due();
  assert.deepEqual(ran, ["shutdown"]);
  assert.equal(powerTimer.get(), null);
  assert.deepEqual(powerRefused.get(), { action: "shutdown", error: "denied", left: false });

  answer = () => Promise.resolve();
  schedule("sleep");
  assert.equal(powerRefused.get(), null);
  await due();
  assert.deepEqual(ran, ["shutdown", "sleep"]);
  assert.equal(powerRefused.get(), null);
});

test("the panel a refusal came to tells nothing as it closes: it may have been left open, with nobody there", async (t) => {
  const { powerRefused, refusalTold, startPowerTimer } = (await import("./store.ts")) as typeof import("./store");
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  answer = () => Promise.reject("failed");
  notchOpen.set(true);
  startPowerTimer({ action: "restart", startedAt: Date.now(), endsAt: Date.now() + 1000 });
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  const closes = (hours: number) => {
    const refusal = powerRefused.get()!, shown = Date.now();
    t.mock.timers.tick(hours * 3_600_000);
    notchOpen.set(false);
    refusalTold(refusal, shown);
  };
  closes(8);
  assert.deepEqual(powerRefused.get(), { action: "restart", error: "failed", left: false }, "the closed notch says it");
  notchOpen.set(true);
  closes(1);
  assert.equal(powerRefused.get(), null, "opened with it waiting, the panel has told it");
});

test("a refusal counts as told once Overview showed that one for a second", async (t) => {
  const { powerRefused, refusalTold } = (await import("./store.ts")) as typeof import("./store");
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const refusal = { action: "restart", error: "failed" } as const, shown = Date.now();
  powerRefused.set(refusal);
  t.mock.timers.tick(800); // the longest close delay (window/model.ts)
  refusalTold(refusal, shown);
  assert.equal(powerRefused.get(), refusal, "it came as the panel was closing: nobody read it");
  t.mock.timers.tick(400);
  refusalTold({ ...refusal }, shown);
  assert.equal(powerRefused.get(), refusal, "a newer one took the place of the one shown");
  refusalTold(refusal, shown);
  assert.equal(powerRefused.get(), null);
});
