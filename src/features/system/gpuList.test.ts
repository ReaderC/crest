// gpuList (store.ts) goes to the settings window over the bridge, so a reading with the same adapters must not set it. Node cannot
// load what store.ts imports from the app, so the hook hands it this file's fakes instead, as in themes/store.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../../lib/storeCore.ts";
import type { GpuReading, SystemStats } from "../../platform/services";

const STORE = new URL("./store.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL !== STORE) return nextResolve(specifier, context);
    // The tool's own files run as they are, but for gaming.ts, which needs the app.
    return specifier.startsWith("./") && specifier !== "./gaming" ? nextResolve(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
});

// ---------- What store.ts imports ----------

export const createStore = <T>(value: T) => makeStore<T>(value, null);
/** Nothing is polled on a Mac: the readings come from the test. */
export const isMac = true;
export const liveSession = createStore({ locked: false, asleep: false });
export const settings = createStore({}), barParts = createStore([]);
export const rowVisible = createStore(false), fullscreen = createStore(false), fullscreenAny = createStore(false);
export const onBarShows = () => {};
export const useEffect = null, fetchSystem = null, variantOf = null, systemWant = null, gamingLive = null, shownLoads = null;

test("the settings' GPU list is set when the adapters change, not with every reading", async () => {
  const { gpuList, startSystemPolling, system } = (await import("./store.ts")) as typeof import("./store");
  startSystemPolling();
  const sent: unknown[] = [];
  gpuList.subscribe(() => sent.push(gpuList.get()));
  const read = (...gpus: { key: string; name: string; usage: number }[]) =>
    system.set((s) => ({ ...s, stats: { gpus: gpus as Partial<GpuReading>[] } as SystemStats }));
  const [nvidia, intel] = [{ key: "1", name: "RTX 5070" }, { key: "2", name: "Arc" }];
  read({ ...nvidia, usage: 3 });
  read({ ...nvidia, usage: 80 });
  read({ ...nvidia, usage: 81 }, { ...intel, usage: 0 });
  read({ ...nvidia, usage: 5 }, { ...intel, usage: 2 });
  read();
  assert.deepEqual(sent, [[nvidia], [nvidia, intel], []]);
});
