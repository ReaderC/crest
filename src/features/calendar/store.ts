import { useEffect, useMemo } from "react";
import { askNotch } from "../../lib/tauriTransport";
import { isNotchWindow } from "../../lib/windowKind";
import { createStore } from "../../lib/store";
import { barParts } from "../../notch/row/visibility";
import { fetchCalendar, openMeetingLink, type CalendarData, type CalendarEvent } from "../../platform/services";
import { settings } from "../../settings/store";
import {
  MAX_LOCAL_EVENTS,
  dueEvent,
  fetchedSpan,
  materializeLocalEvent,
  materializeLocalEvents,
  mergeCalendarEvents,
  nextChange,
  nextEvent,
  normalizeStoredLocalEvents,
  noticeKey,
  type StoredLocalEvent,
} from "./model";

/** Rust caches for ten minutes; the poll asks a little more often so a change shows within a quarter hour. */
const POLL_MS = 12 * 60_000;
const LOCAL_KEY = "notch:calendar-events";

/** The agenda shared by the tool, the notice and the closed-row part. `error` is a code when the whole call failed. */
export const calendar = createStore<{ data: CalendarData | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: false });

/** Local events created in Crest, persisted in localStorage (`notch:calendar-events`) so they work offline and enter backups. */
export const localEvents = createStore<StoredLocalEvent[]>([], { persist: "calendar-events" });
localEvents.set((saved) => normalizeStoredLocalEvents(saved));

/** Materialized local events in the current local time zone. */
export function useLocalCalendarEvents(): CalendarEvent[] {
  const stored = localEvents.use();
  return useMemo(() => materializeLocalEvents(stored), [stored]);
}

/** In-progress event form draft, kept until saved, deleted or cancelled so closing the notch never drops typed fields. */
export interface EventDraft {
  mode: "create" | "edit";
  eventId?: string;
  original?: { start: number; end: number; allDay: boolean; days?: number } | null;
  /** The civil date (`YYYY-MM-DD`): a draft kept while the PC's time zone changes stays on its day. */
  day: string;
  title: string;
  location: string;
  note: string;
  color: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
}
export const eventDraft = createStore<EventDraft | null>(null);

/** Merged remote and local calendar data for views and timelines that consume `CalendarData`. */
export function useCalendarData(): CalendarData | null {
  const data = calendar.use((c) => c.data);
  const local = useLocalCalendarEvents();
  if (!data && local.length === 0) return null;
  return {
    calendars: data?.calendars ?? [],
    events: mergeCalendarEvents(data?.events ?? [], local),
    sources: data?.sources ?? [],
    fetchedAt: data?.fetchedAt ?? 0,
  };
}

/** The event announced in the closed notch, set by the scheduler; null while none is due or the notice or tool is off. */
export const calendarDue = createStore<CalendarEvent | null>(null);
/** The next event within the part's horizon (only while the part is on with the tool, or Crest's bar shows it). */
export const calendarNext = createStore<CalendarEvent | null>(null);

/** Closed notices survive a restart (stored ids are pruned to the agenda's events on each close). */
const dismissedIds = createStore<string[]>([], { persist: "calendar-dismissed" });
const dismissed = new Set(dismissedIds.get());
// A close in another window (a join in the bar's panel) arrives as a storage event, after the store's own listener (added with the
// store above) has read the new list. Its ids are added to this window's set, so the notch takes that reminder down and neither
// window's next close drops the other's. Adding keeps this window's own ids too, since each window prunes what it saves to the
// events it knows.
window.addEventListener("storage", (e) => {
  if (e.key === "notch:calendar-dismissed") {
    for (const id of dismissedIds.get()) dismissed.add(id);
    schedule();
  } else if (e.key === LOCAL_KEY) {
    schedule();
  }
});
let latest = 0;

const toolOn = () => settings.get().tools.some((t) => t.id === "calendar" && t.enabled);

export function refreshCalendar(force = false): Promise<void> {
  if (!isNotchWindow) {
    askNotch({ kind: "refresh", what: "calendar", force });
    return Promise.resolve();
  }
  const call = ++latest;
  const sources = settings.get().calendar.sources.map(({ id, kind, url, user, name, color }) => ({ id, kind, url, user, name, color }));
  calendar.set((c) => ({ ...c, loading: true }));
  return fetchCalendar(sources, force).then(
    (data) => {
      if (call === latest) calendar.set({ data, error: null, loading: false });
    },
    (e) => {
      if (call === latest) calendar.set((c) => ({ ...c, error: String(e), loading: false }));
    },
  );
}

/** Writes `next` directly to localStorage first so quota or storage errors surface instead of being swallowed by createStore. */
function persistLocalEvents(next: StoredLocalEvent[]) {
  const clean = normalizeStoredLocalEvents(next);
  // An event the check refuses must not vanish without a word.
  if (clean.length < next.length) throw new Error("save-failed");
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(clean));
  } catch {
    throw new Error("save-failed");
  }
  localEvents.set(clean);
}

export type LocalEventInput =
  | { title: string; location: string; description: string; color?: string; allDay: true; date: string; days: number }
  | { title: string; location: string; description: string; color?: string; allDay: false; start: number; end: number };

