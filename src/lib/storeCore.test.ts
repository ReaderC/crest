import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStore, share } from "./storeCore.ts";

/** A storage that counts its writes; `map` stands for what another window writes without going through this one. */
function memoryStorage(initial: Record<string, string>) {
  const map = new Map(Object.entries(initial));
  let writes = 0;
  return {
    map,
    get writes() {
      return writes;
    },
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes++;
      map.set(key, value);
    },
  };
}

/** The window as the store sees it: `fire` delivers a `storage` event, as the browser does for another window's write. */
function fakeTarget() {
  const listeners = new Set<(e: StorageEvent) => void>();
  const target = {
    addEventListener: (type: string, listener: (e: StorageEvent) => void) => void (type === "storage" && listeners.add(listener)),
    removeEventListener: (type: string, listener: (e: StorageEvent) => void) => void (type === "storage" && listeners.delete(listener)),
  } as unknown as Pick<Window, "addEventListener" | "removeEventListener">;
  const fire = (e: { key: string | null; newValue: string | null }) => listeners.forEach((l) => l(e as StorageEvent));
  return { target, fire };
}

test("reads the saved value at creation and writes every change", () => {
  const storage = memoryStorage({ "notch:x": '{"n":3}' });
  const s = makeStore({ n: 1 }, { key: "notch:x", storage });
  assert.deepEqual(s.get(), { n: 3 });
  s.set({ n: 4 });
  assert.equal(storage.getItem("notch:x"), '{"n":4}');
});

test("a broken saved value falls back and is set aside", () => {
  const storage = memoryStorage({ "notch:x": "{oops" });
  const s = makeStore({ n: 1 }, { key: "notch:x", storage });
  assert.deepEqual(s.get(), { n: 1 });
  assert.equal(storage.getItem("notch:x.bad"), "{oops");
});

test("adopts another window's write without writing it back", () => {
  const storage = memoryStorage({ "notch:x": '{"n":1}' });
  const { target, fire } = fakeTarget();
  const s = makeStore({ n: 0 }, { key: "notch:x", storage, target });
  let notified = 0;
  s.subscribe(() => notified++);
  // The other window's write, which this window only sees as an event.
  storage.map.set("notch:x", '{"n":2}');
  const before = storage.writes;
  fire({ key: "notch:x", newValue: '{"n":2}' });
  assert.deepEqual(s.get(), { n: 2 });
  assert.equal(notified, 1);
  assert.equal(storage.writes, before);
});

test("reads the current value, so a burst of events collapses to the latest", () => {
  const storage = memoryStorage({ "notch:x": '{"n":1}' });
  const { target, fire } = fakeTarget();
  const s = makeStore({ n: 0 }, { key: "notch:x", storage, target });
  storage.map.set("notch:x", '{"n":5}');
  fire({ key: "notch:x", newValue: '{"n":2}' });
  assert.deepEqual(s.get(), { n: 5 });
});

test("other keys, a cleared storage, a removed key and a broken value change nothing", () => {
  const storage = memoryStorage({ "notch:x": '{"n":1}' });
  const { target, fire } = fakeTarget();
  const s = makeStore({ n: 0 }, { key: "notch:x", storage, target });
  fire({ key: "notch:y", newValue: "{}" });
  fire({ key: null, newValue: null });
  storage.map.set("notch:x", "{broken");
  fire({ key: "notch:x", newValue: "{broken" });
  storage.map.delete("notch:x");
  fire({ key: "notch:x", newValue: null });
  assert.deepEqual(s.get(), { n: 1 });
});

test("a value equal to the current one writes nothing and notifies no one", () => {
  const storage = memoryStorage({ "notch:x": '{"n":1,"a":{"b":2}}' });
  const s = makeStore({ n: 0, a: { b: 0 } }, { key: "notch:x", storage });
  const first = s.get();
  let notified = 0;
  s.subscribe(() => notified++);
  // The same reference, then the same content in new objects (a slider step that rounds to the value it has).
  s.set((v) => v);
  s.set({ n: 1, a: { b: 2 } });
  assert.equal(storage.writes, 0);
  assert.equal(notified, 0);
  assert.equal(s.get(), first);
  s.set({ n: 2, a: { b: 2 } });
  assert.equal(storage.writes, 1);
  assert.equal(notified, 1);
  // Back to what it was: still a change from the value last written.
  s.set({ n: 1, a: { b: 2 } });
  assert.equal(storage.writes, 2);
  assert.equal(notified, 2);
});

