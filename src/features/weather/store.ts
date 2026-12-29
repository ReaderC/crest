import { isNotchWindow } from "../../lib/windowKind";
import { useEffect, useMemo, useState } from "react";
import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  Moon,
  Sun,
  type Icon,
} from "../../ui/iconset";
import { settings, updateSettings } from "../../settings/store";
import { lang, t } from "../../i18n";
import type { Hue } from "../themes/hues";
import { createStore } from "../../lib/store";
import { normalizeCities, placeKey } from "./cities";
import { FRESH_MS, dayAt, savedForecast, shownForecast, type SavedForecast } from "./stale";
import { demo } from "../../dev/showcase-data";
import { barShows, onBarShows } from "../taskbar/barPanels";
import { gridPoints, mapFresh, readRainMap, stepKm, type RainMap, type RainRadius } from "./rain";

/*
 * Weather data via Open-Meteo (free, no key). Used by the weather tool and the
 * overview. Location: detected via IP at each start while it is automatic ("auto");
 * a location you pick yourself stays.
 */
export interface Forecast {
  /** humidity, windDir and precip are missing from forecasts saved before 0.5 (lastGood). */
  current: { temp: number; feels: number; code: number; wind: number; day: boolean; humidity?: number; windDir?: number; precip?: number };
  /** rain: chance in %; mm: amount; sunrise and sunset as local "2026-11-04T07:12". */
  daily: { date: string; code: number; max: number; min: number; rain: number; mm?: number; sunrise?: string; sunset?: string }[];
  /** The next hours from the current one, local "2026-11-04T15:00". */
  hourly?: { time: string; temp: number; code: number; day: boolean; rain: number }[];
  /** Set when Open-Meteo failed and this is the last forecast fetched (stale.ts): when it was fetched. */
  savedAt?: number;
  /** The place's UTC offset in seconds; missing from forecasts saved before 0.5 (lastGood). */
  offset?: number;
}

/** WMO weather codes → icon + text. */
export function describe(code: number, day = true): { icon: Icon; text: string; hue: Hue } {
  if (code === 0) return { icon: day ? Sun : Moon, text: t("Klar"), hue: day ? "amber" : "slate" };
  if (code <= 2) return { icon: day ? CloudSun : CloudMoon, text: t(code === 1 ? "Überwiegend klar" : "Teils bewölkt"), hue: day ? "amber" : "slate" };
  if (code === 3) return { icon: Cloud, text: t("Bedeckt"), hue: "slate" };
  if (code <= 48) return { icon: CloudFog, text: t("Nebel"), hue: "slate" };
  if (code <= 57) return { icon: CloudRain, text: t("Nieselregen"), hue: "sky" };
  if (code <= 67 || (code >= 80 && code <= 82)) return { icon: CloudRain, text: t("Regen"), hue: "blue" };
  if (code <= 77 || code === 85 || code === 86) return { icon: CloudSnow, text: t("Schnee"), hue: "cyan" };
  return { icon: CloudLightning, text: t("Gewitter"), hue: "violet" };
}

const cache = new Map<string, { at: number; data: Forecast }>();
/** Survives a restart, unlike `cache`: Open-Meteo answers 503 now and then, and an empty card says less than an older forecast. */
const lastGood = createStore<SavedForecast<Forecast> | null>(null, { persist: "weather-last" });

/** The forecast already read for this place, if any: a view that mounts again starts from it instead of empty. Read hours ago, it says so. */
export function peekForecast(lat: number, lon: number): Forecast | null {
  const key = `${lat},${lon}`;
  const hit = cache.get(key);
  return hit ? shownForecast({ key, ...hit }, key, Date.now(), dayAt(Date.now(), hit.data.offset)) : null;
}

export async function loadForecast(lat: number, lon: number): Promise<Forecast> {
  const key = `${lat},${lon}`;
  const hit = cache.get(key);
  // Only the set place's forecast: the bar shows the saved one, and a city looked at in the tool must not take its place.
  const save = (at: number, data: Forecast) => {
    const home = settings.get().weather;
    if (home && placeKey(home) === key) lastGood.set({ key, at, data });
  };
  if (hit && Date.now() - hit.at < FRESH_MS) {
    // Back to a place read minutes ago: save its forecast again, since the bar shows only the saved one.
    if (lastGood.get()?.key !== key) save(hit.at, hit.data);
    return hit.data;
  }
  try {
    const data = await fetchForecast(lat, lon);
    const at = Date.now();
    cache.set(key, { at, data });
    save(at, data);
    return data;
  } catch (e) {
    // A city's older forecast is in memory only.
    const last = hit ? { key, ...hit } : lastGood.get();
    const saved = savedForecast(last, key, Date.now(), dayAt(Date.now(), last?.data?.offset));
    if (saved) return saved;
    throw e;
  }
}

