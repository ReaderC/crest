import { test } from "node:test";
import assert from "node:assert/strict";
import { addTidePlace, clockOffsetSec, mainTidePlace, normalizeTideClock, normalizeTidePlaces, removeTidePlace, type TidePlace } from "./places.ts";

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

test("the clock defaults to the place's, whatever an older settings file holds", () => {
  assert.equal(normalizeTideClock(undefined), "place");
  assert.equal(normalizeTideClock("nope"), "place");
  assert.equal(normalizeTideClock("system"), "system");
});

test("times read on the chosen clock: the place's offset, or the system's", () => {
  const at = Date.UTC(2026, 11, 25, 23, 57); // New York's high water 18:57 (UTC-5), Shanghai's 07:57 next day (UTC+8)
  const hour = (offsetSec: number) => new Date(at + offsetSec * 1000).getUTCHours();
  assert.equal(hour(clockOffsetSec("place", -5 * 3600, at, 8 * 3600)), 18);
  assert.equal(hour(clockOffsetSec("system", -5 * 3600, at, 8 * 3600)), 7);
  // Without the test's stand-in the system's own offset at that moment is read off the date.
  assert.equal(clockOffsetSec("system", -5 * 3600, at), -new Date(at).getTimezoneOffset() * 60);
});
