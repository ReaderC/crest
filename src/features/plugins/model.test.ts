import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveMaterial } from "../themes/material.ts";
import { BUILT_IN_THEMES, resolveTheme } from "../themes/themes.ts";
import { ICON_NAMES, NOTICE_MAX, NOTICE_WINDOW_MS, PART_ENTRIES, PART_MAX, PART_TEXT, THEME_TOKENS, addedPermissions, allowNotice, clampSize, pageVars, parseRequest, partEntries, permitted, plainText, pluginOf, toolId, type PluginManifest } from "./model.ts";

const msg = (o: Record<string, unknown>) => parseRequest({ crest: 1, id: 7, ...o });

test("not a Crest message is ignored", () => {
  for (const bad of [null, "x", 1, [], { crest: 2, id: 1, type: "hello" }, { id: 1, type: "hello" }, { crest: 1, type: "hello" }, { crest: 1, id: -1, type: "hello" },
    { crest: 1, id: 1.5, type: "hello" }, { crest: 1, id: "", type: "hello" }, { crest: 1, id: "x".repeat(65), type: "hello" }, new Map()]) {
    assert.deepEqual(parseRequest(bad), { kind: "ignore" }, JSON.stringify(bad));
  }
  // A class instance is not a plain message.
  class Fake { crest = 1; id = 1; type = "hello"; }
  assert.deepEqual(parseRequest(new Fake()), { kind: "ignore" });
});

test("unknown types and fields are refused", () => {
  assert.deepEqual(msg({ type: "readFile", path: "C:/x" }), { kind: "error", id: 7, error: "unknown-type" });
  assert.deepEqual(msg({ type: "__proto__" }), { kind: "error", id: 7, error: "unknown-type" });
  assert.deepEqual(msg({ type: "toString" }), { kind: "error", id: 7, error: "unknown-type" });
  assert.deepEqual(msg({ type: 5 }), { kind: "error", id: 7, error: "unknown-type" });
  assert.deepEqual(msg({ type: "hello", plugin: "other" }), { kind: "error", id: 7, error: "bad-field" });
  assert.deepEqual(msg({ type: "storage.get", key: "a", id2: 1 }), { kind: "error", id: 7, error: "bad-field" });
});

test("fields are checked", () => {
  assert.equal(msg({ type: "hello" }).kind, "ok");
  assert.equal(parseRequest({ crest: 1, id: "a-1", type: "theme" }).kind, "ok");
  assert.equal(msg({ type: "storage.get", key: "count" }).kind, "ok");
  for (const key of ["", 1, null, "k".repeat(129)]) assert.equal(msg({ type: "storage.get", key }).kind, "error", String(key));
  assert.equal(msg({ type: "storage.set", key: "a" }).kind, "error", "a value is needed");
  assert.equal(msg({ type: "storage.set", key: "a", value: "x".repeat(40_000) }).kind, "error", "value over the cap");
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.equal(msg({ type: "storage.set", key: "a", value: cyclic }).kind, "error");
  const set = msg({ type: "storage.set", key: "a", value: { at: new Date(0), n: 1 } });
  assert.ok(set.kind === "ok" && set.req.type === "storage.set");
  if (set.kind === "ok" && set.req.type === "storage.set") assert.deepEqual(set.req.value, { at: "1970-01-01T00:00:00.000Z", n: 1 });
  assert.equal(msg({ type: "fetch", url: "https://api.github.com/zen" }).kind, "ok");
  assert.equal(msg({ type: "fetch", url: "https://x", method: "POST", headers: { accept: "text/plain" }, body: "{}" }).kind, "ok");
  assert.equal(msg({ type: "fetch", url: "https://x", method: "TRACE" }).kind, "error");
  assert.equal(msg({ type: "fetch", url: "https://x", headers: { a: 1 } }).kind, "error");
  assert.equal(msg({ type: "fetch", url: "https://x", headers: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`h${i}`, "v"])) }).kind, "error");
  assert.equal(msg({ type: "fetch", url: "https://x", body: "x".repeat(70_000) }).kind, "error");
  assert.equal(msg({ type: "fetch" }).kind, "error");
  assert.equal(msg({ type: "notify", title: "Done" }).kind, "ok");
  assert.equal(msg({ type: "notify", title: "" }).kind, "error");
  assert.equal(msg({ type: "notify", title: "x".repeat(81) }).kind, "error");
  assert.equal(msg({ type: "resize", w: 400, h: 300 }).kind, "ok");
  assert.equal(msg({ type: "resize", w: Infinity, h: 300 }).kind, "error");
  assert.equal(msg({ type: "resize", w: "400", h: 300 }).kind, "error");
  assert.equal(msg({ type: "part", entries: [] }).kind, "ok");
  assert.equal(msg({ type: "part" }).kind, "error");
  assert.equal(msg({ type: "part", entries: { length: 0 } }).kind, "error");
});

