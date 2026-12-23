// The tool the notch shows (nav.ts) and when it is picked as the notch opens (useNotchState.ts), under the real rules. Node cannot load
// the rest of what the two import, so the hook hands them this file's fakes instead, as in viewZoom.test.ts. React is one render: the
// states the hook sets are noted, and everything else it keeps in refs and stores.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../lib/storeCore.ts";

const LOADED = ["./nav.ts", "./useNotchState.ts"].map((file) => new URL(file, import.meta.url).href);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!LOADED.includes(context.parentURL ?? "")) return nextResolve(specifier, context);
    return specifier.startsWith("./") ? nextResolve(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
});

// ---------- What nav.ts and useNotchState.ts import ----------

/** The statuses set, with the hold of a hover left out. */
const states: string[] = [];
export const useState = <T>(state: T) => [state, (next: T) => void (typeof next === "string" && states.push(next))];
export const useRef = <T>(current: T) => ({ current });
export const useCallback = <T>(fn: T) => fn;
export const useEffect = () => {};
export const createStore = <T>(initial: T) => makeStore(initial, null);
export const windowKind = "notch", isNotchWindow = true, isNative = true;
export const settingsWindow = {}, setPinned = () => {};
export const settings = { get: () => ({ behavior: { closeDelay: "normal" } }) };
export const closeDelayMs = { normal: 250 }, hoverDelayMs = {}, fullscreen = createStore(false);

const load = async () => {
  Object.assign(globalThis, { window: globalThis, document: { activeElement: null }, HTMLInputElement: class {}, HTMLTextAreaElement: class {}, HTMLElement: class {} });
  const { nav, navigate, openOn, takeOpenTarget } = (await import("./nav.ts")) as typeof import("./nav");
  const { useNotchState, notchOpen } = (await import("./useNotchState.ts")) as typeof import("./useNotchState");
  states.length = 0;
  notchOpen.set(false);
  nav.set({ tabId: "media", section: null });
  return { nav, navigate, openOn, takeOpenTarget, useNotchState, notchOpen };
};

test("the tool is picked as the notch opens: once, with the notch open for whoever asks, before its first render", async () => {
  const { useNotchState, notchOpen } = await load();
  const picks: unknown[] = [];
  const notch = useNotchState({ current: () => (picks.push({ open: notchOpen.get(), rendered: states.includes("open") }), notch.open()) });
  notch.open();
  assert.deepEqual(picks, [{ open: true, rendered: false }]);
  assert.ok(states.includes("open"));
  // Open already, and closing: nothing to pick. The shortcut opens it like the rest.
  notch.open();
  notch.close();
  assert.equal(picks.length, 1);
  notch.toggle();
  assert.equal(picks.length, 2);
});

test("a notice's tool keeps a notch opened by hover until the pointer has been over it (#29), the tool it opens on does not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { nav, navigate, openOn, useNotchState } = await load();
  let pick: () => void = () => navigate("timer", null, false);
  const notch = useNotchState({ current: () => pick() });
  const leave = () => {
    notch.onPointerLeave();
    t.mock.timers.tick(1000);
    return states.at(-1);
  };
  notch.open();
  assert.equal(nav.get().tabId, "timer");
  assert.equal(leave(), "closed");
  pick = () => openOn("whatsnew");
  notch.open();
  assert.equal(nav.get().tabId, "whatsnew");
  assert.equal(leave(), "open");
});

test("the tool already on show is no change, a section always is", async () => {
  const { nav, navigate, notchOpen } = await load();
  let told = 0;
  const off = nav.subscribe(() => told++);
  const tells = (tabId: string, section?: string) => {
    told = 0;
    navigate(tabId, section);
    assert.deepEqual(nav.get(), { tabId, section: section ?? null });
    return told === 1;
  };
  notchOpen.set(true);
  assert.equal(tells("media"), false);
  assert.equal(tells("timer"), true);
  assert.equal(tells("timer"), false);
  assert.equal(tells("timer", "sounds"), true);
  assert.equal(tells("timer", "sounds"), true);
  assert.equal(tells("timer"), true);
  // Closed, the demo bar's panel opens the notch on it.
  notchOpen.set(false);
  assert.equal(tells("timer"), true);
  off();
});

test("a tool asked for before the notch opens is taken once, one asked for while it is open leaves nothing for the next open", async () => {
  const { openOn, takeOpenTarget, notchOpen } = await load();
  openOn("todos");
  assert.equal(takeOpenTarget(), "todos");
  assert.equal(takeOpenTarget(), null);
  notchOpen.set(true);
  openOn("water");
  assert.equal(takeOpenTarget(), null);
});
