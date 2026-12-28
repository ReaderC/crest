// Water reminder rules: today's total, the hourly chart and when the next reminder is due. Pure, every function takes `now`.

import { soundOr, type NoticeSoundSetting } from "../notices/rules.ts";

/** `prev` is the reminder base before this drink, so undoing it puts the next reminder back where it was. */
export interface Drink { at: number; ml: number; prev?: number | null }
export interface WaterConfig {
  /** Reminders on or off; logging works either way. */
  remind: boolean;
  bottleMl: number;
  goalMl: number;
  /** Reminder hours as minutes after local midnight; `from >= to` runs past midnight (equal = all day). */
  from: number;
  to: number;
  everyMin: number;
  /** Plays as a reminder comes due, with the notices' choices (#276). */
  sound: NoticeSoundSetting;
}

export const WATER_DEFAULTS: WaterConfig = { remind: false, bottleMl: 500, goalMl: 2000, from: 9 * 60, to: 21 * 60, everyMin: 60, sound: "off" };
export const LIMITS = { bottle: [100, 2000], goal: [500, 6000], every: [15, 240] } as const;
/** Days of log kept: the two weeks compared, and one before them so the comparison stays when their first day has no drink. */
export const KEEP_DAYS = 21;

const clampInt = (v: unknown, [lo, hi]: readonly [number, number], fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : fallback;
const minutes = (v: unknown, fallback: number) => clampInt(v, [0, 24 * 60 - 1], fallback);

/** A saved config (or nothing) → a valid one. */
export function normalizeWater(saved: unknown): WaterConfig {
  const s = (typeof saved === "object" && saved !== null ? saved : {}) as Record<string, unknown>, d = WATER_DEFAULTS;
  return {
    remind: typeof s.remind === "boolean" ? s.remind : d.remind,
    bottleMl: clampInt(s.bottleMl, LIMITS.bottle, d.bottleMl),
    goalMl: clampInt(s.goalMl, LIMITS.goal, d.goalMl),
    from: minutes(s.from, d.from),
    to: minutes(s.to, d.to),
    everyMin: clampInt(s.everyMin, LIMITS.every, d.everyMin),
    sound: soundOr(s.sound, d.sound),
  };
}

/** Local midnight of `t`'s day, plus `days` days (calendar arithmetic, DST safe). */
export function dayStart(t: number, days = 0): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

/** Local time `min` minutes into the day `days` after `t`'s day, as wall-clock time. */
function wallClock(t: number, days: number, min: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, Math.floor(min / 60), min % 60).getTime();
}

export function todayTotal(log: Drink[], now: number): number {
  const from = dayStart(now), to = dayStart(now, 1);
  return log.reduce((sum, d) => (d.at >= from && d.at < to ? sum + d.ml : sum), 0);
}

/** 0..1 of the goal (capped). */
export const progress = (total: number, goal: number) => (goal > 0 ? Math.min(1, total / goal) : 0);

/** Log entries older than KEEP_DAYS calendar days dropped. */
export const prune = (log: Drink[], now: number) => log.filter((d) => d.at >= dayStart(now, -(KEEP_DAYS - 1)));

/** Millilitres logged on one local calendar day. */
export interface DayTotal { day: number; ml: number; today: boolean }

/** Rolling 7-day intake summary with completed-day average and week-over-week comparison. */
export interface WeeklyStats {
  days: DayTotal[];
  totalMl: number;
  previousTotalMl: number;
  /** Daily average across completed days with logged intake (today excluded), or 0 when none exist. */
  averageMl: number;
  /** Rounded percentage change in completed-day average vs. the prior week, or null until the log covers earlier days. */
  deltaPercent: number | null;
}

