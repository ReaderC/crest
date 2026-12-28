// Calendar rules: the saved settings repaired, the agenda by day, the next event and the notice before it. Pure, every function takes `now`.

export interface CalendarEventLike {
  id: string;
  start: number;
  end: number;
  allDay: boolean;
}

/** An ICS link (the link itself is the secret `calendar.<id>`, `host` only labels it) or a CalDAV account (password in the secret). */
export interface CalendarSource {
  id: string;
  kind: "ics" | "caldav";
  name: string;
  /** `#rrggbb`: the ICS calendar's colour, and the fallback for CalDAV calendars without one. */
  color: string;
  /** CalDAV: server or calendar URL. */
  url: string;
  /** CalDAV: user name. */
  user: string;
  /** ICS: the link's host, shown in the settings. */
  host: string;
}

export const LOCAL_CALENDAR_ID = "local";
export const LOCAL_CALENDAR_COLOR = "#419cff";
export const MAX_LOCAL_EVENTS = 500;

export interface CalendarSettings {
  sources: CalendarSource[];
  /** A notice in the closed notch before the next event. */
  notice: boolean;
  noticeMin: 5 | 10;
  /** The "Next event" part shows an event starting within this many minutes. */
  horizonMin: number;
}

/** Rust refuses more sources than this, for all of them at once. */
export const MAX_SOURCES = 20;
export const HORIZONS = [30, 60, 120, 240, 480] as const;
export const PALETTE = ["#419cff", "#30d158", "#ff9f0a", "#ff453a", "#bf5af2", "#ffd60a", "#64d2ff", "#ff375f"] as const;
export const CALENDAR_DEFAULTS: CalendarSettings = { sources: [], notice: true, noticeMin: 10, horizonMin: 60 };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Valid sources kept (ids as Rust accepts them, no duplicates), the rest from the defaults. */
export function normalizeCalendar(saved: unknown): CalendarSettings {
  const s = isObj(saved) ? saved : {};
  const seen = new Set<string>();
  const sources = (Array.isArray(s.sources) ? s.sources : []).flatMap((x): CalendarSource[] => {
    if (!isObj(x) || (x.kind !== "ics" && x.kind !== "caldav")) return [];
    const id = str(x.id);
    if (!/^[a-z0-9]{1,24}$/.test(id) || seen.has(id)) return [];
    seen.add(id);
    const color = /^#[0-9a-f]{6}$/i.test(str(x.color)) ? str(x.color) : PALETTE[seen.size % PALETTE.length];
    return [{ id, kind: x.kind, name: str(x.name), color, url: str(x.url), user: str(x.user), host: str(x.host) }];
  }).slice(0, MAX_SOURCES);
  return {
    sources,
    notice: typeof s.notice === "boolean" ? s.notice : CALENDAR_DEFAULTS.notice,
    noticeMin: s.noticeMin === 5 ? 5 : 10,
    horizonMin: HORIZONS.includes(s.horizonMin as (typeof HORIZONS)[number]) ? (s.horizonMin as number) : CALENDAR_DEFAULTS.horizonMin,
  };
}

/** A fresh source id: lowercase letters and digits, not one in use. */
export function newSourceId(taken: string[], random: () => number = Math.random): string {
  for (;;) {
    const id = Array.from({ length: 8 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(random() * 36)]).join("");
    if (!taken.includes(id)) return id;
  }
}

/** The first colour of the palette no source uses yet. */
export function nextColor(sources: { color: string }[]): string {
  return PALETTE.find((c) => !sources.some((s) => s.color.toLowerCase() === c)) ?? PALETTE[sources.length % PALETTE.length];
}

/** The host of a link (webcal included, a bare host read as https like Rust does), for its label; "" when it is not a link. */
export function linkHost(link: string): string {
  try {
    const url = link.trim().replace(/^webcals?:\/\//i, "https://");
    return new URL(url.includes("://") ? url : `https://${url}`).host;
  } catch {
    return "";
  }
}

export function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local midnight `n` days after `day` (a local midnight), DST-safe. */
export function addDays(day: number, n: number): number {
  const d = new Date(day);
  d.setDate(d.getDate() + n);
  // A day whose midnight the clock skips starts at 01:00, and the days after it must not keep that hour.
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The first day of the month `by` months from that of `t`. */
export function monthStart(t: number, by = 0): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth() + by, 1).getTime();
}

