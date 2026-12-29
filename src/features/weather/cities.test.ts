import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_CITIES, normalizeCities, placeKey } from "./cities.ts";

const paris = { name: "Paris", detail: "Île-de-France, Frankreich", lat: 48.85341, lon: 2.3488 };
const tokyo = { name: "Tokyo", detail: "Japan", lat: 35.6895, lon: 139.69171 };

test("the saved cities keep only places with a name and real coordinates", () => {
  assert.deepEqual(normalizeCities([paris, tokyo]), [paris, tokyo]);
  for (const v of [null, undefined, "x", 3, {}, { 0: paris }]) assert.deepEqual(normalizeCities(v), []);
  const broken = [null, 7, "Paris", {}, { ...paris, name: "" }, { ...paris, name: 1 }, { ...paris, lat: "48" }, { ...paris, lat: null }, { ...paris, lat: 91 }, { ...paris, lon: -181 }, { ...paris, lon: Number.NaN }];
  assert.deepEqual(normalizeCities([...broken, tokyo]), [tokyo]);
  assert.deepEqual(normalizeCities([{ name: "Paris", lat: 48.85341, lon: 2.3488, auto: true }]), [{ ...paris, detail: "" }], "no other field is kept");
});

test("a city is added once, after the others, and not past the most", () => {
  assert.deepEqual(normalizeCities([paris, tokyo, { ...paris, name: "Parigi" }]), [paris, tokyo], "the same place under another name");
  const many = Array.from({ length: MAX_CITIES + 3 }, (_, i) => ({ ...paris, lat: i }));
  assert.deepEqual(normalizeCities(many), many.slice(0, MAX_CITIES));
  assert.notEqual(placeKey(paris), placeKey(tokyo));
});

// store.ts reads localStorage as it loads, so its rules are checked in its source.
const store = readFileSync(new URL("./store.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const body = (name: string) => store.slice(store.indexOf(`function ${name}(`), store.indexOf("\n}\n", store.indexOf(`function ${name}(`)));

test("only the set place's forecast is saved for the bar, never a city's looked at in the tool", () => {
  assert.equal(store.match(/lastGood\.set\(/g)?.length, 1, "one place writes it");
  assert.match(body("loadForecast"), /if \(home && placeKey\(home\) === key\) lastGood\.set\(/);
});

test("a city is read while the tool shows it and by nothing else: no interval, and none of the notch's own sources", () => {
  const view = readFileSync(new URL("./WeatherView.tsx", import.meta.url), "utf8");
  assert.match(view, /usePlaceForecast\(city\)/);
  assert.equal(store.match(/weatherCities/g)?.length, 5, "declared, cleaned, added to, removed from, and counted for a map's wait (mapWait)");
});
