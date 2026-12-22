import { test } from "node:test";
import assert from "node:assert/strict";
import { TASKBAR_DEFAULTS, type TaskbarSettings } from "./model.ts";
import { barOpens } from "./barTools.ts";

const bar = (zones: Partial<TaskbarSettings["zones"]>, more: Partial<TaskbarSettings> = {}): TaskbarSettings => ({ ...TASKBAR_DEFAULTS, ...more, zones: { left: [], center: [], right: [], ...zones } });
const on = (...ids: string[]) => ids.map((id) => ({ id, enabled: true }));

test("the default bar loads Weather, the clock's Notices and Calendar, and the quick panel", () => {
  assert.deepEqual(barOpens(TASKBAR_DEFAULTS, [], true), { tools: ["weather", "notices", "calendar"], quick: true });
});

test("only the tools the panel shows: a tool button the notch opens is left out", () => {
  const t = bar({ right: ["tool:calc", "tool:vault", "rings", "crypto", "note", "mic"] });
  assert.deepEqual(barOpens(t, on("calc", "vault"), true), { tools: ["calc", "usage", "trading", "notes"], quick: false });
});

test("another monitor's bar loads its clock's tools only with Clock on all screens, and the quick panel with Stato", () => {
  const t = bar({ left: ["weather", "tool:calc"], right: ["status", "clock"] });
  assert.deepEqual(barOpens(t, on("calc"), false), { tools: [], quick: true });
  assert.deepEqual(barOpens({ ...t, clockAll: true }, on("calc"), false), { tools: ["notices", "calendar"], quick: true });
});

test("the clock's Time and weather opens Weather on the main bar, Device batteries the quick panel", () => {
  const t = bar({ right: ["clock", "bluetooth"] }, { variants: { clock: "weather" } });
  assert.deepEqual(barOpens(t, [], true), { tools: ["notices", "calendar", "weather"], quick: true });
});
