// What a change to an event made in Crest does to its reminder and to the saved list, and when a calendar just added is fetched
// (store.ts), under the real calendar rules. Node cannot load the rest of what store.ts imports, so the hook hands it this file's
// fakes instead, as in water/store.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeStore } from "../../lib/storeCore.ts";
import { CALENDAR_DEFAULTS, type CalendarSettings } from "./model.ts";

const storeUrl = new URL("./store.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== storeUrl) return next(specifier, context);
    return specifier.startsWith("./") ? next(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
});

export const createStore = <T>(initial: T) => makeStore(initial, null);
export const isNotchWindow = true;
export const askNotch = () => {}, openMeetingLink = () => Promise.resolve();
export const useEffect = (effect: () => void) => effect(), useMemo = <T>(make: () => T) => make();
export const barParts = makeStore<string[]>([], null);
export const settings = makeStore(
  { tools: [{ id: "calendar", enabled: true }], calendar: CALENDAR_DEFAULTS as CalendarSettings, closed: { parts: { calendar: false, timeline: false } } },
  null,
);
const fetches: string[][] = [];
export const fetchCalendar = async (sources: { id: string }[]) => {
  fetches.push(sources.map((s) => s.id));
  return { calendars: [], events: [], sources: sources.map(({ id }) => ({ id, error: null, fetchedAt: now })), fetchedAt: now };
};
Object.assign(globalThis, { window: globalThis, addEventListener: () => {}, localStorage: { setItem: () => {} } });

const MIN = 60_000, now = new Date(2026, 11, 28, 9, 52).getTime();
const call = { title: "Call", location: "", description: "", allDay: false as const, start: now + 8 * MIN, end: now + 38 * MIN };

test("a new place or note of an event reaches the reminder that shows for it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now });
  const { addLocalEvent, calendarDue, startCalendar, updateLocalEvent } = (await import("./store.ts")) as typeof import("./store");
  startCalendar();
  const { id } = addLocalEvent(call);
  assert.equal(calendarDue.get()?.id, id);
  updateLocalEvent(id, { ...call, location: "https://zoom.us/j/81234567890" });
  assert.equal(calendarDue.get()?.location, "https://zoom.us/j/81234567890");
  updateLocalEvent(id, { ...call, description: "https://meet.google.com/abc-defg-hij" });
  assert.equal(calendarDue.get()?.description, "https://meet.google.com/abc-defg-hij");

  const shown = calendarDue.get();
  settings.set((s) => ({ ...s }));
  assert.equal(calendarDue.get(), shown, "nothing new in the event: the card is not drawn again");
});

test("a change the saved list would refuse is an error, and the event stays as it was", async () => {
  const { addLocalEvent, localEvents, updateLocalEvent } = (await import("./store.ts")) as typeof import("./store");
  const { id } = addLocalEvent(call);
  assert.throws(() => updateLocalEvent(id, { ...call, end: call.start - MIN }), { message: "save-failed" });
  assert.ok(localEvents.get().some((e) => e.id === id));
});

test("a calendar added while nothing polls is fetched as the tool opens, however new the data", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now });
  const { useCalendarViewer } = (await import("./store.ts")) as typeof import("./store");
  settings.set((s) => ({ ...s, tools: [] }));
  settings.set((s) => ({ ...s, calendar: { ...s.calendar, sources: [{ id: "work", kind: "ics", name: "", color: "#419cff", url: "", user: "", host: "" }] } }));
  assert.deepEqual(fetches, [[]], "only the start's, without a calendar");
  useCalendarViewer();
  assert.deepEqual(fetches, [[], ["work"]]);
  await new Promise(setImmediate);
  useCalendarViewer();
  assert.deepEqual(fetches, [[], ["work"]], "in the data now, and new");
});