async function fetchForecast(lat: number, lon: number): Promise<Forecast> {
  // Demo: a made-up week; nothing is asked from Open-Meteo.
  if (demo) return import("../../dev/demo-data").then((m) => m.demoForecast(lat, lon));
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,relative_humidity_2m,precipitation,is_day" +
    "&hourly=temperature_2m,weather_code,is_day,precipitation_probability&forecast_hours=24" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset&timezone=auto&forecast_days=7";
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  // A 503 ("The service is overloaded") still has a JSON body, without the forecast.
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  const r = await res.json();
  return {
    offset: r.utc_offset_seconds,
    current: {
      temp: r.current.temperature_2m,
      feels: r.current.apparent_temperature,
      code: r.current.weather_code,
      wind: r.current.wind_speed_10m,
      day: r.current.is_day === 1,
      humidity: r.current.relative_humidity_2m,
      windDir: r.current.wind_direction_10m,
      precip: r.current.precipitation,
    },
    hourly: r.hourly.time.map((time: string, i: number) => ({
      time,
      temp: r.hourly.temperature_2m[i],
      code: r.hourly.weather_code[i],
      day: r.hourly.is_day[i] === 1,
      rain: r.hourly.precipitation_probability[i] ?? 0,
    })),
    daily: r.daily.time.map((date: string, i: number) => ({
      date,
      code: r.daily.weather_code[i],
      max: r.daily.temperature_2m_max[i],
      min: r.daily.temperature_2m_min[i],
      rain: r.daily.precipitation_probability_max[i] ?? 0,
      mm: r.daily.precipitation_sum[i] ?? 0,
      sunrise: r.daily.sunrise[i],
      sunset: r.daily.sunset[i],
    })),
  };
}

/** One map per place and radius, so switching the radius back and forth reads each only once in MAP_FRESH_MS. */
const rainCache = new Map<string, { key: string; at: number; data: RainMap }>();
let rainPending: { key: string; p: Promise<RainMap> } | null = null;

/** The rain map around a place at a radius: from memory within MAP_FRESH_MS (rain.ts), else one request for the whole grid. */
export function loadRainMap(lat: number, lon: number, radius: RainRadius): Promise<RainMap> {
  const key = `${lat},${lon},${radius}`;
  const hit = rainCache.get(key);
  if (hit && mapFresh(hit, key, Date.now())) return Promise.resolve(hit.data);
  // The map shown again while its read is under way waits for that read instead of spending another 99 calls.
  if (rainPending?.key === key) return rainPending.p;
  const p = fetchRainMap(lat, lon, radius)
    .then((data) => (rainCache.set(key, { key, at: Date.now(), data }), data))
    .finally(() => rainPending?.p === p && (rainPending = null));
  rainPending = { key, p };
  return p;
}

