import { test } from "node:test";
import assert from "node:assert/strict";
import { altGrRisk, combinations, conflicts, launcherKeys, keycaps, label, normalize, parse, record, textStep, toolConflicts, type KeyLike } from "./hotkeys.ts";

const key = (code: string, mods: Partial<KeyLike> = {}): KeyLike => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test("parse accepts any order and case and gives the fixed order back", () => {
  assert.deepEqual(parse("alt+CONTROL+KeyK"), { mods: ["Ctrl", "Alt"], key: "KeyK" });
  assert.equal(normalize("open", "shift+win+ctrl+Digit1"), "Ctrl+Shift+Win+Digit1");
  assert.equal(normalize("open", "Super+Space"), "Win+Space");
});

test("parse rejects repeats, gaps, unknown keys and a modifier as the key", () => {
  for (const bad of ["Ctrl+Ctrl+KeyK", "Ctrl++KeyK", "Ctrl+Alt", "Ctrl+K", "Ctrl+IntlBackslash", "Ctrl+Key K", "", "   "]) assert.equal(parse(bad), null, bad);
});

test("a key alone is only allowed for F1 to F24", () => {
  assert.equal(normalize("open", "F9"), "F9");
  assert.equal(normalize("open", "F24"), "F24");
  assert.equal(normalize("open", "F25"), "");
  assert.equal(normalize("open", "KeyK"), "");
  assert.equal(normalize("hide", "Space"), "");
});

test("the resize shortcut needs Alt and one more modifier", () => {
  assert.equal(normalize("resize", "Ctrl+Alt+Arrows"), "Ctrl+Alt+Arrows");
  assert.equal(normalize("resize", "Alt+Arrows"), "");
  assert.equal(normalize("resize", "Ctrl+Shift+Arrows"), "");
  assert.equal(normalize("resize", "Ctrl+Alt+KeyK"), "");
  assert.equal(normalize("open", "Ctrl+Alt+Arrows"), "");
  assert.deepEqual(combinations("resize", "Alt+Shift+Arrows"), ["Alt+Shift+ArrowLeft", "Alt+Shift+ArrowRight", "Alt+Shift+ArrowUp", "Alt+Shift+ArrowDown"]);
});

test("recording a key press", () => {
  assert.equal(record("open", key("ControlLeft", { ctrlKey: true })), null);
  assert.deepEqual(record("open", key("KeyK", { ctrlKey: true, altKey: true })), { text: "Ctrl+Alt+KeyK" });
  // German layout: the key in the US Y place types z. Windows saves what was typed, a Mac the place.
  assert.deepEqual(record("open", key("KeyY", { key: "z", ctrlKey: true, altKey: true }), true), { text: "Ctrl+Alt+KeyZ" });
  assert.deepEqual(record("open", key("KeyY", { key: "z", ctrlKey: true, altKey: true })), { text: "Ctrl+Alt+KeyY" });
  assert.deepEqual(record("open", key("Digit1", { key: "&", ctrlKey: true, altKey: true }), true), { text: "Ctrl+Alt+Digit1" });
  assert.deepEqual(record("open", key("KeyK")), { error: "need-modifier" });
  assert.deepEqual(record("open", key("F5")), { text: "F5" });
  assert.deepEqual(record("hide", key("IntlRo", { ctrlKey: true })), { error: "unsupported-key" });
  assert.deepEqual(record("resize", key("ArrowUp", { ctrlKey: true, altKey: true })), { text: "Ctrl+Alt+Arrows" });
  assert.deepEqual(record("resize", key("ArrowUp", { ctrlKey: true })), { error: "resize-modifiers" });
  assert.deepEqual(record("resize", key("KeyK", { ctrlKey: true, altKey: true })), { error: "resize-arrow" });
});

