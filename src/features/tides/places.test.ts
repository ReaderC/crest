import { test } from "node:test";
import assert from "node:assert/strict";
import { addTidePlace, mainTidePlace, normalizeTidePlaces, removeTidePlace, type TidePlace } from "./places.ts";

const a: TidePlace = { name: "Qingdao", lat: 36.07, lon: 120.38 };
const b: TidePlace = { name: "Jiangyin", lat: 31.92, lon: 120.29 };

test("the saved list keeps real places only, no doubles", () => {
  assert.deepEqual(normalizeTidePlaces([a, a, { name: "x" }, null, { name: "Bad", lat: 999, lon: 0 }, "no"]), [a]);
  assert.deepEqual(normalizeTidePlaces(undefined), []);
  assert.deepEqual(normalizeTidePlaces("nope"), []);
});

test("adding and removing tracked places", () => {
  assert.deepEqual(addTidePlace([a], b), [a, b]);
  assert.deepEqual(addTidePlace([a], a), [a]);
  assert.deepEqual(removeTidePlace([a, b], "36.07,120.38"), [b]);
});

test("the main place is the first tracked, else the weather's", () => {
  assert.equal(mainTidePlace({ tides: { places: [b, a] }, weather: a }), b);
  assert.equal(mainTidePlace({ tides: { places: [] }, weather: a }), a);
  assert.equal(mainTidePlace({ weather: null }), null);
});
