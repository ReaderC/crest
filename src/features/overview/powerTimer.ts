// Scheduled power action for Overview's power buttons (#159). Pure, so it is tested without the app around it.

import type { OverviewPowerAction } from "./powerActions.ts";

/** Preset delays in minutes: 15 min, 30 min, 1 h, 2 h. */
export const POWER_TIMER_MINUTES = [15, 30, 60, 120] as const;

/**
 * If the PC slept past the scheduled time by more than this (ms), cancel instead of firing an unexpected
 * power action right after waking up.
 */
export const POWER_TIMER_STALE_MS = 60_000;

/** Warnings before the action runs, in seconds left: each shows as a card in the closed notch for POWER_TIMER_WARN_SHOW_MS. */
export const POWER_TIMER_WARN_S = [300, 120, 60, 30] as const;
export const POWER_TIMER_WARN_SHOW_MS = 6000;
/** The last seconds count down in a card that stays until the action runs or is cancelled. */
export const POWER_TIMER_FINAL_S = 10;
/** A tick gap longer than this (ms) indicates the PC slept or the timer thread paused. */
export const POWER_TIMER_GAP_MS = 5_000;

export interface PowerTimer {
  action: OverviewPowerAction;
  /** When it was scheduled: the closed notch's ring empties from here to `endsAt`. */
  startedAt: number;
  endsAt: number;
  /** Had its fresh countdown after a gap, with no tick on time since: the next late tick runs the action. */
  restarted?: boolean;
}

/** Schedules `action` after `minutes` (1..1440). */
export function scheduleAfter(action: OverviewPowerAction, minutes: number, now: number): PowerTimer | null {
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) return null;
  return { action, startedAt: now, endsAt: now + Math.round(minutes) * 60_000 };
}

/**
 * Schedules `action` at wall-clock `HH:MM` (24-hour). If that time has already passed today
 * (or is the current instant), schedules it for tomorrow. Returns null for invalid strings.
 */
export function scheduleAt(action: OverviewPowerAction, hhmm: string, now: number): PowerTimer | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(hhmm);
  if (!m) return null;
  const hour = Number(m[1]), minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  const target = new Date(now);
  target.setHours(hour, minute, 0, 0);
  if (target.getTime() <= now) target.setDate(target.getDate() + 1);
  return { action, startedAt: now, endsAt: target.getTime() };
}

/** Milliseconds left, or null when inactive or already expired. */
export function powerTimerLeft(timer: PowerTimer | null, now: number): number | null {
  if (!timer) return null;
  const left = timer.endsAt - now;
  return left > 0 ? left : null;
}

/** Share of the time still left, 1 when just scheduled and 0 when due: the closed notch's ring. */
export function powerTimerFraction(timer: PowerTimer | null, now: number): number {
  const left = powerTimerLeft(timer, now);
  if (!timer || left === null) return 0;
  const total = timer.endsAt - timer.startedAt;
  return total > 0 ? Math.min(1, left / total) : 0;
}

export interface PowerWarning {
  /** The last POWER_TIMER_FINAL_S: counts down until the action runs. */
  final: boolean;
  /** Seconds left: the warning's mark (300, 120, 60, 30), or the countdown's current second. */
  seconds: number;
}

/**
 * The warning the closed notch shows at `now`, or null. A mark is skipped when the timer was scheduled with less time than it
 * (a 1-minute timer warns at 30 s, not at 5 min). Pure and stateless, so a reloaded notch or a woken PC shows the right one.
 */
export function powerTimerWarning(timer: PowerTimer | null, now: number): PowerWarning | null {
  const left = powerTimerLeft(timer, now);
  if (!timer || left === null) return null;
  const seconds = Math.ceil(left / 1000);
  if (seconds <= POWER_TIMER_FINAL_S) return { final: true, seconds };
  const total = timer.endsAt - timer.startedAt;
  for (const mark of POWER_TIMER_WARN_S) {
    const ms = mark * 1000;
    if (ms < total && left <= ms && left > ms - POWER_TIMER_WARN_SHOW_MS) return { final: false, seconds: mark };
  }
  return null;
}

/**
 * Evaluates a running timer at `now`:
 * - `"wait"`: still counting down
 * - `"fire"`: reached `endsAt` within `POWER_TIMER_STALE_MS`: run the power action
 * - `"stale"`: missed `endsAt` by more than `POWER_TIMER_STALE_MS` (e.g. PC slept): cancel without firing
 */
export function powerTimerState(timer: PowerTimer | null, now: number): "none" | "wait" | "fire" | "stale" {
  if (!timer) return "none";
  if (now < timer.endsAt) return "wait";
  return now - timer.endsAt > POWER_TIMER_STALE_MS ? "stale" : "fire";
}

/**
 * If a tick arrives after a sleep/pause gap (`gapMs > POWER_TIMER_GAP_MS`) when the timer is already inside the final
 * countdown or within `POWER_TIMER_STALE_MS` past `endsAt`, extend `endsAt` to give a fresh 10 s countdown with Cancel.
 * Once, until a tick comes on time again: a hidden page may get one tick a minute, and each would put the action off again.
 */
export function powerTimerAfterGap(timer: PowerTimer, now: number, gapMs: number): PowerTimer | null {
  if (gapMs <= POWER_TIMER_GAP_MS) return timer.restarted ? { ...timer, restarted: false } : null;
  if (timer.restarted || now - timer.endsAt > POWER_TIMER_STALE_MS) return null;
  const finalMs = POWER_TIMER_FINAL_S * 1000;
  if (timer.endsAt - now >= finalMs) return null;
  return { ...timer, endsAt: now + finalMs, restarted: true };
}

/** Formats `now + offsetMinutes` as `HH:MM` (24h) for the time input's default value. */
export function defaultTimeValue(now: number, offsetMinutes = 30): string {
  const d = new Date(now + offsetMinutes * 60_000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
