// What a window's start does with the saved notes and with the single note of Crest 1.5.0 and older (#267): the real store.ts, loaded
// again for every window and every start, over a storage that can be full. Node cannot load lib/store, so the hook hands it this file's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../../lib/storeCore.ts";
import { MAX_NOTES, TOTAL_LIMIT, activeNote } from "./model.ts";

const storeUrl = new URL("./store.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(storeUrl)) return next(specifier, context);
    return specifier === "./model" ? next("./model.ts", context) : { url: import.meta.url, shortCircuit: true };
  },
});

export const createStore = <T>(initial: T, { persist }: { persist: string }) => makeStore(initial, { key: `notch:${persist}`, storage: localStorage });

type Saved = Record<string, string>;
/** A localStorage with room for `free` characters more. As the browser's, it counts the keys too and refuses only what makes an entry longer. */
function storageOf(entries: Saved, free = Infinity) {
  const map = new Map(Object.entries(entries));
  const used = () => [...map].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  const room = used() + free;
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem(key: string, value: string) {
      const more = key.length + value.length - (map.has(key) ? key.length + map.get(key)!.length : 0);
      if (more > 0 && used() + more > room) throw new DOMException("full", "QuotaExceededError");
      map.set(key, value);
    },
    removeItem: (key: string) => void map.delete(key),
  };
}

let starts = 0;
/** A window's start over `storage`. */
async function start(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  return (await import(`${storeUrl}?${starts++}`)) as typeof import("./store");
}
const texts = ({ notes }: typeof import("./store")) => notes.get().notes.map((n) => n.body);

const old = "Buy milk. ".repeat(50);
const list = (...bodies: string[]) => JSON.stringify({ notes: bodies.map((body, i) => ({ id: `n${i}`, title: "", body, createdAt: 1, updatedAt: 1 })), active: "n0" });

test("the old note is in the list after the update, or whole in its own entry until the list fits, however full the storage is", async () => {
  for (const before of [[], ["kept"]]) {
    // Room for a second copy; only in the old one's place; for neither; none at all; and past the limit, as two windows can leave it.
    for (const free of [2000, 200, 20, 0, -20]) {
      const saved: Saved = { "notch:note": JSON.stringify(old), "notch:shelf": "x".repeat(5000) };
      if (before.length) saved["notch:notes"] = list(...before);
      const storage = storageOf(saved, free);
      const fits = free > 100;
      for (const n of [1, 2, 3]) {
        assert.deepEqual(texts(await start(storage)), fits ? [old, ...before] : before, `${free} free, start ${n}`);
        assert.equal(storage.getItem("notch:note"), fits ? null : saved["notch:note"], `${free} free, start ${n}`);
      }
      storage.removeItem("notch:shelf");
      assert.deepEqual(texts(await start(storage)), [old, ...before], `${free} free, with room again`);
      assert.deepEqual([...storage.map.keys()], ["notch:notes"]);
    }
  }
});

test("a note written after going back to an older Crest becomes one more note, each time", async () => {
  const storage = storageOf({});
  for (const text of ["first", "second", "third"]) {
    storage.setItem("notch:note", JSON.stringify(text));
    await start(storage);
  }
  const last = await start(storage);
  assert.deepEqual(texts(last), ["third", "second", "first"]);
  assert.equal(activeNote(last.notes.get())?.body, "first", "the open note stays open");
  assert.equal(storage.getItem("notch:note"), null);
});

test("an old note beside a list at its limits, or longer than the limit itself, costs no text", async () => {
  const many = Array.from({ length: MAX_NOTES }, (_, i) => `text ${i}`);
  // The note with lists drawn limits what shows, and saves its markers on top.
  for (const [note, ...before] of [["old", ...many], ["old", "x".repeat(TOTAL_LIMIT)], ["- item\n".repeat(TOTAL_LIMIT / 5)]]) {
    const storage = storageOf({ "notch:note": JSON.stringify(note), ...(before.length && { "notch:notes": list(...before) }) });
    await start(storage);
    assert.deepEqual(texts(await start(storage)).map((t) => t.length), [note, ...before].map((t) => t.length));
  }
});

test("an entry that cannot be read stays as it is, and so does the one beside it", async () => {
  const note = JSON.stringify(old);
  for (const saved of [{ "notch:note": "{broken" }, { "notch:notes": "{broken" }, { "notch:note": "{broken", "notch:notes": list("kept") }, { "notch:note": note, "notch:notes": "{broken" }] as Saved[]) {
    const storage = storageOf(saved);
    await start(storage);
    await start(storage);
    for (const key in saved) assert.equal(storage.getItem(key), saved[key], JSON.stringify(saved));
  }
  // The list is new once something is typed, and the old note joins it at the next start.
  const storage = storageOf({ "notch:note": note, "notch:notes": "{broken" });
  (await start(storage)).noteActions.setBody("draft", "typed");
  assert.deepEqual(texts(await start(storage)), [old, "typed"]);
});

test("windows that start together move the old note once, and one that finds nothing saved writes nothing", async () => {
  const saved: Saved = { "notch:note": JSON.stringify(old), "notch:notes": list("kept") };
  const storage = storageOf(saved);
  // The other window read the storage before this one moved the note, and writes after it.
  const late = storageOf(saved);
  const other = {
    getItem: late.getItem,
    setItem: (key: string, value: string) => [late, storage].forEach((s) => s.setItem(key, value)),
    removeItem: (key: string) => [late, storage].forEach((s) => s.removeItem(key)),
  };
  await start(storage);
  await start(other);
  assert.deepEqual(texts(await start(storage)), [old, "kept"]);
  // It read between the two steps: the list has the note already, and the old entry is still there.
  storage.setItem("notch:note", saved["notch:note"]);
  assert.deepEqual(texts(await start(storage)), [old, "kept"]);
  assert.equal(storage.getItem("notch:note"), null);
  // It read while the old entry was giving its room: neither is there, and an empty list would replace the one about to come.
  const nothing = storageOf({});
  await start(nothing);
  assert.equal(nothing.map.size, 0);
});