async function fetchRainMap(lat: number, lon: number, radius: RainRadius): Promise<RainMap> {
  // Demo: showers made up around the place; nothing is asked from Open-Meteo.
  if (demo) return import("../../dev/demo-data").then((m) => m.demoRainMap());
  const grid = gridPoints(lat, lon, stepKm(radius));
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${grid.map((g) => g.lat).join(",")}&longitude=${grid.map((g) => g.lon).join(",")}` +
    "&hourly=precipitation&forecast_days=1&timezone=auto";
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  return readRainMap(await res.json());
}

/**
 * How long a map waits before it is read: the arrow keys pass through every city of the strip (#150), and each map costs 99 of the 600
 * calls Open-Meteo allows a minute, and up to 16 tiles, so only one stayed on is read. Nothing for a map read before, or without cities.
 */
export const mapWait = (key: string) => (rainCache.has(key) || !weatherCities.get().length ? 0 : 400);
/** After a failure: Open-Meteo counts by the minute, so a map refused for too many calls comes then. */
const MAP_RETRY_MS = 60_000;

/**
 * The rain map for the place shown, read while a view showing it is mounted, in the notch or a bar: unlike the forecast, each window
 * asks for it itself, since it is read only while someone looks at it. A failed read keeps the last map of this place and sets
 * `failed`; it is tried again a minute later, when the map is shown again or the PC comes back online.
 */
export function useRainMap(place: { lat: number; lon: number }): { map: RainMap | null; failed: boolean } {
  const { rainRadius } = settings.use();
  const key = `${placeKey(place)},${rainRadius}`;
  const [got, setGot] = useState<{ key: string; map: RainMap | null; failed: boolean } | null>(() =>
    rainCache.has(key) ? { key, map: rainCache.get(key)!.data, failed: false } : null,
  );
  useEffect(() => {
    let alive = true;
    let next = 0;
    const load = () => {
      window.clearTimeout(next);
      void loadRainMap(place.lat, place.lon, rainRadius).then(
        (map) => alive && setGot({ key, map, failed: false }),
        () => {
          if (!alive) return;
          setGot((cur) => ({ key, map: cur?.key === key ? cur.map : null, failed: true }));
          next = window.setTimeout(load, MAP_RETRY_MS);
        },
      );
    };
    next = window.setTimeout(load, mapWait(key));
    window.addEventListener("online", load);
    return () => {
      alive = false;
      window.clearTimeout(next);
      window.removeEventListener("online", load);
    };
  }, [key]);
  return got && got.key === key ? got : { map: null, failed: false };
}

export interface Place {
  name: string;
  detail: string;
  lat: number;
  lon: number;
}

/** The other cities the Weather tool shows when one is picked there (#150), in the order added. The rest of Crest keeps to the set place. */
export const weatherCities = createStore<Place[]>([], { persist: "weather-cities" });
// A broken or foreign entry becomes a clean list rather than a view that throws.
weatherCities.set(normalizeCities);

export const cityActions = {
  add: (p: Place) => weatherCities.set((list) => normalizeCities([...list, p])),
  remove: (p: Place) => weatherCities.set((list) => list.filter((c) => placeKey(c) !== placeKey(p))),
};

/** Location search (Open-Meteo geocoding). */
export async function searchPlaces(q: string): Promise<Place[]> {
  if (demo) return import("../../dev/demo-data").then((m) => m.searchDemoPlaces(q));
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=4&language=${lang().slice(0, 2)}`;
  const r = await (await fetch(url, { signal: AbortSignal.timeout(10_000) })).json();
  return (r.results ?? []).map((p: { name: string; admin1?: string; country?: string; latitude: number; longitude: number }) => ({
    name: p.name,
    detail: [p.admin1, p.country].filter(Boolean).join(", "),
    lat: p.latitude,
    lon: p.longitude,
  }));
}

/** Location picked by hand → stays fixed, no more IP detection. */
export function choosePlace(p: Place) {
  updateSettings({ weather: { name: p.name, detail: p.detail, lat: p.lat, lon: p.lon, auto: false } });
}

/** Approximate location from the IP (city level). Two keyless services, the second as fallback. */
async function placeFromIp(): Promise<{ name: string; lat: number; lon: number } | null> {
  // Demo: no IP lookup; a fixed place.
  if (demo) return { name: "Amsterdam", lat: 52.37, lon: 4.89 };
  const sources = ["https://get.geojs.io/v1/ip/geo.json", "https://ipwho.is/"];
  for (const url of sources) {
    try {
      const r = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json();
      const lat = Number(r.latitude);
      const lon = Number(r.longitude);
      if (typeof r.city === "string" && r.city && Number.isFinite(lat) && Number.isFinite(lon)) return { name: r.city, lat, lon };
    } catch {
      // Next service.
    }
  }
  return null;
}

let detecting: Promise<boolean> | null = null;

/**
 * Sets the location via IP if none is picked yet or "automatic" is on, once per
 * start. `force` = the user picked "automatic".
 */
export function detectPlace(force = false): Promise<boolean> {
  const w = settings.get().weather;
  if (!force && w && !w.auto) return Promise.resolve(true);
  if (detecting && !force) return detecting;
  detecting = placeFromIp().then((p) => {
    const cur = settings.get().weather;
    if (!p) {
      // Next call tries again, instead of staying failed until a restart.
      detecting = null;
      return !force && !!cur;
    }
    // Don't overwrite if the user has picked one in the meantime.
    if (!force && cur && !cur.auto) return true;
    updateSettings({ weather: { ...p, auto: true } });
    return true;
  });
  return detecting;
}

/** In the notch: the set place's forecast read here, and the place looked up while none is set. */
function useLoadedForecast(everyMs = 0, on = true): Forecast | null | "error" {
  const place = settings.use((s) => s.weather);
  useEffect(() => {
    if (place || !on) return;
    const detect = () => void detectPlace();
    detect();
    window.addEventListener("online", detect);
    return () => window.removeEventListener("online", detect);
  }, [place, on]);
  return usePlaceForecast(on ? place : null, everyMs);
}

/**
 * A place's forecast, read as it shows, again when the PC comes back online and 30 s after a failure; null without a place. The Weather
 * tool reads the city picked there with it, in the notch or a bar: as for the rain map, each window asks for it itself.
 */