test("conflicts: the later shortcut yields to the earlier one", () => {
  assert.deepEqual(conflicts({ open: "Ctrl+Alt+Space", hide: "alt+ctrl+Space", resize: "", find: "", mic: "", search: "", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" }), { open: null, hide: "open", resize: null, find: null, mic: null, search: null, todoDone: null, translateSelection: null, translateOcr: null, ocr: null });
  // One arrow of the resize shortcut taken is enough.
  assert.deepEqual(conflicts({ open: "Ctrl+Alt+ArrowLeft", hide: "", resize: "Ctrl+Alt+Arrows", find: "", mic: "", search: "", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" }), { open: null, hide: null, resize: "open", find: null, mic: null, search: null, todoDone: null, translateSelection: null, translateOcr: null, ocr: null });
  assert.equal(conflicts({ open: "Ctrl+Alt+Space", hide: "", resize: "", find: "", mic: "", search: "ctrl+alt+Space", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" }).search, "open");
  assert.equal(conflicts({ open: "Ctrl+Alt+Space", hide: "", resize: "", find: "", mic: "", search: "", todoDone: "ctrl+alt+Space", translateSelection: "", translateOcr: "", ocr: "" }).todoDone, "open");
  // Find on screen, microphone mute, bar search and todoDone come in order.
  assert.deepEqual(conflicts({ open: "", hide: "Ctrl+Alt+KeyF", resize: "", find: "Ctrl+Alt+KeyF", mic: "", search: "", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" }), { open: null, hide: null, resize: null, find: "hide", mic: null, search: null, todoDone: null, translateSelection: null, translateOcr: null, ocr: null });
  assert.deepEqual(conflicts({ open: "", hide: "", resize: "", find: "Ctrl+Alt+KeyF", mic: "Ctrl+Alt+KeyF", search: "", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" }), { open: null, hide: null, resize: null, find: null, mic: "find", search: null, todoDone: null, translateSelection: null, translateOcr: null, ocr: null });
  // Invalid or unset ones collide with nothing.
  assert.deepEqual(conflicts({ open: "", hide: "", resize: "", find: "", mic: "", search: "", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" }), { open: null, hide: null, resize: null, find: null, mic: null, search: null, todoDone: null, translateSelection: null, translateOcr: null, ocr: null });
  assert.deepEqual(conflicts({ open: "KeyK", hide: "KeyK", resize: "", find: "", mic: "", search: "", todoDone: "", translateSelection: "", translateOcr: "", ocr: "" }), { open: null, hide: null, resize: null, find: null, mic: null, search: null, todoDone: null, translateSelection: null, translateOcr: null, ocr: null });
  // The launcher's Alt+N keys, while on, come first.
  assert.deepEqual(conflicts({ open: "Alt+Digit2", hide: "Alt+Digit5", resize: "", find: "", mic: "Alt+Digit1", search: "", todoDone: "Alt+Digit3", translateSelection: "", translateOcr: "", ocr: "" }, launcherKeys(3)), { open: "launcher", hide: null, resize: null, find: null, mic: "launcher", search: null, todoDone: "launcher", translateSelection: null, translateOcr: null, ocr: null });
  assert.deepEqual(launcherKeys(9), ["Alt+Digit1", "Alt+Digit2", "Alt+Digit3", "Alt+Digit4", "Alt+Digit5", "Alt+Digit6"]);
});

test("tool shortcuts yield to Crest's own, the launcher's and an earlier tool's", () => {
  const own = { open: "Ctrl+Alt+Space", hide: "", resize: "Ctrl+Alt+Arrows", find: "Ctrl+Alt+Shift+KeyF", mic: "", search: "", todoDone: "Ctrl+Alt+KeyD", translateSelection: "", translateOcr: "", ocr: "" };
  assert.deepEqual(
    toolConflicts(own, [
      ["clipboard", "Ctrl+Alt+KeyV"],
      ["shelf", "ctrl+alt+Space"],
      ["notes", "Ctrl+Alt+ArrowUp"],
      ["todos", "Ctrl+Alt+KeyV"],
      ["timer", "Alt+Digit1"],
      ["calc", "Ctrl+Alt+KeyD"],
    ], launcherKeys(2)),
    { clipboard: null, shelf: "open", notes: "resize", todos: "tool:clipboard", timer: "launcher", calc: "todoDone" },
  );
  // A tool follows the open shortcut's rules: a letter alone is no shortcut, so it collides with nothing.
  assert.deepEqual(toolConflicts(own, [["clipboard", "KeyV"], ["shelf", "KeyV"]]), { clipboard: null, shelf: null });
  // Crest's own shortcuts never yield to a tool's.
  assert.deepEqual(conflicts({ ...own, hide: "Ctrl+Alt+KeyV" }), { open: null, hide: null, resize: null, find: null, mic: null, search: null, todoDone: null, translateSelection: null, translateOcr: null, ocr: null });
  assert.deepEqual(toolConflicts({ ...own, hide: "Ctrl+Alt+KeyV" }, [["clipboard", "Ctrl+Alt+KeyV"]]), { clipboard: "hide" });
  // A tool whose shortcut yielded holds nothing, so a later tool with another clash points at the real holder.
  assert.deepEqual(toolConflicts(own, [["shelf", "Ctrl+Alt+Space"], ["notes", "Ctrl+Alt+Space"]]), { shelf: "open", notes: "open" });
});

test("Ctrl+Alt with a character key warns about AltGr", () => {
  assert.equal(altGrRisk("open", "Ctrl+Alt+KeyQ"), true);
  assert.equal(altGrRisk("hide", "Ctrl+Alt+Digit2"), true);
  assert.equal(altGrRisk("open", "Ctrl+Alt+Space"), false);
  assert.equal(altGrRisk("open", "Ctrl+Alt+F5"), false);
  assert.equal(altGrRisk("open", "Ctrl+Alt+Shift+KeyQ"), false);
  assert.equal(altGrRisk("open", "Ctrl+Alt+Win+KeyQ"), false);
  assert.equal(altGrRisk("resize", "Ctrl+Alt+Arrows"), false);
  assert.equal(altGrRisk("open", ""), false);
});

test("labels", () => {
  assert.deepEqual(keycaps("Ctrl+Alt+Space"), ["Ctrl", "Alt", "Space"]);
  assert.deepEqual(keycaps("Ctrl+Alt+Arrows", "Arrows"), ["Ctrl", "Alt", "Arrows"]);
  assert.equal(label("Ctrl+Shift+Digit1"), "Ctrl+Shift+1");
  assert.equal(label("Win+Backquote"), "Win+`");
  assert.deepEqual(keycaps(""), []);
});

test("Ctrl + and Ctrl - change a tool's text size and Ctrl 0 resets it, on any layout, without taking AltGr's characters", () => {
  const ev = (k: string, code: string, mods: Partial<KeyLike> = {}) => ({ ...key(code, { ctrlKey: true, ...mods }), key: k });
  assert.equal(textStep(ev("=", "Equal"), false), 1);
  assert.equal(textStep(ev("+", "Equal", { shiftKey: true }), false), 1);
  // German and Italian keyboards have a + key of their own.
  assert.equal(textStep(ev("+", "BracketRight"), false), 1);
  assert.equal(textStep(ev("+", "NumpadAdd"), false), 1);
  assert.equal(textStep(ev("-", "Minus"), false), -1);
  assert.equal(textStep(ev("-", "NumpadSubtract"), false), -1);
  assert.equal(textStep(ev("0", "Digit0"), false), 0);
  // French: the 0 key types à without Shift.
  assert.equal(textStep(ev("à", "Digit0"), false), 0);
  assert.equal(textStep(ev("0", "Numpad0"), false), 0);
  // AltGr is Ctrl+Alt: AltGr+0 types } on some layouts.
  assert.equal(textStep(ev("}", "Digit0", { altKey: true }), false), null);
  assert.equal(textStep(ev("+", "NumpadAdd", { ctrlKey: false }), false), null);
  assert.equal(textStep(ev("a", "KeyA"), false), null);
  // On a Mac it is Cmd.
  assert.equal(textStep(ev("+", "NumpadAdd", { ctrlKey: false, metaKey: true }), true), 1);
  assert.equal(textStep(ev("+", "NumpadAdd"), true), null);
});

test("the text size keys leave Ctrl+Ins on the keypad alone and still grow where the = key types a letter", () => {
  const ev = (k: string, code: string, mods: Partial<KeyLike> = {}) => ({ ...key(code, { ctrlKey: true, ...mods }), key: k });
  // NumLock off: the keypad's 0 is Insert, and Ctrl+Ins copies.
  assert.equal(textStep(ev("Insert", "Numpad0"), false), null);
  // Hindi INSCRIPT puts a vowel sign on the = key.
  assert.equal(textStep(ev("ृ", "Equal"), false), 1);
  assert.equal(textStep(ev("ü", "BracketLeft"), false), null);
});