/** The days calendar.rs reads before and after the day of a fetch. */
const DAYS_BACK = 62, DAYS_AHEAD = 100;

/** The days the connected calendars were read for, up to the midnight after the last one; null until each has answered once, and without any. */
export function fetchedSpan(sources: { id: string }[], data: { sources: { id: string }[]; fetchedAt: number } | null): [number, number] | null {
  if (!data || !sources.length || !sources.every((s) => data.sources.some((x) => x.id === s.id))) return null;
  const day = startOfDay(data.fetchedAt);
  return [addDays(day, -DAYS_BACK), addDays(day, DAYS_AHEAD)];
}

/** Whether the connected calendars were read for each day of the month that starts at `first`. */
export function monthRead(span: [number, number], first: number): boolean {
  return first >= span[0] && monthStart(first, 1) <= span[1];
}

/**
 * Today and the next `days - 1` days, each with the events that touch it: all-day ones first, then by start.
 * Past events of today stay (dimmed by the view); a multi-day event shows on each of its days.
 */
export function agenda<T extends CalendarEventLike>(events: T[], now: number, days: number): { day: number; events: T[] }[] {
  const today = startOfDay(now);
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(today, i);
    const list = eventsOn(events, day)
      .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start || a.end - b.end);
    return { day, events: list };
  });
}

/** The events that touch the day starting at local midnight `day` (a zero-length event counts on its own day). */
export function eventsOn<T extends CalendarEventLike>(events: T[], day: number): T[] {
  const next = addDays(day, 1);
  return events.filter((e) => e.start < next && (e.end > day || (e.end === e.start && e.start >= day)));
}

/**
 * The month around `month` (any time in it) as 6 weeks of 7 days, starting on `firstWeekday` (0 Sunday, 1 Monday ...).
 * Each day lists the calendars with events on it, in order of first appearance, for the dots under the number.
 */
export function monthGrid<T extends CalendarEventLike & { calendar: string }>(
  events: T[],
  month: number,
  firstWeekday: number,
): { day: number; inMonth: boolean; calendars: string[] }[] {
  const first = new Date(month);
  first.setDate(1);
  first.setHours(0, 0, 0, 0);
  const start = addDays(first.getTime(), -((first.getDay() - firstWeekday + 7) % 7));
  return Array.from({ length: 42 }, (_, i) => {
    const day = addDays(start, i);
    const calendars = [...new Set(eventsOn(events, day).map((e) => e.calendar))];
    return { day, inMonth: new Date(day).getMonth() === first.getMonth(), calendars };
  });
}

/** First day of the week for the language `lang` (Intl week info, 0 Sunday, 1 Monday ...), Monday when the runtime cannot tell. */
export function firstWeekday(lang: string): number {
  try {
    const l = new Intl.Locale(lang) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const info = l.getWeekInfo?.() ?? l.weekInfo;
    return info ? info.firstDay % 7 : 1;
  } catch {
    return 1;
  }
}

