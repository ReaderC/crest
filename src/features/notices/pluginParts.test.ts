import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginManifest } from "../plugins/model.ts";
import { keepParts, partNames, partPlugins, pluginPartsNow, withPart, type PluginParts } from "./pluginParts.ts";
import { nextExpiry } from "./scriptParts.ts";

const plugin = (id: string, part = true): PluginManifest => ({
  id, name: id.toUpperCase(), version: "1.0.0", author: "", description: "", icon: "waves", entry: "index.html", size: { w: 400, h: 300 },
  permissions: { network: [], storage: false, notices: false, part },
});
const on = (...ids: string[]) => ids.map((id) => ({ id: `plugin:${id}`, enabled: true }));
const line = (text: string, until: number) => ({ text, progress: null, until });
const texts = (saved: PluginParts, now: number, installed = Object.keys(saved)) => pluginPartsNow(saved, installed.map((id) => plugin(id)), on(...installed), now).map((p) => p.text);

test("the first entry not over yet shows, and each end moves on to the next", () => {
  const saved = { tides: [line("Low 17:54", 100), line("High 00:12", 200)] };
  assert.deepEqual(texts(saved, 0), ["Low 17:54"]);
  assert.deepEqual(texts(saved, 99), ["Low 17:54"]);
  assert.deepEqual(texts(saved, 100), ["High 00:12"]);
  // After the last one the line is gone.
  assert.deepEqual(texts(saved, 200), []);
});

test("the next end is the soonest among the plugins showing", () => {
  const saved = { tides: [line("a", 300), line("b", 400)], build: [line("c", 200), line("d", 500)] };
  const at = (now: number) => nextExpiry(pluginPartsNow(saved, [plugin("tides"), plugin("build")], on("tides", "build"), now));
  assert.deepEqual([at(0), at(200), at(300), at(400), at(500)], [200, 300, 400, 500, null]);
});

test("the icon, the name and what a click opens are the plugin's", () => {
  const [p] = pluginPartsNow({ tides: [{ text: "Low", progress: 40, until: 100 }] }, [plugin("tides")], on("tides"), 0);
  assert.deepEqual([p.text, p.progress, p.icon, p.source, p.open], ["Low", 40, "waves", "TIDES", "plugin:tides"]);
});

test("nothing shows of a plugin switched off, removed or without the permission", () => {
  const saved = { tides: [line("Low", 100)] };
  const show = (installed: PluginManifest[], tools = on("tides")) => pluginPartsNow(saved, installed, tools, 0).length;
  assert.equal(show([plugin("tides")]), 1);
  assert.equal(show([plugin("tides")], [{ id: "plugin:tides", enabled: false }]), 0);
  assert.equal(show([]), 0);
  assert.equal(show([plugin("tides", false)]), 0);
  // An id that every object has: a plugin may be called so, and gave nothing yet.
  assert.deepEqual(pluginPartsNow({}, [plugin("constructor")], on("constructor"), 0), []);
  // A saved value that is no list, as a restored file may hold, must not throw while the row draws.
  assert.deepEqual(pluginPartsNow({ tides: "Low" } as unknown as PluginParts, [plugin("tides")], on("tides"), 0), []);
});

test("the plugins that may show a part are the ones on with the permission, in the tools' order; the settings name them on or off", () => {
  const installed = [plugin("tides"), plugin("notes", false), plugin("build"), plugin("rest")];
  const tools = [{ id: "timer", enabled: true }, ...on("build", "notes"), { id: "plugin:rest", enabled: false }, ...on("tides", "gone")];
  assert.deepEqual(partPlugins(installed, tools).map((m) => m.id), ["build", "tides"]);
  assert.equal(partNames(installed), "TIDES, BUILD, REST");
  // None: the settings offer neither the part nor the widget.
  assert.equal(partNames([plugin("notes", false)]), "");
});

test("at most four plugins, the first in the tools' order that have something to show", () => {
  const saved = Object.fromEntries(["a1", "b2", "c3", "d4", "e5"].map((id) => [id, [line(id, id === "b2" ? 50 : 100)]]));
  assert.deepEqual(texts(saved, 0, ["e5", "d4", "c3", "b2", "a1"]), ["e5", "d4", "c3", "b2"]);
  assert.deepEqual(texts(saved, 50, ["e5", "d4", "c3", "b2", "a1"]), ["e5", "d4", "c3", "a1"]);
});

test("a call replaces what the plugin gave before, and an empty one takes it away", () => {
  const saved = withPart(withPart({}, "tides", [line("Low", 100)]), "build", [line("Tests", 100)]);
  assert.deepEqual(withPart(saved, "tides", [line("High", 200)]), { tides: [line("High", 200)], build: [line("Tests", 100)] });
  assert.deepEqual(withPart(saved, "tides", []), { build: [line("Tests", 100)] });
});

test("what a removed plugin gave goes with its data, and what one gave before losing the permission too", () => {
  const saved = { tides: [line("Low", 100)], build: [line("Tests", 100)], gone: [line("x", 100)] };
  assert.deepEqual(keepParts(saved, [plugin("tides"), plugin("build", false)]), { tides: [line("Low", 100)] });
});