const NOW = Date.UTC(2026, 11, 28);
const inHours = (h: number) => NOW + h * 3_600_000;

test("crest.part keeps each entry's text, progress and end, the text cleaned like a notice's", () => {
  assert.deepEqual(partEntries([{ text: " Low\u{202E}\n17:54 ", until: inHours(1) }, { progress: 40, until: inHours(2) }, { text: "Tests", progress: 0, until: inHours(2) }], NOW), [
    { text: "Low 17:54", progress: null, until: inHours(1) },
    { text: null, progress: 40, until: inHours(2) },
    { text: "Tests", progress: 0, until: inHours(2) },
  ]);
  assert.deepEqual(partEntries([], NOW), []);
  const most = Array.from({ length: PART_ENTRIES }, (_, i) => ({ text: "x".repeat(PART_TEXT), until: inHours(i + 1) }));
  assert.equal(partEntries(most, NOW)?.length, 64);
  assert.equal(partEntries([{ text: "x", until: inHours(14 * 24) }], NOW)?.length, 1);
});

test("crest.part refuses every entry when one is wrong", () => {
  const good = { text: "Low 17:54", until: inHours(1) };
  const bad: Record<string, unknown[]> = {
    "a text over 48 characters": [{ text: "x".repeat(49), until: inHours(1) }],
    "out of order": [{ text: "b", until: inHours(2) }, good],
    "over already": [{ text: "a", until: NOW }, good],
    "beyond 14 days": [good, { text: "z", until: inHours(14 * 24) + 1 }],
    "no end": [{ text: "a" }],
    "an end that is no time": [{ text: "a", until: Infinity }],
    "an end as text": [{ text: "a", until: "2026-12-28T17:54Z" }],
    "nothing to show": [{ until: inHours(1) }],
    "a text of control characters alone": [{ text: "\u{202E}\u{0007} ", until: inHours(1) }],
    "progress out of range": [{ progress: 101, until: inHours(1) }],
    "progress as text": [{ progress: "40", until: inHours(1) }],
    "an icon of its own": [{ ...good, icon: "battery" }],
    "more than 64": Array.from({ length: 65 }, (_, i) => ({ text: "x", until: inHours(i + 1) })),
    "not an object": ["Low 17:54"],
    "a hole": Object.assign([], { 1: good }),
  };
  for (const [why, entries] of Object.entries(bad)) assert.equal(partEntries(entries, NOW), null, why);
});

test("crest.part in the page's script sends a message Crest takes", () => {
  const sdk = readFileSync(new URL("../../../src-tauri/src/plugins/sdk.js", import.meta.url), "utf8");
  const sent: unknown[] = [];
  const window: { addEventListener(): void; crest?: { part(entries: unknown[]): Promise<void> } } = { addEventListener() {} };
  new Function("window", "document", "MutationObserver", "parent", sdk)(window, {}, class { observe() {} }, { postMessage: (m: unknown) => sent.push(m) });
  const entries = [{ text: "Low 17:54", until: inHours(1) }];
  void window.crest!.part(entries);
  const p = parseRequest(sent[0]);
  assert.ok(p.kind === "ok");
  assert.deepEqual(p.req, { type: "part", entries });
});

test("permissions", () => {
  const m: PluginManifest = { id: "a-b", name: "A", version: "1.0.0", author: "", description: "", icon: "puzzle", entry: "index.html", size: { w: 400, h: 300 }, permissions: { network: [], storage: false, notices: false, part: false } };
  const req = (o: Record<string, unknown>) => { const p = msg(o); assert.ok(p.kind === "ok"); return p.req; };
  assert.equal(permitted(req({ type: "hello" }), m), true);
  assert.equal(permitted(req({ type: "storage.keys" }), m), false);
  assert.equal(permitted(req({ type: "fetch", url: "https://x" }), m), false);
  assert.equal(permitted(req({ type: "notify", title: "x" }), m), false);
  assert.equal(permitted(req({ type: "part", entries: [] }), m), false);
  const all = { ...m, permissions: { network: ["x.com"], storage: true, notices: true, part: true } };
  assert.equal(permitted(req({ type: "storage.keys" }), all), true);
  assert.equal(permitted(req({ type: "fetch", url: "https://x" }), all), true);
  assert.equal(permitted(req({ type: "notify", title: "x" }), all), true);
  assert.equal(permitted(req({ type: "part", entries: [] }), all), true);
});