/** The seven local midnights of the week `now` falls in, from `firstWeekday` (0 Sunday, 1 Monday ...), as monthGrid lays a row. */
export function weekOf(now: number, firstWeekday: number): number[] {
  const today = startOfDay(now);
  const start = addDays(today, -((new Date(today).getDay() - firstWeekday + 7) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** The next timed event that has not started yet (all-day events have no time to wait for). */
export function nextEvent<T extends CalendarEventLike>(events: T[], now: number): T | null {
  let best: T | null = null;
  for (const e of events) if (!e.allDay && e.start > now && (!best || e.start < best.start)) best = e;
  return best;
}

/** Key for a dismissed notice: moving an event to a new start time lets its notice show again. */
export function noticeKey(e: Pick<CalendarEventLike, "id" | "start">): string {
  return `${e.id}@${e.start}`;
}

/** The event to announce: starting within `minutes`, not dismissed; the soonest first. */
export function dueEvent<T extends CalendarEventLike>(events: T[], now: number, minutes: number, dismissed: ReadonlySet<string>): T | null {
  let best: T | null = null;
  for (const e of events) {
    if (e.allDay || dismissed.has(e.id) || dismissed.has(noticeKey(e)) || e.start <= now || e.start - minutes * 60_000 > now) continue;
    if (!best || e.start < best.start) best = e;
  }
  return best;
}

/** The next moment the notice or the part may change: an event's start, or `leads` (ms) before it. null when nothing is ahead. */
export function nextChange(events: CalendarEventLike[], now: number, leads: number[]): number | null {
  let next: number | null = null;
  for (const e of events) {
    if (e.allDay) continue;
    for (const lead of [0, ...leads]) {
      const at = e.start - lead;
      if (at > now && (next === null || at < next)) next = at;
    }
  }
  return next;
}

/** Hosts of the meeting services the Join button opens; anything else (and every lookalike) is no meeting. */
function isMeeting(u: URL): boolean {
  const h = u.hostname;
  if (h === "meet.google.com" || h === "teams.microsoft.com" || h === "teams.live.com") return true;
  if (h.endsWith(".zoom.us") || h.endsWith(".webex.com")) return true;
  // The bare domain also serves sign-in and marketing pages: only its meeting paths.
  return h === "zoom.us" && /^\/(j|my)\//.test(u.pathname);
}

/**
 * The first https link to a Google Meet, Zoom, Teams or Webex meeting in the event's URL, location or description, or null.
 * Angle brackets and quotes end a link (Outlook writes "Join<https://...>"); trailing punctuation is not part of it.
 */
export function meetingLink(e: { url?: string; location?: string; description?: string }): string | null {
  for (const text of [e.url, e.location, e.description]) {
    for (const [raw] of (text ?? "").matchAll(/https:\/\/[^\s<>"']+/gi)) {
      try {
        const u = new URL(raw.replace(/[.,;:!?)\]}*]+$/, ""));
        if (!u.username && !u.password && isMeeting(u)) return u.href;
      } catch {
        // Not a URL after all: try the next one.
      }
    }
  }
  return null;
}

/** "Today", "Tomorrow" or the weekday and date, for a day header. `labels` are the translated words. */
export function dayLabel(day: number, now: number, labels: { today: string; tomorrow: string }, format: (d: Date) => string): string {
  const today = startOfDay(now);
  if (day === today) return labels.today;
  if (day === addDays(today, 1)) return labels.tomorrow;
  return format(new Date(day));
}

export interface LocalEventItem extends CalendarEventLike {
  calendar: string;
  title: string;
  location: string;
  url: string;
  description: string;
  color?: string;
}

/** Persisted all-day local event: stored as civil local date + whole day count so it never shifts across time zones. */
export interface StoredAllDayEvent {
  id: string;
  allDay: true;
  date: string;
  days: number;
  title: string;
  location: string;
  description: string;
  color?: string;
}

/** Persisted timed local event: stored as exact start and end epoch timestamps. */
export interface StoredTimedEvent {
  id: string;
  allDay: false;
  start: number;
  end: number;
  title: string;
  location: string;
  description: string;
  color?: string;
}

export type StoredLocalEvent = StoredAllDayEvent | StoredTimedEvent;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const MAX_ALL_DAY_SPAN = 3660;

/** Cycles through `PALETTE` starting from the next colour after `current` (or the first if not in the palette). */
export function cycleEventColor(current: string): string {
  const norm = current.trim().toLowerCase();
  const idx = PALETTE.findIndex((c) => c === norm);
  return PALETTE[(idx + 1) % PALETTE.length];
}

/** Parses a local civil `YYYY-MM-DD` string into local midnight epoch ms, returning null on invalid calendar dates. */
export function parseLocalDate(dateStr: string): number | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!dm) return null;
  const y = Number(dm[1]), m = Number(dm[2]), day = Number(dm[3]);
  const base = new Date(y, m - 1, day, 0, 0, 0, 0);
  if (base.getFullYear() !== y || base.getMonth() !== m - 1 || base.getDate() !== day) return null;
  return base.getTime();
}

