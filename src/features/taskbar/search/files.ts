// Files and folders in the bar's search: the rows for what Windows' index found (src-tauri/src/file_search.rs), and a search
// that asks only for the last text typed and drops late answers to older text. Pure.

import type { FoundFile } from "../../../platform/services.ts";
import { fold } from "../../settings/search.ts";
import type { Hit } from "./model.ts";

/** The folder a path is in, for the row's second line. */
const parentOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"))) || path;

/** The rows for the found items, names starting with the text first (the index's newest-first order otherwise). */
export function fileHits(found: readonly FoundFile[], query: string): Hit[] {
  const first = fold(query).split(/\s+/).filter(Boolean)[0] ?? "";
  return [...found]
    .sort((a, b) => Number(!fold(a.name).startsWith(first)) - Number(!fold(b.name).startsWith(first)))
    .map((f) => ({
      key: `file:${f.path}`,
      kind: "file",
      title: f.name,
      subtitle: parentOf(f.path),
      icon: { file: f.path, folder: f.folder },
      action: { do: "file", path: f.path },
      alt: { do: "reveal", path: f.path },
    }));
}

/** How long a search holds up the next one, in ms. Most end sooner; one that takes seconds must not keep the next waiting. */
const QUICK = 400;

/**
 * How long the typing pauses before a text is asked, in ms. When none of its parts between spaces and digits is over two letters
 * ("ho", "mp4", "2025"), Windows reads many names or all of them, for seconds, even once the text has changed (file_search.rs): it
 * waits longer for the next key. A Chinese, Japanese or Korean character is a word already.
 */
export function pause(q: string): number {
  const longest = q.split(/[\s\d]+/).reduce((most, part) => Math.max(most, /[\u2e80-\uffff]/.test(part) ? 3 : part.length), 0);
  return longest > 2 ? 120 : longest > 1 ? 250 : 400;
}

/**
 * A search that asks `find` only for the last text, once the typing pauses and the search before it has ended (or had QUICK ms:
 * the index answers one at a time soonest), and hands `deliver` only the answer for the text asked last: an older search that
 * answers late never shows. No text empties the files at once, and a text still waiting once the panel is `closed` is dropped. The
 * same text given again is asked only if it was dropped.
 */
export function latestSearch(find: (q: string) => Promise<FoundFile[]>, deliver: (q: string, found: FoundFile[]) => void, closed: () => boolean): (q: string) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: { q: string } | undefined;
  let before: Promise<unknown> = Promise.resolve();
  return (q) => {
    if (q === latest?.q) return;
    clearTimeout(timer);
    const ask = (latest = { q });
    if (!q.trim()) return deliver(q, []);
    timer = setTimeout(async () => {
      await before;
      if (ask !== latest) return;
      if (closed()) return void (latest = undefined);
      const search = find(q);
      before = Promise.race([search.catch(() => {}), new Promise((done) => setTimeout(done, QUICK))]);
      search.then(
        (found) => ask === latest && deliver(q, found),
        () => ask === latest && deliver(q, []),
      );
    }, pause(q));
  };
}