function toStoredEvent(id: string, input: LocalEventInput): StoredLocalEvent {
  const base = {
    id,
    title: input.title.trim(),
    location: input.location.trim(),
    description: input.description.trim().slice(0, 4000),
    color: input.color || "",
  };
  return input.allDay
    ? { ...base, allDay: true, date: input.date, days: Math.max(1, Math.round(input.days)) }
    : { ...base, allDay: false, start: input.start, end: input.end };
}

/** Adds a local event stored in Crest. */
export function addLocalEvent(input: LocalEventInput): CalendarEvent {
  const list = localEvents.get();
  if (list.length >= MAX_LOCAL_EVENTS) throw new Error("calendar-limit");
  const stored = toStoredEvent(`local:${crypto.randomUUID()}`, input);
  persistLocalEvents([...list, stored]);
  return materializeLocalEvent(stored);
}

/** Updates an existing local event by id. Throws `event-deleted` if it was removed in another window. */
export function updateLocalEvent(id: string, input: LocalEventInput): CalendarEvent {
  const list = localEvents.get();
  if (!list.some((x) => x.id === id)) throw new Error("event-deleted");
  const stored = toStoredEvent(id, input);
  persistLocalEvents(list.map((x) => (x.id === id ? stored : x)));
  return materializeLocalEvent(stored);
}

/** Removes a local event by id. */
export function removeLocalEvent(id: string) {
  persistLocalEvents(localEvents.get().filter((e) => e.id !== id));
}

/** Hides the notice for this event occurrence (keyed by id + start time so a moved event notifies at its new time). */
export function dismissCalendarNotice(id: string, start?: number) {
  const all = mergeCalendarEvents(calendar.get().data?.events ?? [], materializeLocalEvents(localEvents.get()));
  const at = start ?? all.find((e) => e.id === id)?.start;
  const key = at !== undefined ? noticeKey({ id, start: at }) : id;
  dismissed.add(key);
  const known = new Set<string>();
  for (const e of all) {
    known.add(e.id);
    known.add(noticeKey(e));
  }
  dismissedIds.set([...dismissed].filter((i) => i === key || known.has(i)));
  schedule();
}

/** Opens the event's meeting link (from meetingLink) and hides its notice once it opened: it has done its job. */
export function joinMeeting(id: string, link: string, start?: number) {
  // On failure the notice stays, so the button can be pressed again.
  openMeetingLink(link).then(() => dismissCalendarNotice(id, start), () => {});
}

// One timeout to the next moment the notice or the part changes (at most a minute, for standby and clock changes).
let timeout: number | undefined;
function schedule() {
  // The notice and the closed part show only in the notch, so the bar's panel and the settings window keep no timer for them.
  if (!isNotchWindow) return;
  window.clearTimeout(timeout);
  const now = Date.now();
  const s = settings.get();
  const on = toolOn(), bar = barParts.get().includes("calendar");
  const events = on || bar ? mergeCalendarEvents(calendar.get().data?.events ?? [], materializeLocalEvents(localEvents.get())) : [];
  const { notice, noticeMin, horizonMin } = s.calendar;
  // The bar's widget reads the events with the tool off; the notice stays the tool's.
  const due = notice && on ? dueEvent(events, now, noticeMin, dismissed) : null;
  // By content, since local events are new objects each time: an edited place or note reaches the card and its Join link.
  if (JSON.stringify(due) !== JSON.stringify(calendarDue.get())) calendarDue.set(due);
  const next = (s.closed.parts.calendar && on) || bar ? nextEvent(events, now) : null;
  const shown = next && next.start - now <= horizonMin * 60_000 ? next : null;
  if (shown !== calendarNext.get()) calendarNext.set(shown);
  const at = nextChange(events, now, [noticeMin * 60_000, horizonMin * 60_000]);
  if (at !== null) timeout = window.setTimeout(schedule, Math.min(60_000, at - now) + 20);
}

let timer: ReturnType<typeof setInterval> | null = null;
let lastSources = "";
function apply() {
  const s = settings.get();
  const key = JSON.stringify(s.calendar.sources);
  // The Day timeline draws the events too, on the bar and in the closed row.
  const wanted = (toolOn() || barParts.get().includes("calendar") || barParts.get().includes("timeline") || s.closed.parts.timeline) && s.calendar.sources.length > 0;
  if (key !== lastSources) {
    // Added, edited or removed: fetch at once (an empty list also clears Rust's cache file).
    lastSources = key;
    if (wanted || !s.calendar.sources.length) void refreshCalendar();
  }
  if (!wanted) {
    if (timer) clearInterval(timer);
    timer = null;
  } else if (!timer) {
    const { data, loading } = calendar.get();
    if (!loading && (!data || Date.now() - data.fetchedAt >= POLL_MS)) void refreshCalendar();
    timer = setInterval(() => void refreshCalendar(), POLL_MS);
  }
  schedule();
}

export function startCalendar() {
  apply();
  settings.subscribe(apply);
  barParts.subscribe(apply);
  calendar.subscribe(schedule);
  localEvents.subscribe(schedule);
}

/** For the tool: refreshes on open when the data is older than five minutes or lacks a calendar, added while nothing polled. */
export function useCalendarViewer() {
  useEffect(() => {
    const { data, loading } = calendar.get(), { sources } = settings.get().calendar;
    if (!loading && sources.length && (!data || !fetchedSpan(sources, data) || Date.now() - data.fetchedAt >= 5 * 60_000)) void refreshCalendar();
  }, []);
}