/** Converts a stored local event into a runtime calendar event in the current local time zone. */
export function materializeLocalEvent(e: StoredLocalEvent): LocalEventItem {
  if (e.allDay) {
    const start = parseLocalDate(e.date) ?? startOfDay(Date.now());
    const days = Math.max(1, Math.min(MAX_ALL_DAY_SPAN, Math.round(e.days)));
    return {
      id: e.id,
      calendar: LOCAL_CALENDAR_ID,
      title: e.title,
      location: e.location,
      url: "",
      description: e.description,
      start,
      end: addDays(start, days),
      allDay: true,
      color: e.color || "",
    };
  }
  return {
    id: e.id,
    calendar: LOCAL_CALENDAR_ID,
    title: e.title,
    location: e.location,
    url: "",
    description: e.description,
    start: e.start,
    end: e.end,
    allDay: false,
    color: e.color || "",
  };
}

/** Converts stored local events into sorted runtime calendar events in the current local time zone. */
export function materializeLocalEvents(saved: readonly StoredLocalEvent[]): LocalEventItem[] {
  return saved.map(materializeLocalEvent).sort((a, b) => a.start - b.start || a.end - b.end);
}

/** A saved time, NaN when it is none Date can hold. */
const time = (v: unknown) => (typeof v === "number" && Math.abs(v) <= 8.64e15 ? v : NaN);