test("an update marks what the installed version did not ask for", () => {
  const asks = (o = {}) => ({ network: [], storage: false, notices: false, part: false, ...o });
  // A first install has nothing to compare with.
  assert.deepEqual(addedPermissions(asks({ storage: true, part: true }), null), []);
  assert.deepEqual(addedPermissions(asks({ storage: true, part: true }), asks({ storage: true })), ["part"]);
  assert.deepEqual(addedPermissions(asks({ network: ["a.com", "b.com"], notices: true }), asks({ network: ["a.com"] })), ["network", "notices"]);
  // The same or less is not new.
  assert.deepEqual(addedPermissions(asks({ network: ["a.com"] }), asks({ network: ["b.com", "a.com"], storage: true, part: true })), []);
});

test("sizes, ids, notices, text", () => {
  assert.deepEqual(clampSize(10, 10_000), { w: 320, h: 540 });
  assert.deepEqual(clampSize(500.4, 300.6), { w: 500, h: 301 });
  assert.equal(toolId("hello-crest"), "plugin:hello-crest");
  assert.equal(pluginOf("plugin:hello-crest"), "hello-crest");
  assert.equal(pluginOf("timer"), null);
  const times: number[] = [];
  for (let i = 0; i < NOTICE_MAX; i++) assert.equal(allowNotice(times, i), true);
  assert.equal(allowNotice(times, 10), false);
  assert.equal(allowNotice(times, NOTICE_WINDOW_MS), true);
  const parts: number[] = [];
  for (let i = 0; i < 10; i++) assert.equal(allowNotice(parts, i, PART_MAX), true);
  assert.equal(allowNotice(parts, 10, PART_MAX), false);
  assert.equal(plainText(" a\u{202E}b\nc\u{0007} "), "a b c");
});

test("a page gets the theme's own accent, and no colour is left to <html>, which blends for 500 ms after a change", () => {
  for (const t of BUILT_IN_THEMES) {
    for (const theme of [resolveTheme(t), resolveMaterial(t)]) {
      const vars = pageVars(theme);
      assert.equal(vars["--accent"], theme.vars["--theme-accent"], t.id);
      for (const k of THEME_TOKENS) assert.ok(vars[`--color-${k}`], `${t.id}: ${k}`);
      for (const k of Object.keys(theme.roles)) assert.ok(THEME_TOKENS.includes(k.slice("--color-".length)), `${t.id}: ${k} reaches no page`);
    }
  }
});

test("the API's first 16 colours stay, and the docs name every key of a theme", () => {
  assert.deepEqual(THEME_TOKENS.slice(0, 16), [
    "accent", "label", "label-2", "label-3", "label-4", "fill-1", "fill-2", "fill-3", "separator", "elevated", "notch", "link", "green", "orange", "red", "yellow",
  ]);
  const docs = readFileSync(new URL("../../../docs/plugins.md", import.meta.url), "utf8");
  const listed = /crest\.theme\(\);\s+\/\/ \{([^}]+)\}/.exec(docs)![1];
  assert.deepEqual(listed.match(/[a-z][a-z\d-]*/g), ["design", ...THEME_TOKENS, "font"]);
});

test("every colour a page gets is registered, so it reads as rgb(), and has a forced colour", () => {
  const css = readFileSync(new URL("../themes/themes.css", import.meta.url), "utf8");
  const forced = /@media \(forced-colors: active\) \{([\s\S]*?)\n\}/.exec(css)![1];
  // The accent points at --accent, which global.css registers.
  for (const k of THEME_TOKENS.filter((k) => k !== "accent")) {
    assert.ok(css.includes(`@property --color-${k} { syntax: "<color>"`), `${k} is not registered`);
    assert.ok(new RegExp(`--color-${k}: [^;]+ !important;`).test(forced), `${k} has no forced colour`);
  }
});

test("icon names match the Rust list and the docs", () => {
  const rust = readFileSync(new URL("../../../src-tauri/src/notify_wire.rs", import.meta.url), "utf8");
  const block = /pub const ICONS: &\[&str\] = &\[([\s\S]*?)\];/.exec(rust)![1];
  assert.deepEqual([...block.matchAll(/"([a-z]+)"/g)].map((m) => m[1]), [...ICON_NAMES]);
  const docs = readFileSync(new URL("../../../docs/plugins.md", import.meta.url), "utf8");
  const listed = /^## Icons\s+(.+)$/m.exec(docs)![1];
  assert.deepEqual([...listed.matchAll(/`([a-z]+)`/g)].map((m) => m[1]), [...ICON_NAMES]);
});
