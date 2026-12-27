import { useSyncExternalStore } from "react";

/*
 * The store itself, with its storage and its window passed in: store.ts gives it localStorage and the page's window, and tests a
 * storage and a window of their own (store.ts's imports cannot load outside the app).
 */

export interface Store<T> {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(listener: () => void): () => void;
  /**
   * The state, or with `select` one part of it: the component then draws again only when that part changes. `select` returns a
   * primitive or a part of the state as it is, never an object or array it builds, or React would see a new value on every read.
   */
  use(): T;
  use<S>(select: (state: T) => S): S;
}

/** Keeps a saved value that cannot be used under `<key>.bad`, so a reset does not erase the only copy. */
export function setAside(storage: Pick<Storage, "setItem">, key: string, raw: string | null) {
  try {
    if (raw) storage.setItem(`${key}.bad`, raw);
  } catch {
    // Quota full or no storage: nothing more to do.
  }
}

const plain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;

/**
 * `next` with every part deep-equal to the same part of `prev` swapped for prev's, so a component that selects an unchanged part of a
 * value another window wrote keeps it by reference. Plain objects and arrays only; `next`, fresh from JSON.parse, is changed in place.
 */
export function share<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev;
  if (!(Array.isArray(prev) && Array.isArray(next)) && !(plain(prev) && plain(next))) return next;
  const p = prev as Record<string, unknown>, n = next as Record<string, unknown>;
  const keys = Object.keys(n);
  let same = keys.length === Object.keys(p).length;
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(p, k)) same = false;
    else if ((n[k] = share(p[k], n[k])) !== p[k]) same = false;
  }
  return same ? prev : next;
}

/** Where a persisted store keeps its value, and the window whose `storage` events tell it of another window's write. */
export interface Persist {
  key: string;
  storage: Pick<Storage, "getItem" | "setItem">;
  target?: Pick<Window, "addEventListener" | "removeEventListener">;
  /** What of the state is written, when part of it must never reach disk. */
  write?: (state: never) => unknown;
  /** A saved value joined with the current state, keeping the parts that are never written. */
  read?: (saved: never, current: never) => unknown;
}

/**
 * Minimal global store. With `persist` the state is mirrored to `storage` under `key`, and a write from another window of the app to
 * the same key is adopted, so every Crest window shows one value.
 */
export function makeStore<T>(initial: T, persist: Persist | null): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());
  /** The JSON of the state as last written or read: a write or an event that changes nothing stops before storage and listeners. */
  let lastRaw: string | null = null;
  if (persist) {
    const { key, storage, target } = persist;
    let raw: string | null = null;
    try {
      raw = storage.getItem(key);
      if (raw) {
        const saved = JSON.parse(raw) as T;
        state = (persist.read ? persist.read(saved as never, state as never) : saved) as T;
        lastRaw = raw;
      }
    } catch {
      // Broken entry → continue with the default.
      setAside(storage, key, raw);
    }
    // The value is read when the event comes, so a burst of writes lands on the latest. It is never written back: the writing
    // window already saved it, and writing it again here would bounce it between the windows.
    target?.addEventListener("storage", (e) => {
      if (e.key !== key) return;
      try {
        const now = storage.getItem(key);
        if (now === null || now === lastRaw) return;
        // Parts the other window left alone keep their reference, so a component selecting one of them is not drawn again.
        const saved = JSON.parse(now) as T;
        const next = share(state, (persist.read ? persist.read(saved as never, state as never) : saved) as T);
        lastRaw = now;
        if (next === state) return;
        state = next;
        notify();
      } catch {
        // A broken value from the other window: keep the current state.
      }
    });
  }
  const store: Store<T> = {
    get: () => state,
    set(update) {
      const next = typeof update === "function" ? (update as (prev: T) => T)(state) : update;
      if (next === state) return;
      if (persist) {
        try {
          const raw = JSON.stringify(persist.write ? persist.write(next as never) : next);
          // The same content in a new object (a slider step that rounds to the value it has): nothing to save or draw.
          if (raw === lastRaw && !persist.write) return;
          lastRaw = raw;
          persist.storage.setItem(persist.key, raw);
        } catch {
          // Quota full: the state lives on in memory, so typing and the app keep working; it is just not saved.
        }
      }
      state = next;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    use: ((select?: (state: T) => unknown) => useSyncExternalStore<unknown>(store.subscribe, select ? () => select(store.get()) : store.get)) as Store<T>["use"],
  };
  return store;
}
