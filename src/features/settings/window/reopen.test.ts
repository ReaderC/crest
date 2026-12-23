// The settings window's side of a close and a reopen (reopen.ts), with the real bridge over a bus in place of Tauri's events. Node
// cannot load the settings' views and stores, so the hook hands reopen.ts this file's stores instead, as in themes/store.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { shareStores, type Transport } from "../../../lib/bridge.ts";
import { OPEN_EVENT } from "../../../lib/bridgeRules.ts";
import { makeStore } from "../../../lib/storeCore.ts";

const REOPEN = new URL("./reopen.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL !== REOPEN) return nextResolve(specifier, context);
    return specifier.startsWith("../../../lib/bridge") ? nextResolve(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
});

const store = <T>(value: T) => makeStore<T>(value, null);

// ---------- What reopen.ts imports ----------

export const nav = store<{ tabId: string; section: string | null }>({ tabId: "media", section: null });
export const settingsQuery = store<string | null>(null);
export const savedPage = store({ scope: "notch", notch: "general" });
export const install = store<{ phase: string; staged: unknown; error: string | null }>({ phase: "idle", staged: null, error: null });
export const soundFileError = store<string | null>(null);
export const requestFailed = store(false);
export const downloadFailed = store<string | null>(null);
export const engine = store<{ wheel: boolean } | null>(null);
export const fps = store<{ value: number | null; error: string | null }>({ value: null, error: null });
const forgotten: string[] = [];
export const forgetSchema = () => void forgotten.push("schema");
export const forgetSetup = () => void forgotten.push("setup");
export const forgetLinkedPage = () => void forgotten.push("linked page");
export const stopNotices = () => void forgotten.push("sounds");
const update = store("idle");
export const sharedStores = { update };

/** One bus for the notch and the settings window: an emit reaches every handler of its event at once. */
function bus(): Transport {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  return {
    emit(event, payload) {
      [...(handlers.get(event) ?? [])].forEach((h) => h(payload));
    },
    listen(event, handler) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
      return () => void handlers.get(event)!.delete(handler);
    },
  };
}

/** The page on `t`, as main.tsx starts it, and what it was told to do. */
async function page(t: Transport): Promise<string[]> {
  const { followNotch } = (await import("./reopen.ts")) as typeof import("./reopen");
  const told: string[] = [];
  followNotch(t, { close: () => void told.push("close"), reopen: () => void told.push("reopen") });
  return told;
}

test("the page closes once per close and reopens only after one; the first open is neither", async () => {
  const t = bus();
  const told = await page(t);
  for (const open of [true, false, false, "x", true, true]) t.emit(OPEN_EVENT, open);
  assert.deepEqual(told, ["close", "reopen"]);
});

test("a window that opens again keeps nothing of its last use, except a plugin still installing", async () => {
  const t = bus();
  await page(t);
  const own = { nav, settingsQuery, savedPage, install, soundFileError, requestFailed, downloadFailed, engine, fps };
  const values = () => Object.entries(own).map(([name, s]) => [name, s.get()]);
  const fresh = values();
  nav.set({ tabId: "setup", section: "updates" });
  settingsQuery.set("dock");
  savedPage.set({ scope: "pomelo", notch: "updates" });
  install.set({ phase: "confirm", staged: { token: "1" }, error: null });
  soundFileError.set("format");
  requestFailed.set(true);
  downloadFailed.set("No connection");
  engine.set({ wheel: false });
  fps.set({ value: null, error: "no-admin" });
  forgotten.length = 0;
  t.emit(OPEN_EVENT, false);
  assert.deepEqual(values(), fresh);
  assert.deepEqual(forgotten, ["schema", "setup", "linked page", "sounds"]);

  t.emit(OPEN_EVENT, true);
  install.set({ phase: "busy", staged: null, error: null });
  t.emit(OPEN_EVENT, false);
  assert.equal(install.get().phase, "busy");
});

test("a window that opens again gets the notch's values again, each once", async () => {
  const t = bus();
  // The notch's side, as startSettingsBridge (shared.ts) has it: a close stops the sharing, which waits for the next hello.
  const notch = { update: store("idle") };
  let stop = shareStores(t, notch);
  t.listen(OPEN_EVENT, (open) => {
    if (open !== false) return;
    stop();
    stop = shareStores(t, notch);
  });
  await page(t);
  notch.update.set("available");
  assert.equal(update.get(), "available");
  t.emit(OPEN_EVENT, false);
  notch.update.set("downloading");
  assert.equal(update.get(), "available"); // nothing goes to a closed window
  t.emit(OPEN_EVENT, true);
  assert.equal(update.get(), "downloading");
  let came = 0;
  update.subscribe(() => came++);
  notch.update.set("ready");
  assert.equal(update.get(), "ready");
  assert.equal(came, 1);
});
