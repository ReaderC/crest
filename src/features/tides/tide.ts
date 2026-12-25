// The tide from hourly sea-level heights (Open-Meteo's marine model, store.ts): the high and low waters in the curve, the
// height now, and whether it is coming in or going out. Pure, so tests can run it. The model is not a tide table: heights are
// above mean sea level and the times are good to the hour, not the minute (docs/features.md says so where the user reads it).

/** One hour of the model: when it starts (ms) and the sea level then, in metres above mean sea level. */
export interface TidePoint {
  at: number;
  height: number;
}

export interface TideExtreme {
  kind: "high" | "low";
  at: number;
  height: number;
}

/**
 * The turning points of the curve. Hourly points alone would put every high water on the hour, so each is refined with the
 * parabola through it and its neighbours: the vertex is the time and height shown. A flat stretch (a model cell far inland, or
 * a still day) has no turning points at all, and a run of equal heights counts once, at its middle.
 */
export function extremes(points: readonly TidePoint[]): TideExtreme[] {
  const out: TideExtreme[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const high = b.height > a.height && b.height >= c.height;
    const low = b.height < a.height && b.height <= c.height;
    if (!high && !low) continue;
    // The vertex of the parabola through the three points, in hours from b; kept inside the hour either side.
    const bend = a.height - 2 * b.height + c.height;
    const shift = Math.max(-1, Math.min(1, (a.height - c.height) / (2 * bend)));
    const step = (c.at - a.at) / 2;
    out.push({
      kind: high ? "high" : "low",
      at: Math.round(b.at + shift * step),
      height: b.height - ((a.height - c.height) ** 2) / (8 * bend),
    });
  }
  return out;
}

/**
 * The height at `now`, eased between the hours around it with a cosine, as the tide itself moves: fast at mid-tide, still at
 * the turn. Null outside the points' span.
 */
export function heightAt(points: readonly TidePoint[], now: number): number | null {
  if (points.length < 2 || now < points[0].at || now > points[points.length - 1].at) return null;
  const i = points.findIndex((p) => p.at > now);
  const [a, b] = i === -1 ? [points[points.length - 2], points[points.length - 1]] : [points[i - 1], points[i]];
  if (!a || !b || b.at === a.at) return b?.height ?? null;
  const share = (now - a.at) / (b.at - a.at);
  return a.height + (b.height - a.height) * ((1 - Math.cos(share * Math.PI)) / 2);
}

/** Coming in, going out, or still at the turn (within a few minutes of it, or no movement worth naming). */
export function tideState(points: readonly TidePoint[], now: number): "rising" | "falling" | "still" | null {
  const here = heightAt(points, now);
  if (here === null) return null;
  // Within the half hour around a turning point the water is still, whatever the eased curve says either side of it.
  if (extremes(points).some((e) => Math.abs(e.at - now) <= 30 * 60_000)) return "still";
  const soon = heightAt(points, Math.min(now + 30 * 60_000, points[points.length - 1].at));
  const before = heightAt(points, Math.max(now - 30 * 60_000, points[0].at));
  if (soon === null || before === null) return null;
  const move = soon - before;
  // Under a centimetre in the hour around now is the turn, or a flat model cell.
  return Math.abs(move) < 0.01 ? "still" : move > 0 ? "rising" : "falling";
}

/** The next high or low water after `now`, for the countdown and the closed row. */
export function nextExtreme(points: readonly TidePoint[], now: number): TideExtreme | null {
  return extremes(points).find((e) => e.at > now) ?? null;
}

/** The points of one local day (0 = the day `now` falls in at the place, by its UTC offset), for the curve. */
export function dayPoints(points: readonly TidePoint[], offsetSec: number, now: number, day: number): TidePoint[] {
  const local = new Date(now + offsetSec * 1000);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + day) - offsetSec * 1000;
  // The next midnight rides along: without it the curve ends at 23:00, the hour axis lies, and the now marker
  // vanishes for the day's last hour (a place a day behind the system clock, like New York from China, sits there).
  return points.filter((p) => p.at >= start && p.at <= start + 86_400_000);
}

/**
 * The turning points to dot on the curve, clamped to the drawn window. The list under the curve also names the turns
 * just outside the day (read() in TidesView.tsx lets them in): yesterday's late high water left of tomorrow, tonight's
 * 23:37 right of today (drawn to the 23:00 point). Hiding those dots read as a missing high water, so a turn outside
 * the window dots at the nearer edge instead — against the edge, at its own height, where the curve is heading.
 */
