import { useEffect, useState } from "react";
import { isNotchWindow } from "../../lib/windowKind";
import { createStore } from "../../lib/store";
import { demo } from "../../dev/showcase-data";
import { detectPlace } from "../weather/store";
import { hourStart } from "../weather/hours";
import type { TidePoint } from "./tide";
import { placeKey, type TidePlace } from "./places";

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
export type TideReading = TideData | "none" | "error";

/** Hourly data, read again at most this often while something shows it. */
const FRESH_MS = 30 * 60_000;

interface Saved {
  key: string;
  at: number;
  data: TideData | "none";
}

/** Survives a restart and reaches the bar's window, unlike a memory cache: ten days of points cover a closed notch. */
/** Per place, keyed by coordinates: switching places shows the saved curve at once, and the bar reads the main place's. */
const saved = createStore<Record<string, Saved>>({}, { persist: "tides-last" });
const cache = new Map<string, Saved>();

export async function loadTides(lat: number, lon: number): Promise<TideData | "none"> {
  const key = `${lat},${lon}`;
  const hit = cache.get(key) ?? saved.get()[key] ?? null;
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.data;
  const data = await fetchTides(lat, lon);
  const entry = { key, at: Date.now(), data };
  cache.set(key, entry);
  saved.set((all) => ({ ...all, [key]: entry }));
  return data;
}

async function fetchTides(lat: number, lon: number): Promise<TideData | "none"> {
  // Demo: a made-up semidiurnal tide; nothing is asked from Open-Meteo.
  if (demo) return demoTides();
  const url =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}` +
    "&hourly=sea_level_height_msl&timezone=auto&forecast_days=16";
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`open-meteo marine ${res.status}`);
  const r = await res.json();
  const offset: number = r.utc_offset_seconds ?? 0;
  const times: string[] = r.hourly?.time ?? [];
  const heights: (number | null)[] = r.hourly?.sea_level_height_msl ?? [];
  const points = times
    .map((time, i) => ({ at: hourStart(time, offset), height: heights[i] }))
    .filter((p): p is TidePoint => typeof p.height === "number" && Number.isFinite(p.height));
  // A place the model has no sea for answers with nulls; too few points is the same answer.
  return points.length < 12 ? "none" : { points, offset };
}

function demoTides(): TideData {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const points = Array.from({ length: 241 }, (_, i) => ({
    at: start + i * 3_600_000,
    height: 1.1 * Math.cos(((i - 3) / 12.4) * 2 * Math.PI) + 0.2,
  }));
  return { points, offset: -now.getTimezoneOffset() * 60 };
}

/** The saved reading for this place while its curve still covers now; null when there is none to show. */
function savedFor(key: string): TideData | "none" | null {
  const s = saved.get()[key];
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
    let alive = true;
    let retry = 0;
    const load = () => {
      window.clearTimeout(retry);
      return loadTides(place.lat, place.lon)
        .then((v) => alive && setGot({ key, v }))
        .catch(() => {
          if (!alive) return;
          // A failed read keeps the curve there is; with none, it says so and tries again soon.
          setGot((cur) => (cur && cur.key === key && cur.v !== "error" ? cur : { key, v: "error" }));
          retry = window.setTimeout(load, 60_000);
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
