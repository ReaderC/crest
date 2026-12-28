import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_NOTES,
  TITLE_LIMIT,
  TOTAL_LIMIT,
  activeNote,
  cleanTitle,
  createNote,
  isEmptyNote,
  migrateLegacyStorage,
  migrateNotes,
  noteBarLine,
  notePreview,
  remainingBodyLimit,
  removeNote,
  sortNotes,
  upsertNote,
  type NotesState,
  type StorageLike,
} from "./model.ts";

function memoryStorage(init: Record<string, string>): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(init));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    dump: () => Object.fromEntries(map),
  };
}

test("migrateNotes moves a non-empty legacy note and ignores an empty one", () => {
  const migrated = migrateNotes(null, "Buy milk\nCall Sam", 100);
  assert.equal(migrated.notes.length, 1);
  assert.equal(migrated.active, "legacy");
  assert.equal(migrated.notes[0].title, "");
  assert.equal(migrated.notes[0].body, "Buy milk\nCall Sam");

  const empty = migrateNotes(null, "   \n  ", 100);
  assert.deepEqual(empty, { notes: [], active: null });
});

test("migrateLegacyStorage moves notch:note into notch:notes and removes notch:note", () => {
  const storage = memoryStorage({ "notch:note": JSON.stringify("Old single note") });
  migrateLegacyStorage(storage, 500);
  const dump = storage.dump();
  assert.equal("notch:note" in dump, false);
  const saved = JSON.parse(dump["notch:notes"]) as NotesState;
  assert.equal(saved.notes.length, 1);
  assert.equal(saved.notes[0].body, "Old single note");
});

test("createNote reuses an empty active note and respects MAX_NOTES", () => {
  let state: NotesState = { notes: [], active: null };
  state = createNote(state, "n1", 10);
  assert.equal(state.notes.length, 1);
  assert.equal(state.active, "n1");

  // Reuses empty active note instead of stacking blanks.
  const reused = createNote(state, "n2", 20);
  assert.equal(reused.notes.length, 1);
  assert.equal(reused.active, "n1");

  // Typing allows creating a second note.
  state = upsertNote(state, "n1", { title: "First" }, 15);
  state = createNote(state, "n2", 20);
  assert.equal(state.notes.length, 2);
  assert.equal(state.active, "n2");

  // Hard cap at MAX_NOTES.
  const full: NotesState = {
    active: "0",
    notes: Array.from({ length: MAX_NOTES }, (_, i) => ({
      id: String(i),
      title: `Note ${i}`,
      body: "x",
      createdAt: i,
      updatedAt: i,
    })),
  };
  assert.equal(createNote(full, "extra", 999).notes.length, MAX_NOTES);
});

test("upsertNote creates from empty draft and updates, and TOTAL_LIMIT is shared across notes", () => {
  let state: NotesState = { notes: [], active: null };
  state = upsertNote(state, "draft-1", { body: "Hello" }, 10);
  assert.equal(state.notes.length, 1);
  assert.equal(state.active, "draft-1");
  assert.equal(state.notes[0].body, "Hello");

  state = upsertNote(state, "draft-1", { title: "Line 1\nLine 2" }, 20);
  assert.equal(state.notes[0].title, "Line 1 Line 2");
  assert.equal(cleanTitle("a".repeat(TITLE_LIMIT + 50)).length, TITLE_LIMIT);

  // Shared budget across notes.
  const big: NotesState = {
    active: "b",
    notes: [
      { id: "a", title: "", body: "x".repeat(TOTAL_LIMIT - 10), createdAt: 1, updatedAt: 1 },
      { id: "b", title: "", body: "", createdAt: 2, updatedAt: 2 },
    ],
  };
  assert.equal(remainingBodyLimit(big, "b"), 10);
  // The field keeps to it as it counts, without the markers of the lists it draws; what it gives is kept whole.
  assert.equal(upsertNote(big, "b", { body: "- 1234567890" }, 3).notes[1].body, "- 1234567890");
});

test("a title typed at the shared limit cuts no text, now or at the next start", () => {
  const full: NotesState = {
    active: "a",
    notes: [
      { id: "a", title: "", body: "xyz", createdAt: 1, updatedAt: 1 },
      { id: "b", title: "", body: "x".repeat(TOTAL_LIMIT - 3), createdAt: 1, updatedAt: 1 },
    ],
  };
  const titled = upsertNote(full, "a", { title: "abc" }, 2);
  assert.equal(titled.notes[0].title, "abc");
  for (const state of [titled, migrateNotes(titled, null, 3)]) assert.deepEqual(state.notes.map((n) => n.body.length), [3, TOTAL_LIMIT - 3]);
});

test("removeNote selects neighbor in display order and clears active on last note", () => {
  let state: NotesState = {
    active: "b",
    notes: [
      { id: "a", title: "A", body: "", createdAt: 1, updatedAt: 10 },
      { id: "b", title: "B", body: "", createdAt: 2, updatedAt: 30 },
      { id: "c", title: "C", body: "", createdAt: 3, updatedAt: 20 },
    ],
  };
  assert.deepEqual(sortNotes(state.notes).map((n) => n.id), ["b", "c", "a"]);
  state = removeNote(state, "b");
  assert.equal(state.active, "c");
  state = removeNote(state, "c");
  assert.equal(state.active, "a");
  state = removeNote(state, "a");
  assert.deepEqual(state, { notes: [], active: null });
  assert.equal(activeNote(state), null);
});

test("noteBarLine prefers active title and falls back to first body line", () => {
  const withTitle: NotesState = {
    active: "n1",
    notes: [{ id: "n1", title: "Shopping", body: "- Milk", createdAt: 1, updatedAt: 1 }],
  };
  assert.equal(noteBarLine(withTitle), "Shopping");

  const bodyOnly: NotesState = {
    active: "n1",
    notes: [{ id: "n1", title: "", body: "\n  - Buy coffee\nSecond", createdAt: 1, updatedAt: 1 }],
  };
  assert.equal(noteBarLine(bodyOnly), "- Buy coffee");
  assert.equal(notePreview(bodyOnly.notes[0]), "- Buy coffee");
  assert.equal(isEmptyNote({ title: " ", body: "\n" }), true);
  assert.equal(noteBarLine("broken"), "");
});