/** Rounded percentage change from `previous` to `current`, or null when `previous` is zero or negative. */
export function weekDeltaPercent(current: number, previous: number): number | null {
  if (!Number.isFinite(previous) || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/**
 * Last 7 local calendar days (oldest to today) plus completed-day averages for the current week (excluding today)
 * and the prior 7 days. Counts only days with an entry (matching Screen Time) and omits the comparison until the
 * log reaches back into the earliest day of the prior week so upgrading from a 7-day log never inflates deltas.
 */
export function weeklyStats(log: Drink[], now: number): WeeklyStats {
  const days: DayTotal[] = [];
  let totalMl = 0;
  let completedTotalMl = 0;
  let completedDays = 0;
  for (let offset = -6; offset <= 0; offset++) {
    const start = dayStart(now, offset);
    const end = dayStart(now, offset + 1);
    let ml = 0;
    for (const d of log) if (d.at >= start && d.at < end) ml += d.ml;
    totalMl += ml;
    if (offset < 0 && ml > 0) {
      completedTotalMl += ml;
      completedDays += 1;
    }
    days.push({ day: start, ml, today: offset === 0 });
  }
  let previousTotalMl = 0;
  let previousDays = 0;
  for (let offset = -13; offset <= -7; offset++) {
    const start = dayStart(now, offset);
    const end = dayStart(now, offset + 1);
    let ml = 0;
    for (const d of log) if (d.at >= start && d.at < end) ml += d.ml;
    previousTotalMl += ml;
    if (ml > 0) previousDays += 1;
  }
  const averageMl = completedDays > 0 ? Math.round(completedTotalMl / completedDays) : 0;
  const previousAverageMl = previousDays > 0 ? Math.round(previousTotalMl / previousDays) : 0;
  // Require at least one entry in the earliest prior-week day (-13) or before it so partial post-upgrade logs never show skewed deltas.
  const coversEarlierWeek = log.some((d) => d.at < dayStart(now, -12));
  return {
    days,
    totalMl,
    previousTotalMl,
    averageMl,
    deltaPercent: coversEarlierWeek && completedDays > 0 ? weekDeltaPercent(averageMl, previousAverageMl) : null,
  };
}

/**
 * Millilitres per local hour of `now`'s day, for the hours `fromHour..toHour` inclusive (the reminder window;
 * a window past midnight or a drink outside it widens the range to the whole day).
 */
export function hourly(log: Drink[], now: number, cfg: Pick<WaterConfig, "from" | "to">): { hour: number; ml: number }[] {
  const start = dayStart(now), end = dayStart(now, 1);
  const byHour = new Map<number, number>();
  for (const d of log) if (d.at >= start && d.at < end) byHour.set(new Date(d.at).getHours(), (byHour.get(new Date(d.at).getHours()) ?? 0) + d.ml);
  let lo = Math.floor(cfg.from / 60), hi = Math.floor(cfg.to / 60);
  if (cfg.from >= cfg.to) [lo, hi] = [0, 23];
  for (const h of byHour.keys()) [lo, hi] = [Math.min(lo, h), Math.max(hi, h)];
  return Array.from({ length: hi - lo + 1 }, (_, i) => ({ hour: lo + i, ml: byHour.get(lo + i) ?? 0 }));
}

/** The reminder windows around `t`: yesterday's (it may run past midnight), today's and tomorrow's, as [start, end]. */
function windows(t: number, cfg: WaterConfig): [number, number][] {
  const span = cfg.from >= cfg.to ? 1 : 0;
  return [-1, 0, 1, 2].map((d) => [wallClock(t, d, cfg.from), wallClock(t, d + span, cfg.to)]);
}

/**
 * When the next reminder is due: `everyMin` after the last drink or dismissed reminder, counted from the start of
 * the window if that was earlier, never outside the window. The result may be in the past (overdue → show now).
 * A window belongs to the day it starts on: once that day's goal is reached the whole window is done, including
 * a tail past midnight, where today's total has already started again at zero. null when reminders are off.
 */
export function nextWaterAlert(now: number, last: number | null, cfg: WaterConfig, log: Drink[]): number | null {
  if (!cfg.remind) return null;
  const every = cfg.everyMin * 60_000;
  for (const [start, end] of windows(now, cfg)) {
    if (end <= now || todayTotal(log, start) >= cfg.goalMl) continue;
    const next = Math.max(last ?? -Infinity, start) + every;
    if (next <= end) return next;
  }
  return null;
}

/** Takes back today's last drink and puts the reminder base back to what it was before it. Older days stay. */
export function undoLast(log: Drink[], lastAt: number | null, now: number): { log: Drink[]; lastAt: number | null } {
  const last = log[log.length - 1];
  if (!last || last.at < dayStart(now) || last.at >= dayStart(now, 1)) return { log, lastAt };
  return { log: log.slice(0, -1), lastAt: last.prev !== undefined ? last.prev : lastAt };
}

/** "09:00" ⇄ minutes after midnight. */
export const formatMinutes = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
