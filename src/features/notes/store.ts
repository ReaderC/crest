import { createStore } from "../../lib/store";
import { activeNote, createNote, migrateLegacyStorage, migrateNotes, removeNote, upsertNote, type NotesState } from "./model";

// Move the legacy single note (`notch:note`) into `notch:notes` once and drop `notch:note` once stored,
// before the store reads `notch:notes`, so deleting the migrated note leaves nothing in storage or backups.
try {
  migrateLegacyStorage(localStorage, Date.now());
} catch {
  // No storage available (e.g. restricted context): store runs in memory.
}

const none: NotesState = { notes: [], active: null };
/** All notes and the active id, saved as they are typed. Shared across windows by the Notes tool and the bar's Note preview. */
export const notes = createStore<NotesState>(none, { persist: "notes" });
// Nothing saved, nothing written: an empty list could replace the one another window is saving at this moment.
notes.set((s) => (s === none ? s : migrateNotes(s, null, Date.now())));

export const noteActions = {
  /** Creates a new note (or focuses the current empty note) and returns its id. */
  create(): string | null {
    const id = crypto.randomUUID();
    notes.set((s) => createNote(s, id, Date.now()));
    return activeNote(notes.get())?.id ?? null;
  },
  select(id: string) {
    notes.set((s) => (s.active === id || !s.notes.some((n) => n.id === id) ? s : { ...s, active: id }));
  },
  setTitle(id: string, title: string) {
    notes.set((s) => upsertNote(s, id, { title }, Date.now()));
  },
  setBody(id: string, body: string) {
    notes.set((s) => upsertNote(s, id, { body }, Date.now()));
  },
  remove(id: string) {
    notes.set((s) => removeNote(s, id));
  },
};
