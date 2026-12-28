// The Note tool's buttons and the caret (NotesView.tsx, #267), read from the source: keys meant for the note must not reach a button.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const view = readFileSync(join(import.meta.dirname, "NotesView.tsx"), "utf8");
const buttons = (label: string) => view.match(/<(HeaderB|b)utton\b.*?<\/\1utton>/gs)!.filter((b) => b.includes(label));

test("a click on a button that deletes a note leaves the caret where it was, and Tab from the title skips the open note's", () => {
  const bins = buttons('t("Notiz löschen")');
  assert.equal(bins.length, 2);
  for (const bin of bins) {
    assert.match(bin, /onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/);
    // The second press of a double-click is not the answer to the bin's question.
    assert.match(bin, /e\.detail (?:< 2 && handleDeleteCurrent\(\)|> 1\) return;)/);
  }
  assert.match(bins.find((b) => b.includes("handleDeleteCurrent()"))!, /tabIndex=\{-1\}/);
});

test("both New note buttons are off at the most notes there can be, or they would take the caret to the open note's title", () => {
  const more = buttons('t("Neue Notiz")');
  assert.equal(more.length, 2);
  for (const button of more) assert.match(button, /disabled=\{[\w.]+\.length >= MAX_NOTES\}/);
});

test("the caret is back in the note after a click on the open one and after another one is deleted, unless it is in the title", () => {
  assert.match(view, /noteActions\.select\(id\);[^}]*bodyRef\.current\?\.focus\(\);/);
  assert.match(view, /if \(id !== current\?\.id && document\.activeElement !== titleRef\.current\) bodyRef\.current\?\.focus\(\);/);
});

test("Enter and Tab on a list line change nothing where the field would cut the end of what they put back", () => {
  assert.match(view, /if \(edit\.insert && field\.value\.length - \(edit\.to - edit\.from\) \+ edit\.insert\.length > limit\) return;\s*field\.setSelectionRange/);
});
