import { useEffect, useState } from "react";
import { isNotchWindow } from "../../lib/windowKind";
import { createStore } from "../../lib/store";
import { demo } from "../../dev/showcase-data";
import { detectPlace } from "../weather/store";
import { hourStart } from "../weather/hours";
import type { TidePoint } from "./tide";
import { mainTidePlace, placeKey, type TidePlace } from "./places";
import { settings } from "../../settings/store";
import { onBarShows } from "../taskbar/barPanels";

/*
 * The tide at a tracked place (settings.tides.places, places.ts; none tracked, the weather's place), from Open-Meteo's marine model: free, no key,
 * hourly sea level for as many days as the model has heights for (about nine or ten; the API takes sixteen days of times and nulls the heights past its horizon, checked 2026-12-25). Only the notch asks; the bar and the panel read what the notch saved, as with the weather.
 * Inland the model has no sea to give: every height is null, which is an answer ("none"), not a failure.
 */
export interface TideData {
  points: TidePoint[];
  /** The place's UTC offset in seconds, for its clock's days and hours. */
  offset: number;
}

/** What a view shows: the curve, "none" for a place with no sea, "error" when Open-Meteo could not be asked. */
type TideReading = TideData | "none" | "error";

/** Hourly data, read again at most this often while something shows it. */
const FRESH_MS = 30 * 60_000;

interface Saved {
  at: number;
  data: TideData | "none";
}

/**
 * Survives a restart and reaches the bar's window, unlike a memory cache: ten days of points cover a closed notch.
 * Per place, keyed by coordinates: switching places shows the saved curve at once, and the bar reads the main place's.
 */
const saved = createStore<Record<string, Saved>>({}, { persist: "tides-last" });

/** One read per place at a time: the part and the panel asking together share it. */
const pending = new Map<string, Promise<TideData | "none">>();

