// What a converter's amount field opens on (amount.ts). Node has no component to hold React's state, so the hook hands amount.ts this
// file's fakes instead, as in water/store.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../../lib/storeCore.ts";

const amountUrl = new URL("./amount.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== amountUrl) return next(specifier, context);
    return specifier.startsWith("./") ? next(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
});

export const createStore = <T>(initial: T) => makeStore(initial, null);
export const useState = (first: () => string) => [first(), () => {}];

test("a converter opens on the amount typed last, and on 100 once its field was emptied (#277)", async () => {
  const { useAmount } = (await import("./amount.ts")) as typeof import("./amount");
  const opens = (kind: "currency" | "units") => useAmount(kind)[0];
  const type = (...texts: string[]) => texts.forEach((text) => useAmount("units")[1](text));

  assert.equal(opens("units"), "100");
  type("2", "25", "250");
  assert.equal(opens("units"), "250");
  assert.equal(opens("currency"), "100", "each has its own");
  type("25", "2", "");
  assert.equal(opens("units"), "100", "taken off with Backspace, no digit of it stays");
});
