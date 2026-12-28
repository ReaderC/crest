import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clickAction } from "./click.ts";

const text = { thumbnail: null };
const image = { thumbnail: "data:image/png;base64,AAAA" };

test("an image opens its preview, with paste on or off", () => {
  assert.equal(clickAction(image, { paste: false, hidden: false }), "preview");
  assert.equal(clickAction(image, { paste: true, hidden: false }), "preview");
});

test("text, links and files copy, or paste with Paste directly on", () => {
  assert.equal(clickAction(text, { paste: false, hidden: false }), "copy");
  assert.equal(clickAction(text, { paste: true, hidden: false }), "paste");
});

test("presentation mode hides the image, so a click copies it without a preview", () => {
  assert.equal(clickAction(image, { paste: false, hidden: true }), "copy");
});

test("every click that copies or pastes says whether it is a double click's second, which would do it to the entry that slid under it", () => {
  const view = readFileSync(join(import.meta.dirname, "ClipboardView.tsx"), "utf8");
  const calls = [...view.matchAll(/void pick\(([^()]*)\)/g)].map((m) => m[1]!);
  assert.equal(calls.filter((args) => args.endsWith(", e.detail > 1")).length, 3, "a card, the button on an image's card and the one under its preview");
  // The entry whose preview could not be built: no click of its own.
  assert.deepEqual(calls.filter((args) => !args.includes("e.detail")), ["id, pasteOn"]);
});

test("presentation mode only copies: the card is hidden, and a paste would show the entry in the app on screen", () => {
  assert.equal(clickAction(text, { paste: true, hidden: true }), "copy");
  assert.equal(clickAction(image, { paste: true, hidden: true }), "copy");
});