async function loadTides(lat: number, lon: number): Promise<TideData | "none"> {
  const key = `${lat},${lon}`;
  const hit = savedEntry(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.data;
  const flying = pending.get(key);
  if (flying) return flying;
  const read = fetchTides(lat, lon)
    .then((data) => {
      saved.set((all) => pruneSaved({ ...all, [key]: { at: Date.now(), data } }));
      return data;
    })
    .finally(() => pending.delete(key));
  pending.set(key, read);
  return read;
}

/** The newest sixteen places stay; a place untracked or drifted away from does not keep its curve forever. */
function pruneSaved(all: Record<string, Saved>): Record<string, Saved> {
  const keys = Object.keys(all);
  if (keys.length <= 16) return all;
  const keep = new Set(keys.sort((a, b) => (all[b]?.at ?? 0) - (all[a]?.at ?? 0)).slice(0, 16));
  return Object.fromEntries(Object.entries(all).filter(([k]) => keep.has(k)));
}

/** A saved entry read back with its shape checked: an older or hand-edited store must not crash the hook. */
function savedEntry(key: string): Saved | null {
  const s = saved.get()[key] as Saved | undefined;
  if (!s || typeof s.at !== "number") return null;
  if (s.data === "none") return s;
  const points = (s.data as TideData | undefined)?.points;
  if (!Array.isArray(points) || typeof s.data.offset !== "number") return null;
  return points.every((p) => p && Number.isFinite(p.at) && Number.isFinite(p.height)) ? s : null;
}

async function fetchTides(lat: number, lon: number): Promise<TideData | "none"> {
  // Demo: a made-up semidiurnal tide; nothing is asked from Open-Meteo.
  if (demo) return demoTides();
  const url =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}` +
    // past_days: yesterday rides along so the last turn before midnight is in the data — without it a place
    // whose low water falls just after midnight has no previous turn and its progress reads 0% (tide.ts).
    "&hourly=sea_level_height_msl&timezone=auto&forecast_days=16&past_days=1";
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`open-meteo marine ${res.status}`);
  const r = await res.json();
  const offset = typeof r.utc_offset_seconds === "number" ? r.utc_offset_seconds : 0;
  const times: string[] = Array.isArray(r.hourly?.time) ? r.hourly.time : [];
  const heights: (number | null)[] = Array.isArray(r.hourly?.sea_level_height_msl) ? r.hourly.sea_level_height_msl : [];
  const points = times
    .map((time, i) => ({ at: typeof time === "string" ? hourStart(time, offset) : NaN, height: heights[i] }))
    .filter((p): p is TidePoint => Number.isFinite(p.at) && typeof p.height === "number" && Number.isFinite(p.height));
  // A place the model has no sea for answers with nulls; too few points is the same answer.
  return points.length < 12 ? "none" : { points, offset };
}

function demoTides(): TideData {
  const now = new Date();
  // Yesterday too, as the real request asks (past_days above), so the demo's progress has a previous turn.
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const points = Array.from({ length: 265 }, (_, i) => ({
    at: start + i * 3_600_000,
    height: 1.1 * Math.cos(((i - 3) / 12.4) * 2 * Math.PI) + 0.2,
  }));
  return { points, offset: -now.getTimezoneOffset() * 60 };
}

/** The saved reading for this place while its curve still covers now; null when there is none to show. */
function savedFor(key: string): TideData | "none" | null {
  const s = savedEntry(key);
  if (!s) return null;
  if (s.data === "none") return Date.now() - s.at < 12 * 3_600_000 ? "none" : null;
  const last = s.data.points[s.data.points.length - 1];
  return last && last.at > Date.now() ? s.data : null;
}

/** In the notch: read here, and the place looked up while none is set (the weather's detection). */
function useLoadedTides(place: TidePlace | null, everyMs = 0, on = true): TideReading | null {
  const key = place ? placeKey(place) : "";
  const [got, setGot] = useState<{ key: string; v: TideReading } | null>(() => {
    const d = place && savedFor(key);
    return d ? { key, v: d } : null;
  });
  useEffect(() => {
    if (place || !on) return;
    const detect = () => void detectPlace();
    detect();
    window.addEventListener("online", detect);
    return () => window.removeEventListener("online", detect);
  }, [place, on]);
  useEffect(() => {
    if (!place || !on) return;
    // Switching places shows the saved curve at once, as the first mount does, while the fresh read runs.
    const kept = savedFor(key);
    if (kept) setGot((cur) => (cur && cur.key === key ? cur : { key, v: kept }));
    let alive = true;
    let retry = 0;
    const load = () => {
      window.clearTimeout(retry);
      return loadTides(place.lat, place.lon)
        .then((v) => alive && setGot({ key, v }))
        .catch(() => {
          if (!alive) return;
          // A failed read keeps the curve there is; with none, it says so and tries again soon.
          const kept = savedFor(key);
          setGot((cur) =>
            cur && cur.key === key && cur.v !== "error" ? cur : { key, v: kept ?? "error" },
          );
          retry = window.setTimeout(load, 30_000);
        });
    };
    void load();
    const id = everyMs ? window.setInterval(load, everyMs) : 0;
    window.addEventListener("online", load);
    return () => {
      alive = false;
      window.clearInterval(id);
      window.clearTimeout(retry);
      window.removeEventListener("online", load);
    };
  }, [place?.lat, place?.lon, everyMs, on]);
  return got && got.key === key ? got.v : null;
}

/** In the bar: what the notch saved for the set place, followed as it saves a newer curve. */
function useSavedTides(place: TidePlace | null): TideReading | null {
  saved.use();
  return place ? savedFor(placeKey(place)) : null;
}

/**
 * The tide for one place; null while loading or without a place. `everyMs`: read again that often (the closed row's part stays
 * mounted for hours) — only the place shown and the main place are read on a timer, the rest when opened. Only the notch asks
 * Open-Meteo; chosen once per window, so a view calls the same hooks.
 */
export const useTides: (place: TidePlace | null, everyMs?: number, on?: boolean) => TideReading | null = isNotchWindow ? useLoadedTides : useSavedTides;

/*
 * In the notch, for a bar's panel showing the tides: what the tool does here on mount, until it stops showing. The bar
 * reads the saved curves (useSavedTides), so every tracked place is read here — the panel there can switch chips and
 * add a place (the settings change is followed), and none of them may sit on a skeleton the notch never filled.
 * The weather's loadForBars is the same shape for its one place.
 */
let barOn = false;
let barRetry = 0;

function loadForBars() {
  window.clearTimeout(barRetry);
  if (!barOn) return;
  const s = settings.get();
  const places = s.tides.places.length ? s.tides.places : [mainTidePlace(s)].filter((p): p is TidePlace => !!p);
  if (!places.length) return void detectPlace();
  void Promise.allSettled(places.map((p) => loadTides(p.lat, p.lon))).then((rs) => {
    if (barOn && rs.some((r) => r.status === "rejected")) barRetry = window.setTimeout(loadForBars, 30_000);
  });
}

if (isNotchWindow) {
  onBarShows("tides", (shown) => {
    barOn = shown;
    loadForBars();
  });
  settings.subscribe(() => {
    if (barOn) loadForBars();
  });
  window.addEventListener("online", loadForBars);
}
