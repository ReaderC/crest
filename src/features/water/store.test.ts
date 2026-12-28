// When the water reminder makes its sound (store.ts), under the real reminder rules. Node cannot load the rest of what store.ts imports,
// so the hook hands it this file's fakes instead, as in overview/store.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../../lib/storeCore.ts";
import { WATER_DEFAULTS } from "./water.ts";

const storeUrl = new URL("./store.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== storeUrl) return next(specifier, context);
    return specifier.startsWith("./") ? next(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
});

export const createStore = <T>(initial: T) => makeStore(initial, null);
export const updateSettings = () => {};
export const settings = makeStore({ tools: [{ id: "water", enabled: true }], productivity: { water: { ...WATER_DEFAULTS, remind: true, sound: "droplet" as const } } }, null);
const played: string[] = [];
export const playReminderSound = (sound: string) => played.push(sound);

test("the water reminder sounds as it comes due, once, and not for one missed while Crest was closed or the PC slept (#276)", async (t) => {
  Object.assign(globalThis, { window: globalThis });
  const { startWaterReminders, water, waterActions, waterDue } = (await import("./store.ts")) as typeof import("./store");
  const MIN = 60_000, noon = new Date(2026, 5, 10, 12).getTime();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: noon });
  const wait = (min: number) => {
    for (let i = 0; i <= min; i++) t.mock.timers.tick(i < min ? MIN : 100);
  };

  water.set({ log: [], lastAt: noon - 180 * MIN });
  startWaterReminders();
  assert.equal(waterDue.get(), true);
  assert.deepEqual(played, [], "due two hours ago: it shows without its sound");

  waterActions.dismiss();
  wait(59);
  assert.equal(waterDue.get(), false);
  wait(1);
  assert.equal(waterDue.get(), true);
  assert.deepEqual(played, ["droplet"]);
  settings.set((s) => ({ ...s }));
  wait(10);
  assert.deepEqual(played, ["droplet"], "still showing, no second sound");

  waterActions.drink(500);
  assert.equal(waterDue.get(), false);
  wait(61);
  assert.deepEqual(played, ["droplet", "droplet"]);

  waterActions.drink(500);
  waterActions.undo();
  assert.equal(waterDue.get(), true);
  assert.deepEqual(played, ["droplet", "droplet"], "a drink taken back: the same reminder again, which has sounded");
});