export function turnsInWindow(turns: readonly TideExtreme[], from: number, to: number): TideExtreme[] {
  return turns.map((e) => ({ ...e, at: Math.min(to, Math.max(from, e.at)) }));
}

/** "in 2 h 14 min" parts: whole hours and minutes until `at`, never negative. */
export function untilParts(now: number, at: number): { hours: number; minutes: number } {
  const mins = Math.max(0, Math.round((at - now) / 60_000));
  return { hours: Math.floor(mins / 60), minutes: mins % 60 };
}

/**
 * The day offsets (0 = today at the place) the points cover well enough to draw: the marine model answers sixteen days of
 * times but heights only for about the first nine or ten, the rest null and already filtered out (store.ts), so the days on
 * offer are read off the data, not promised. A stub of a day (not reaching 23:00, where the heights run out mid-day) is not offered: its curve would not span the day its hour labels claim.
 */
export function availableDays(points: readonly TidePoint[], offsetSec: number, now: number): number[] {
  const days: number[] = [];
  for (let day = 0; day < 16; day++) if (dayPoints(points, offsetSec, now, day).length >= 24) days.push(day);
  return days;
}

/**
 * Round heights for the curve's scale lines, each inside the day's range so a line never sits on the curve's very top or
 * bottom edge. How many lines fit is read off the drawn height: the labels are 11px on a 14px line, so lines closer than
 * about 24px crowd, and about 28px apart is comfortable — a 104px plot therefore carries four lines, not five. Among the
 * steps (and half-steps, so −3/−1/+1/+3 can stand where −2/0/+2 would leave the edges bare) that keep that spacing, the
 * fullest set wins, preferring one that keeps the zero line, round steps, and coverage of the range.
 */
export function scaleTicks(lo: number, hi: number, plotPx: number): number[] {
  const span = hi - lo;
  if (!(span > 0) || !(plotPx > 0)) return [];
  const maxTicks = Math.max(2, Math.floor(plotPx / 24) + 1);
  const steps = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const round = new Set([0.1, 0.2, 0.5, 1, 2, 2.5, 5, 10]);
  let best: { ticks: number[]; score: number[] } | null = null;
  for (const step of steps) {
    const spacing = (step / span) * plotPx;
    if (spacing < 24) continue;
    // A half-step phase only where its heights still read to one decimal, as the gutter labels do.
    const phases = Number.isInteger((step / 2) * 10) ? [0, step / 2] : [0];
    for (const phase of phases) {
      const ticks: number[] = [];
      for (let v = Math.ceil((lo - phase) / step - 1e-9) * step + phase; v <= hi + 1e-9; v += step) {
        ticks.push(Math.round(v * 10) / 10 || 0);
      }
      if (ticks.length < 2 || ticks.length > maxTicks) continue;
      const coverage = (ticks[ticks.length - 1] - ticks[0]) / span;
      const score = [
        ticks.length,
        ticks.includes(0) || lo >= 0 || hi <= 0 ? 1 : 0,
        phase === 0 ? 1 : 0,
        round.has(step) ? 1 : 0,
        Math.round(coverage * 1000),
        spacing >= 28 ? 1 : 0,
        -Math.abs(spacing - 30),
      ];
      const better = !best || score.some((s, i) => s > best!.score[i] && score.slice(0, i).every((p, j) => p === best!.score[j]));
      if (better) best = { ticks, score };
    }
  }
  return best?.ticks ?? [];
}

/** How fast the water is moving now, in metres per hour (signed: positive coming in), from the eased curve either side. */
export function rateAt(points: readonly TidePoint[], now: number): number | null {
  if (!points.length || now < points[0].at || now > points[points.length - 1].at) return null;
  const before = heightAt(points, Math.max(now - 30 * 60_000, points[0]?.at ?? now));
  const after = heightAt(points, Math.min(now + 30 * 60_000, points[points.length - 1]?.at ?? now));
  if (before === null || after === null) return null;
  const spanH = (Math.min(now + 30 * 60_000, points[points.length - 1].at) - Math.max(now - 30 * 60_000, points[0].at)) / 3_600_000;
  return spanH > 0 ? (after - before) / spanH : null;
}

