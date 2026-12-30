import { test } from "node:test";
import assert from "node:assert/strict";
import { idleMixerExtra, idleMixerVisible, mixerRowCount, overviewDrawerRows, toggleOverviewDrawer } from "./mixerModel.ts";

test("mixerRowCount counts system plus at least one row for apps or the empty state", () => {
  assert.equal(mixerRowCount(0, false), 1);
  assert.equal(mixerRowCount(0, true), 2);
  assert.equal(mixerRowCount(3, true), 4);
  assert.equal(mixerRowCount(3, false), 3);
});

test("toggleOverviewDrawer switches cleanly between outputs and mixer without opening both", () => {
  assert.equal(toggleOverviewDrawer(null, "mixer"), "mixer");
  assert.equal(toggleOverviewDrawer("mixer", "mixer"), null);
  assert.equal(toggleOverviewDrawer("mixer", "outputs"), "outputs");
  assert.equal(toggleOverviewDrawer("outputs", "mixer"), "mixer");
  assert.equal(toggleOverviewDrawer("outputs", "outputs"), null);
});

test("overviewDrawerRows caps rows to content, maxRows, and remaining height under maxH", () => {
  const base = { outputsCount: 3, mixerAppsCount: 4, hasSystem: true, baseH: 252, othersH: 100, maxH: 540, rowH: 34, maxRows: 5 };
  assert.equal(overviewDrawerRows({ ...base, drawer: null }), 0);
  assert.equal(overviewDrawerRows({ ...base, drawer: "outputs", outputsCount: 0 }), 0);
  assert.equal(overviewDrawerRows({ ...base, drawer: "outputs" }), 3);
  // Available room: floor((540 - 252 - 100 - 14) / 34) = floor(174 / 34) = 5.
  assert.equal(overviewDrawerRows({ ...base, drawer: "mixer" }), 5);
  // Tighter window height caps rows below wanted count.
  assert.equal(overviewDrawerRows({ ...base, drawer: "mixer", othersH: 180 }), 2);
  // Always keeps at least 1 scrollable row when open even in a tall Overview.
  assert.equal(overviewDrawerRows({ ...base, drawer: "mixer", othersH: 300 }), 1);
});

test("idleMixerVisible respects default off, opt-in setting, manual header toggle, active track, and macOS", () => {
  // Default off: hidden until toggled on in the header.
  assert.equal(idleMixerVisible(false, false, false, null), false);
  assert.equal(idleMixerVisible(false, false, false, true), true);
  // Opt-in on: shown immediately when idle, and can still be toggled back to the empty tip.
  assert.equal(idleMixerVisible(false, false, true, null), true);
  assert.equal(idleMixerVisible(false, false, true, false), false);
  // Never takes over when a track is playing or on macOS.
  assert.equal(idleMixerVisible(true, false, true, true), false);
  assert.equal(idleMixerVisible(false, true, true, true), false);
});

test("idleMixerExtra only adds height when the idle mixer needs a fifth row", () => {
  assert.equal(idleMixerExtra(false, 6, true, 5, 34), 0);
  assert.equal(idleMixerExtra(true, 3, true, 5, 34), 0);
  assert.equal(idleMixerExtra(true, 4, true, 5, 34), 34);
  assert.equal(idleMixerExtra(true, 9, true, 5, 34), 34);
});
