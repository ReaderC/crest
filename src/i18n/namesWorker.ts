// The dictionaries the bar's search reads its names from, kept off the bar's thread: the worker answers one list of keys and is ended,
// so the 11 dictionaries go with it (index.ts).
import { en } from "./en";
import { namesIn, type Dict } from "./core";

const others = Object.values(import.meta.glob<Dict>(["./*.json", "!./en.json"], { eager: true, import: "default" }));

self.onmessage = (e: MessageEvent<readonly string[]>) => self.postMessage(namesIn(e.data, [en, ...others]));
