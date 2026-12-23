import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Every import of gaming.ts comes from this file: the bridge and React, as far as the polling needs them.
const moduleUrl = new URL("./gaming.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    return context.parentURL === moduleUrl ? { url: import.meta.url, shortCircuit: true } : next(specifier, context);
  },
});

type Answer = { fps: number | null; error: string | null };
let calls = 0;
let answer: () => Answer = () => ({ fps: null, error: null });
export const fetchFps = async () => (calls++, answer());
export const createStore = <T>(value: T) => ({ get: () => value, set: (v: T) => void (value = v) });
export const display = {}, settings = {}, gamingKeepsVisible = null, gamingLive = null, normalizeGamingMonitor = null;
/** React's effect of the one component of a test: again only when a dependency changed. */
let last: { deps: unknown[]; stop?: () => void } | null = null;
export function useEffect(run: () => (() => void) | undefined, deps: unknown[]) {
  if (last && deps.every((d, i) => Object.is(d, last!.deps[i]))) return;
  last?.stop?.();
  last = { deps, stop: run() };
}

const focused = new Set<() => void>();
Object.assign(globalThis, {
  window: {
    setInterval: (run: () => void, ms: number) => setInterval(run, ms),
    clearInterval: (id: NodeJS.Timeout) => clearInterval(id),
    addEventListener: (_: string, run: () => void) => focused.add(run),
    removeEventListener: (_: string, run: () => void) => focused.delete(run),
  },
});
// Inside a test: gaming.ts imports this file, which must be through by then.
const load = () => import("./gaming.ts");

/** How many reads the next `seconds` bring. */
async function reads(t: { mock: { timers: { tick(ms: number): void } } }, seconds: number) {
  const before = calls;
  await new Promise(setImmediate);
  for (let i = 0; i < seconds; i++) {
    t.mock.timers.tick(1000);
    await new Promise(setImmediate);
  }
  return calls - before;
}

test("the readings ask every second for as long as they show, also after an error", async (t) => {
  const { useFpsPolling } = await load();
  t.mock.timers.enable({ apis: ["setInterval"] });
  answer = () => ({ fps: null, error: "no-admin" });
  useFpsPolling(true);
  assert.equal(calls, 1);
  assert.equal(await reads(t, 5), 5);
  assert.equal(focused.size, 0);
  useFpsPolling(false);
  assert.equal(await reads(t, 5), 0);
});

test("the settings stop at the second answer, and ask again on focus, for a new mode and after an unlock", async (t) => {
  const { useFpsPolling, fps } = await load();
  t.mock.timers.enable({ apis: ["setInterval"] });
  last = null;
  calls = 0;
  // As fps.rs answers: the first read of a round starts an attempt and still has the last one's error, the second has its own.
  let error: string | null = null;
  let next: string | null = "no-admin";
  answer = () => {
    const now = { fps: null, error };
    error = next;
    return now;
  };
  useFpsPolling(true, true, "fullscreen 0");
  assert.equal(await reads(t, 10), 1, "one more after the first");
  assert.equal(fps.get().error, "no-admin");

  next = "relogin";
  for (const again of focused) again();
  assert.equal(await reads(t, 10), 1);
  assert.equal(fps.get().error, "relogin", "not the error of the attempt before");

  next = null;
  useFpsPolling(true, true, "always 0");
  assert.equal(await reads(t, 10), 1);
  assert.equal(fps.get().error, null);
  useFpsPolling(true, true, "always 0");
  assert.equal(await reads(t, 10), 0, "a render alone asks nothing");
  useFpsPolling(true, true, "always 1");
  assert.equal(await reads(t, 10), 1);
  assert.equal(calls, 8);

  last!.stop!();
  assert.equal(focused.size, 0);
});
