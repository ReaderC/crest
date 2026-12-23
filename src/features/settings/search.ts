/*
 * Settings search: matching and ranking over the rows read from the rendered pages
 * (SettingsView). Each text comes in the interface language and in English, so
 * "theme" also finds "Themen" in German.
 */

export type SearchText = { label: string; hint: string; group: string };
export type SearchEntry = SearchText & { en: SearchText };
/** An entry's texts folded once (foldEntry), which searchSettings matches on. */
export type Folded = { folded: { label: string; all: string } };

/** Lower case without accents (only Latin, Greek and Cyrillic combining marks: Devanagari vowel signs stay), ß as ss. */
export const fold = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");

/** The entry with its texts folded, done once when the rows are read instead of on every keystroke. */
export function foldEntry<T extends SearchEntry>(e: T): T & Folded {
  const label = fold(`${e.label} ${e.en.label}`);
  return { ...e, folded: { label, all: `${label} ${fold(`${e.hint} ${e.group} ${e.en.hint} ${e.en.group}`)}` } };
}

/** Entries where every word of the query is in the label, hint or group; more words in the label rank higher, ties keep their order. */
export function searchSettings<T extends Folded>(entries: T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries
    .map((e) => ({ e, ok: words.every((w) => e.folded.all.includes(w)), score: words.filter((w) => e.folded.label.includes(w)).length }))
    .filter((x) => x.ok)
    .sort((a, b) => b.score - a.score) // Array.prototype.sort is stable.
    .map((x) => x.e);
}
