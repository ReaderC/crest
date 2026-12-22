import { test } from "node:test";
import assert from "node:assert/strict";
import { namesIn } from "./core.ts";

test("names in every language keep only the asked keys, the key first and no name twice", () => {
  const en = { Farben: "Colours", Ton: "Sound", Extra: "Extra" };
  const it = { Farben: "Colori", Ton: "", Extra: "Altro" };
  const fr = { Farben: "Couleurs", Ton: "Son" };
  const map = namesIn(["Farben", "Ton", "Fehlt"], [en, it, fr, { Farben: "Colours" }]);
  assert.deepEqual([...map.keys()], ["Farben", "Ton", "Fehlt"]);
  assert.deepEqual(map.get("Farben"), ["Farben", "Colours", "Colori", "Couleurs"]);
  assert.deepEqual(map.get("Ton"), ["Ton", "Sound", "Son"]); // An empty entry is no name.
  assert.deepEqual(map.get("Fehlt"), ["Fehlt"]);
});
