import { test } from "node:test";
import assert from "node:assert/strict";
import { alertsReveal, bare, powerReveal, withReason } from "./reveal.ts";

test("the hidden notch comes out while any reason wants it, and goes back only when none does", () => {
  let r = withReason(new Set(), "status", true);
  r = withReason(r, "notice", true);
  r = withReason(r, "status", false);
  assert.equal(r.size, 1, "a notice still shows: the status alert's end does not hide it");
  assert.equal(withReason(r, "notice", false).size, 0);
});

test("with the island off, an alert brings it out only when chosen (#137)", () => {
  assert.equal(alertsReveal({ island: false, islandAlerts: true }, true), true);
  assert.equal(alertsReveal({ island: false, islandAlerts: false }, true), false);
  assert.equal(alertsReveal({ island: true, islandAlerts: true }, true), false, "a shown island needs no reveal");
  assert.equal(alertsReveal({ island: false, islandAlerts: true }, false), false, "no bar: the island shows anyway");
});

test("the last seconds before a scheduled action, and its refusal, come out whatever hides the notch; the earlier warnings only from under the windows", () => {
  const mark = { final: false }, last = { final: true };
  // Hidden by a rule, the hide shortcut or the notch off, with Behind on or not.
  for (const behind of [false, true]) {
    assert.equal(powerReveal(last, false, true, behind), true, "the PC is about to go off");
    assert.equal(powerReveal(null, true, true, behind), true, "it was meant to and did not");
    assert.equal(powerReveal(mark, false, true, behind), false, "an earlier warning stays hidden");
    assert.equal(powerReveal(null, false, true, behind), false);
  }
  // In sight there is nothing to bring out, unless it rests under the windows.
  for (const [warning, refused] of [[mark, false], [last, false], [null, true]] as const) {
    assert.equal(powerReveal(warning, refused, false, false), false);
    assert.equal(powerReveal(warning, refused, false, true), true);
  }
  assert.equal(powerReveal(null, false, false, true), false);
});

test("a hidden notch with nothing to show draws nothing, so its next reveal starts from an empty frame", () => {
  assert.equal(bare(true, false), true, "also with a panel left open: one opened on purpose is no longer hidden");
  assert.equal(bare(true, true), false, "an alert shows: drawn");
  assert.equal(bare(false, false), false, "a notch on screen: drawn");
});