/** Validates persisted local calendar events, upgrading legacy all-day timestamps to civil date + day count. */
export function normalizeStoredLocalEvents(saved: unknown): StoredLocalEvent[] {
  if (!Array.isArray(saved)) return [];
  const seen = new Set<string>();
  const out: StoredLocalEvent[] = [];
  for (const x of saved) {
    if (!isObj(x)) continue;
    const id = str(x.id).trim();
    const title = str(x.title).trim().slice(0, 500);
    if (!id || !title || seen.has(id)) continue;
    const location = str(x.location).trim().slice(0, 500);
    const description = str(x.description).trim().slice(0, 4000);
    const rawColor = str(x.color).trim();
    const color = HEX_COLOR.test(rawColor) ? rawColor.toLowerCase() : "";
    if (x.allDay === true) {
      const rawDate = str(x.date).trim();
      if (parseLocalDate(rawDate) !== null) {
        const rawDays = typeof x.days === "number" && Number.isFinite(x.days) ? Math.round(x.days) : 1;
        const days = Math.max(1, Math.min(MAX_ALL_DAY_SPAN, rawDays));
        seen.add(id);
        out.push({ id, allDay: true, date: rawDate, days, title, location, description, color });
      } else {
        const start = time(x.start), end = time(x.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
        const days = Math.max(1, Math.min(MAX_ALL_DAY_SPAN, spanDaysBetween(start, end)));
        seen.add(id);
        out.push({ id, allDay: true, date: formatDateInput(start), days, title, location, description, color });
      }
    } else {
      const start = time(x.start), end = time(x.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
      seen.add(id);
      out.push({ id, allDay: false, start, end, title, location, description, color });
    }
    if (out.length >= MAX_LOCAL_EVENTS) break;
  }
  return out;
}

/** Validates persisted local events and materializes them in the current local time zone. */
export function normalizeLocalEvents(saved: unknown): LocalEventItem[] {
  return materializeLocalEvents(normalizeStoredLocalEvents(saved));
}

/** Remote and local events together, by start. Two remote ones may share an id (a feed can leave out its UIDs), so none is dropped by it. */
export function mergeCalendarEvents<T extends CalendarEventLike>(remote: readonly T[], local: readonly T[]): T[] {
  return local.length ? [...remote, ...local].sort((a, b) => a.start - b.start || a.end - b.end) : [...remote];
}

/** Local `YYYY-MM-DD` string for a timestamp. */
export function formatDateInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The next whole hour on the same day, for one hour; from 23:00 on the hour that has begun, up to midnight. */
export function defaultTimeSlot(now: number): { start: string; end: string } {
  const next = Math.min(23, new Date(now).getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { start: `${pad(next)}:00`, end: `${pad((next + 1) % 24)}:00` };
}

/** Number of local calendar days between the midnights of `start` and `end`, DST-safe. */
export function spanDaysBetween(start: number, end: number): number {
  if (end <= start) return 0;
  return Math.max(0, Math.round((startOfDay(end) - startOfDay(start)) / 86_400_000));
}

export interface EventTimeResult {
  start: number;
  end: number;
  date: string;
  days: number;
}

/**
 * Parses form date/time strings into local epoch ms plus civil date and day count.
 * When `original` is given, subtracts any midnight crossing already counted in its calendar-day span
 * and adds the new midnight crossing back from the edited clock times, so editing 22:00-00:30 to
 * 21:00-23:30 stays 2.5 hours while multi-day spans (e.g. Mon 09:00 to Wed 17:00) stay intact.
 */
export function buildEventTimes(
  dateStr: string,
  startTime: string,
  endTime: string,
  allDay: boolean,
  original?: { start: number; end: number; allDay: boolean; days?: number } | null,
): EventTimeResult | null {
  const baseMs = parseLocalDate(dateStr);
  if (baseMs === null) return null;
  const cleanDate = dateStr.trim();
  if (allDay) {
    const days = original?.allDay ? Math.max(1, original.days ?? spanDaysBetween(original.start, original.end)) : 1;
    return { start: baseMs, end: addDays(baseMs, days), date: cleanDate, days };
  }
  const parseTime = (s: string) => {
    const tm = /^(\d{2}):(\d{2})$/.exec(s.trim());
    if (!tm) return null;
    const h = Number(tm[1]), min = Number(tm[2]);
    return h >= 0 && h <= 23 && min >= 0 && min <= 59 ? ([h, min] as const) : null;
  };
  const st = parseTime(startTime), et = parseTime(endTime);
  if (!st || !et) return null;
  const base = new Date(baseMs);
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), st[0], st[1], 0, 0).getTime();
  let fullExtraDays = 0;
  if (original && !original.allDay) {
    const os = new Date(original.start), oe = new Date(original.end);
    const origCrossed = oe.getHours() * 60 + oe.getMinutes() < os.getHours() * 60 + os.getMinutes() ? 1 : 0;
    fullExtraDays = Math.max(0, spanDaysBetween(original.start, original.end) - origCrossed);
  }
  const newCrossed = et[0] * 60 + et[1] < st[0] * 60 + st[1] ? 1 : 0;
  const dayOffset = fullExtraDays + newCrossed;
  const endDay = new Date(addDays(baseMs, dayOffset));
  endDay.setHours(et[0], et[1], 0, 0);
  // 02:30 to 03:00 on the night the clocks skip to 03:00 starts at 03:30, after its end.
  return { start, end: Math.max(start, endDay.getTime()), date: cleanDate, days: dayOffset };
}

/** Local `"HH:MM"` string for a timestamp. */
export function timeStringOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Formats hour (0..23) and minute (0..59) as `"HH:MM"`. */
export function joinTimeParts(hour: number, minute: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.min(23, Math.max(0, hour)))}:${pad(Math.min(59, Math.max(0, minute)))}`;
}

/**
 * Adjusts end time when start time changes, preserving the duration modulo 24 hours so
 * picking an hour and then AM/PM on the 12-hour clock never truncates the duration at midnight.
 */
export function shiftEndTime(prevStart: string, prevEnd: string, nextStart: string): string {
  const toMin = (s: string) => {
    const m = /^(\d{2}):(\d{2})$/.exec(s);
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  };
  const ps = toMin(prevStart), pe = toMin(prevEnd), ns = toMin(nextStart);
  if (!Number.isFinite(ns)) return prevEnd;
  const dur = Number.isFinite(ps) && Number.isFinite(pe) ? (pe >= ps ? pe - ps : 1440 - ps + pe) : 60;
  const target = (ns + dur) % 1440;
  return joinTimeParts(Math.floor(target / 60), target % 60);
}