export function usePlaceForecast(place: { lat: number; lon: number } | null, everyMs = 0): Forecast | null | "error" {
  const key = place ? placeKey(place) : "";
  // Tagged with its place, so a reading of the previous place is never shown under the new one.
  const [got, setGot] = useState<{ key: string; v: Forecast | "error" } | null>(null);
  useEffect(() => {
    if (!place) return;
    let alive = true;
    let retry = 0;
    const load = () => {
      window.clearTimeout(retry);
      return loadForecast(place.lat, place.lon)
        .then((v) => {
          if (!alive) return;
          setGot({ key, v });
          // The saved forecast stands in for a failed read: try again soon too.
          if (v.savedAt) retry = window.setTimeout(load, 30_000);
        })
        .catch(() => {
          if (!alive) return;
          // A later failure keeps the reading there is for this place; try again soon.
          setGot((cur) => (cur && cur.key === key && cur.v !== "error" ? cur : { key, v: "error" }));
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
  }, [key, everyMs]);
  // A place read before shows at once, while it is read again.
  const before = useMemo(() => place && peekForecast(place.lat, place.lon), [key]);
  return got && got.key === key ? got.v : before;
}

/** In the bar: the forecast the notch saved for the set place, followed as the notch saves a newer one; null while none is saved. */
function useSavedForecast(): Forecast | null {
  const place = settings.use().weather;
  const saved = lastGood.use();
  return place ? shownForecast(saved, placeKey(place), Date.now(), dayAt(Date.now(), saved?.data?.offset)) : null;
}

/**
 * Forecast for the set location; null while loading or without a location, "error" on failure. `everyMs`: read again that often (the
 * closed row's part stays mounted for hours). Only the notch asks Open-Meteo and looks the place up; the bar shows what the notch saved,
 * which the notch loads while a bar shows the weather (below). Chosen once per window, so a view always calls the same hooks.
 */
export const useForecast: (everyMs?: number, on?: boolean) => Forecast | null | "error" = isNotchWindow ? useLoadedForecast : useSavedForecast;

/** Overview shows the weather in its header unless that part is switched off (overview/parts.ts). */
const overviewWeather = () => settings.get().productivity.overview.weather;

// On start, only when the weather shows somewhere (its tool or the Overview header): first run or "automatic"
// → location from IP (detectPlace leaves a hand-picked one alone).
const shown = settings.get().tools.some((x) => (x.id === "weather" || (x.id === "overview" && overviewWeather())) && x.enabled);
// The notch alone looks the place up, and writes it to the settings the other windows follow.
if (shown && isNotchWindow) void detectPlace();

/*
 * In the notch, for a bar's panel that shows the weather (its tool, or the Overview's header): what the tool does here on mount, until
 * neither shows. The place is looked up while none is set, and again when the PC comes back online; the forecast is loaded, and again
 * 30 s after a failure. The bar shows the forecast this saves.
 */
/** What the notch loads for the bars: "" nothing, "?" the place while none is set, or the place's key. */
let barKey = "";
/** Counts the attempts, so only the latest one schedules the next. */
let barTry = 0;
let barRetry = 0;

function loadForBars() {
  const at = ++barTry;
  window.clearTimeout(barRetry);
  if (!barKey) return;
  const p = settings.get().weather;
  // Without a place the lookup is tried again only once the network is back (below), as the tool's is: not every 30 s for as long
  // as the PC stays offline.
  if (!p) return void detectPlace();
  // The saved forecast stands in for a failed read, as in the tool: try again soon too.
  const done = loadForecast(p.lat, p.lon).then((f) => !f.savedAt, () => false);
  void done.then((ok) => {
    if (!ok && at === barTry) barRetry = window.setTimeout(loadForBars, 30_000);
  });
}

/** Starts when a bar begins to show the weather or the place changes, and stops when none shows it; the settings notify on any change. */
function followBars() {
  const p = settings.get().weather;
  const key = !barShows("weather") && !(barShows("overview") && overviewWeather()) ? "" : p ? `${p.lat},${p.lon}` : "?";
  if (key === barKey) return;
  barKey = key;
  loadForBars();
}

if (isNotchWindow) {
  // Either one calls, and both are read: a panel switching from the Weather tool to the Overview goes on with the same load.
  onBarShows("weather", followBars);
  onBarShows("overview", followBars);
  settings.subscribe(followBars);
  // Back online, the tool looks the place up or reads the forecast again (useLoadedForecast): so does the load for the bars.
  window.addEventListener("online", loadForBars);
}
