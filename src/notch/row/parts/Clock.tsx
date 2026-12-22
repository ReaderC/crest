import { useEffect, useState } from "react";
import { useSecondTick } from "../../../features/timer/store";
import { locale } from "../../../i18n";
import { ROW_FONT, fontEpoch, measureTabular } from "../measure";

const DATE = { weekday: "short", day: "numeric", month: "short" } as const;

/**
 * Formatters by language and options: building one costs about 50 times a format, and a clock with seconds formats every second. A
 * formatter keeps the time zone it was built in, so the key has the zone's offsets too (now, in January and in July, so two zones
 * with the same offset today but other summer time rules differ): a PC moved to another zone gets new ones.
 */
const zone = () => `${new Date(2000, 0, 1).getTimezoneOffset()}|${new Date(2000, 6, 1).getTimezoneOffset()}|${new Date().getTimezoneOffset()}`;
const formats = new Map<string, Intl.DateTimeFormat>();
function format(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${locale()}|${zone()}|${key}`;
  let f = formats.get(k);
  if (!f) {
    if (formats.size > 32) formats.clear();
    formats.set(k, (f = new Intl.DateTimeFormat(locale(), options)));
  }
  return f;
}

/** The time as the language writes it, with its own digits and day period; with `date`, the weekday, the day and the month before it (issue #41). */
export const clockFormat = (seconds: boolean, h12: boolean, date: boolean) =>
  format(`${seconds}|${h12}|${date}`, {
    ...(date ? DATE : {}),
    hour: h12 ? "numeric" : "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hourCycle: h12 ? "h12" : "h23",
  });

/** The date alone, as Crest's bar writes it under the time. */
export const dateFormat = () => format("date", DATE);

/** Widths by language, format and font, each worked out once: the date's takes every weekday of every month, and the bar asks on every render. */
const rooms = new Map<string, number>();

function room(options: string, measure: () => number): number {
  const key = `${locale()}|${options}|${ROW_FONT}|${fontEpoch.get()}`;
  let w = rooms.get(key);
  if (w === undefined) {
    w = measure();
    if (rooms.size > 16) rooms.clear();
    rooms.set(key, w);
  }
  return w;
}

/**
 * The widest of `times` as `f` writes them, in `font`. Digits are tabular, each as wide as an 8 (in the language's own numerals), which
 * the canvas does not know. `f` may shape what Intl writes (the calendar sheet's month in capitals); one without digits (a weekday) is measured as written.
 */
export function widest(f: { format(d: Date): string }, times: Date[], font = ROW_FONT): number {
  // The 8th of August at 08:08:08: whatever the format shows, its last digit is an 8.
  const eight = f.format(new Date(2000, 7, 8, 8, 8, 8)).match(/\p{Nd}/gu)?.at(-1) ?? "8";
  return Math.max(...times.map((d) => measureTabular(f.format(d).replace(/\p{Nd}/gu, eight), font)));
}

/** The widest `f` writes in a year, cached by `options` (what else changes the format) and by language and font. */
const yearRoom = (f: Intl.DateTimeFormat, options: string) =>
  // The 10th to the 16th of each month, morning and evening: every weekday with every month's name.
  room(`year|${options}`, () => widest(f, Array.from({ length: 12 * 7 * 2 }, (_, i) => new Date(2000, i % 12, 10 + (Math.floor(i / 12) % 7), i < 84 ? 10 : 22, 8, 8))));

/**
 * Fixed room: a two-digit hour, and the wider of the morning and the evening on a 12 h clock. With the date, a two-digit
 * day and the widest weekday and month of the year, so the row is as wide tomorrow as it is today.
 */
export function clockWidth(seconds: boolean, h12: boolean, date = false): number {
  const f = clockFormat(seconds, h12, date);
  return date ? yearRoom(f, `${seconds}|${h12}`) : room(`${seconds}|${h12}`, () => widest(f, [10, 22].map((h) => new Date(2000, 0, 1, h, 8, 8))));
}

/** Fixed room for the date alone, the widest of the year as `clockWidth` takes it. */
export function dateWidth(): number {
  return yearRoom(dateFormat(), "date");
}

/** Re-renders once a minute, 50 ms after it turns. */
export function useMinuteTick(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    let id = 0;
    const next = () => {
      const t = Date.now();
      setNow(t);
      id = window.setTimeout(next, 60_000 - (t % 60_000) + 50);
    };
    next();
    return () => window.clearTimeout(id);
  }, [active]);
  return now;
}

/** `paused` (under a notice) stops the ticking; it catches up on the first tick after. The date turns with the minute that starts the day. */
export function Clock({ seconds, h12, date = false, paused }: { seconds: boolean; h12: boolean; date?: boolean; paused: boolean }) {
  const minute = useMinuteTick(!seconds && !paused), second = useSecondTick(seconds && !paused);
  const time = clockFormat(seconds, h12, date).format(seconds ? second : minute);
  return (
    <span className="tabular block whitespace-nowrap text-center text-footnote font-medium text-label" style={{ width: clockWidth(seconds, h12, date) }}>
      {time}
    </span>
  );
}