test("another window changing one field keeps every other part by reference", () => {
  const saved = { closed: { parts: { clock: true }, order: ["clock", "title"] }, taskbar: { marks: "dot", transparency: 50 }, tools: [{ id: "a", on: true }, { id: "b", on: false }] };
  const storage = memoryStorage({ "notch:x": JSON.stringify(saved) });
  const { target, fire } = fakeTarget();
  const s = makeStore(saved, { key: "notch:x", storage, target });
  const before = s.get();
  storage.map.set("notch:x", JSON.stringify({ ...saved, taskbar: { ...saved.taskbar, transparency: 60 } }));
  fire({ key: "notch:x", newValue: null });
  const after = s.get();
  assert.notEqual(after, before);
  assert.notEqual(after.taskbar, before.taskbar);
  assert.equal(after.taskbar.transparency, 60);
  assert.equal(after.closed, before.closed);
  assert.equal(after.tools, before.tools);
});

test("a selected part stays the same through another window's unrelated change and moves on a related one", () => {
  const saved = { closed: { order: ["clock", "title"] }, taskbar: { transparency: 50 } };
  const storage = memoryStorage({ "notch:x": JSON.stringify(saved) });
  const { target, fire } = fakeTarget();
  const s = makeStore(saved, { key: "notch:x", storage, target });
  // What use(select) does: on each notify, useSyncExternalStore takes select(get()) and draws again only if it is another value.
  const select = (v: typeof saved) => v.closed.order;
  const first = select(s.get());
  const seen: unknown[] = [];
  s.subscribe(() => seen.push(select(s.get())));
  storage.map.set("notch:x", JSON.stringify({ ...saved, taskbar: { transparency: 60 } }));
  fire({ key: "notch:x", newValue: null });
  storage.map.set("notch:x", JSON.stringify({ closed: { order: ["title"] }, taskbar: { transparency: 60 } }));
  fire({ key: "notch:x", newValue: null });
  assert.equal(seen.length, 2);
  assert.equal(seen[0], first);
  assert.notEqual(seen[1], first);
  assert.deepEqual(seen[1], ["title"]);
});

test("an event that brings back the current content notifies no one", () => {
  const storage = memoryStorage({ "notch:x": '{"n":1,"list":[1,2]}' });
  const { target, fire } = fakeTarget();
  const s = makeStore({ n: 0, list: [] as number[] }, { key: "notch:x", storage, target });
  const before = s.get();
  let notified = 0;
  s.subscribe(() => notified++);
  // The same JSON, then the same content written with other spacing.
  fire({ key: "notch:x", newValue: null });
  storage.map.set("notch:x", '{ "n": 1, "list": [1, 2] }');
  fire({ key: "notch:x", newValue: null });
  assert.equal(notified, 0);
  assert.equal(s.get(), before);
});

test("share keeps deep-equal parts and takes changed, added and removed ones", () => {
  const prev = { a: { x: 1 }, b: [1, { y: 2 }], c: 3 } as Record<string, unknown>;
  const next = share(prev, JSON.parse('{"a":{"x":1},"b":[1,{"y":3}],"d":4}') as Record<string, unknown>);
  assert.notEqual(next, prev);
  assert.equal(next.a, prev.a);
  assert.notEqual(next.b, prev.b);
  assert.deepEqual(next, { a: { x: 1 }, b: [1, { y: 3 }], d: 4 });
  assert.equal(share(prev, JSON.parse(JSON.stringify(prev))), prev);
  // An array that only grew keeps its old items but is a new array.
  const list = [{ id: 1 }];
  const grown = share(list, [{ id: 1 }, { id: 2 }]);
  assert.notEqual(grown, list);
  assert.equal(grown[0], list[0]);
});