/**
 * Where now sits between the last turn and the next, as a time share (the progress bar on the stat card): the water's
 * height share would read near-done long before the turn, because it moves fastest mid-tide.
 */
export function turnProgress(
  points: readonly TidePoint[],
  now: number,
): { prev: TideExtreme | null; next: TideExtreme | null; percent: number } {
  const all = extremes(points);
  const next = all.find((e) => e.at > now) ?? null;
  const prev = [...all].reverse().find((e) => e.at <= now) ?? null;
  if (prev && next) return { prev, next, percent: Math.round(Math.min(100, Math.max(0, ((now - prev.at) / (next.at - prev.at)) * 100))) };
  if (!next) return { prev, next, percent: prev ? 100 : 0 };
  // No previous turn in the data (it fell before the points start, e.g. yesterday evening for a low water just
  // after midnight): estimate its distance from the following interval — turns come roughly evenly — rather
  // than reading 0% minutes before the turn. The store asks for yesterday too (past_days), so this is a guard.
  const after = all.find((e) => e.at > next.at);
  const gap = after ? after.at - next.at : 6.2 * 3_600_000;
  return { prev, next, percent: Math.round(Math.min(100, Math.max(0, (1 - (next.at - now) / gap) * 100))) };
}

/** The day's tidal range: its highest and lowest turns and the span between them, for the stat card. */
export function dayRange(turns: readonly TideExtreme[]): { high: TideExtreme; low: TideExtreme; range: number } | null {
  const highs = turns.filter((e) => e.kind === "high");
  const lows = turns.filter((e) => e.kind === "low");
  if (!highs.length || !lows.length) return null;
  const high = highs.reduce((a, b) => (b.height > a.height ? b : a));
  const low = lows.reduce((a, b) => (b.height < a.height ? b : a));
  return { high, low, range: high.height - low.height };
}

/** A label already on the curve the readout must not cover: its centre as a share of the width, its top in px. */
interface ReadoutObstacle {
  x: number;
  top: number;
}

/**
 * Where the hover/now readout sits vertically (its top, px), so it stops covering the curve it names: below the curve
 * when the water is in the upper half, above it in the lower, clear of the curve across the readout's whole width
 * (curveYs samples it there, so a steep stretch does not run through the box) and clear of the turning points' height
 * labels (obstacles) — when the preferred side would cover one, the other side wins. Pure, so tests can run it.
 */
export function readoutTop(at: number, pointY: number, curveYs: readonly number[], h: number, obstacles: readonly ReadoutObstacle[], prevBelow: boolean | null = null): number {
  const labelH = 22, gap = 9, obstacleH = 14;
  const lo = Math.min(pointY, ...curveYs), hi = Math.max(pointY, ...curveYs);
  // Hysteresis: the side only flips once the curve is well into the other half, so crossing a turn does not
  // snap the readout from above the curve to below it (the jump the user saw at high/low water).
  const below = prevBelow === null ? pointY < h / 2 : prevBelow ? pointY < h * 0.64 : pointY < h * 0.36;
  const near = obstacles.filter((o) => Math.abs(o.x - at) < 0.135);
  const candidates = [
    hi + gap,
    lo - gap - labelH,
    0,
    h - labelH,
    ...near.flatMap((o) => [o.top - labelH - 2, o.top + obstacleH + 2]),
  ];
  const score = (raw: number) => {
    const top = Math.min(Math.max(raw, 0), Math.max(0, h - labelH));
    // The curve running through the box, and a height label under it, are what the user asked to stop seeing.
    const curve = Math.max(0, Math.min(top + labelH, hi) - Math.max(top, lo));
    const covered = near.reduce((sum, o) => sum + Math.max(0, Math.min(top + labelH, o.top + obstacleH) - Math.max(top, o.top)), 0);
    const side = top + labelH / 2 >= pointY === below ? 0 : 16;
    return covered * 10 + curve + Math.abs(top - raw) + side;
  };
  const best = candidates.reduce((a, c) => (score(c) < score(a) ? c : a), candidates[0]);
  return Math.min(Math.max(best, 0), Math.max(0, h - labelH));
}

/** A turn card's standing against now: gone, the one coming next, or later (with its wait, untilParts). */
export function turnStanding(e: TideExtreme, now: number, nextAt: number | null): "past" | "next" | "later" {
  if (e.at <= now) return "past";
  return e.at === nextAt ? "next" : "later";
}
