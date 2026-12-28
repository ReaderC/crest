import { hourStart } from "./hours.ts";

/*
 * The rain map's grid and data, from Open-Meteo's hourly precipitation at many points in one request
 * (the fetch is in store.ts, the drawing in RainMap.tsx).
 */

/** 11 by 9 points: Open-Meteo counts each coordinate as one call of its 10,000 a day, so one read costs 99. */
export const MAP_COLS = 11;
export const MAP_ROWS = 9;
/** The place, in the middle of the grid. */
export const CENTRE = (MAP_ROWS >> 1) * MAP_COLS + (MAP_COLS >> 1);
/** How far the map reaches from the place, in km, as the map's picker offers it: the street, the town, the region around it. */
export const RAIN_RADII = [5, 15, 30] as const;
export type RainRadius = (typeof RAIN_RADII)[number];

/** A saved radius, or 15 km for anything else. */
export const normalizeRainRadius = (r: unknown): RainRadius => (RAIN_RADII.includes(r as RainRadius) ? (r as RainRadius) : 15);

/** The points' spacing for a radius: the grid's 11 columns reach 5.5 steps each way, a tenth past the radius. */
export const stepKm = (radius: RainRadius): number => radius / 5;
/** A read costs 99 calls: reused this long for the same place. */
export const MAP_FRESH_MS = 30 * 60_000;

/** The mm/h where each band starts: light, moderate, heavy, and over 10 very heavy. */
const BANDS = [0.1, 1, 4];
/** A radar's colours for the bands after none: light blue, blue, orange, magenta. Mid tones, seen on light and dark themes. */
export const RAIN_COLOURS = ["#5aa9ec", "#1f5fd6", "#f29a16", "#d8237d"];

const KM_PER_DEG = 111.32;
const round = (x: number) => Math.round(x * 1e4) / 1e4;

/** The grid's points around a place, north row first and west to east, cells about `step` km square on the ground. */
export function gridPoints(lat: number, lon: number, step: number): { lat: number; lon: number }[] {
  const dLat = step / KM_PER_DEG;
  // A degree of longitude shrinks with the latitude; held at 85° so the step stays finite at the poles.
  const dLon = dLat / Math.cos((Math.min(85, Math.abs(lat)) * Math.PI) / 180);
  const points = [];
  for (let r = 0; r < MAP_ROWS; r++)
    for (let c = 0; c < MAP_COLS; c++) {
      const x = lon + (c - (MAP_COLS >> 1)) * dLon;
      points.push({
        lat: round(Math.max(-90, Math.min(90, lat + ((MAP_ROWS >> 1) - r) * dLat))),
        lon: round(x >= 180 ? x - 360 : x < -180 ? x + 360 : x),
      });
    }
  return points;
}

/** 0 for no rain (under 0.1 mm/h), 1 light, 2 moderate, 3 heavy (4 to 10), 4 very heavy. */
export function rainBand(mm: number): 0 | 1 | 2 | 3 | 4 {
  if (!(mm >= BANDS[0])) return 0;
  return mm > 10 ? 4 : mm >= BANDS[2] ? 3 : mm >= BANDS[1] ? 2 : 1;
}

/** Open-Meteo's elevation is 0 over the sea; land below sea level (polders) is negative. */
export const isSea = (elevation: number | undefined) => elevation !== undefined && Math.abs(elevation) < 0.5;

/** The hour `now` is in, as an index into the place's hours; the nearest end outside them. */
export function hourIndex(times: string[], offset: number, now: number): number {
  let i = 0;
  while (i + 1 < times.length && hourStart(times[i + 1], offset) <= now) i++;
  return i;
}

export const mapFresh = (cached: { key: string; at: number } | null, key: string, now: number) =>
  !!cached && cached.key === key && now - cached.at < MAP_FRESH_MS;

export interface RainMap {
  /** The place's hours of today, local "2026-11-29T15:00". */
  times: string[];
  offset: number;
  /** In gridPoints' order; mm per hour lined up with `times`. */
  cells: { sea: boolean; mm: number[] }[];
}

interface Point {
  elevation?: number;
  utc_offset_seconds: number;
  hourly: { time: string[]; precipitation: (number | null)[] };
}

/**
 * Open-Meteo's answer, a list in the order of the coordinates (an object for one). timezone=auto gives each point its own zone (GMT
 * at sea), so every point's hours are matched to the place's by instant; an hour a point has not is no rain.
 */
export function readRainMap(r: Point | Point[], centre = CENTRE): RainMap {
  const list = Array.isArray(r) ? r : [r];
  const { time: times } = list[centre].hourly;
  const offset = list[centre].utc_offset_seconds;
  return {
    times,
    offset,
    cells: list.map((p) => {
      const at = new Map(p.hourly.time.map((x, j) => [hourStart(x, p.utc_offset_seconds), p.hourly.precipitation[j] ?? 0]));
      return { sea: isSea(p.elevation), mm: times.map((x) => at.get(hourStart(x, offset)) ?? 0) };
    }),
  };
}

/** One of OpenStreetMap's tiles under the map, placed in percent of the grid's box (which it may overhang). */
export interface MapTile {
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The tiles draw the grid's width in this many pixels or up to twice as many: sharp at 200 % on a map a couple of hundred points wide, in 16 tiles at most. */
const TILE_TARGET_PX = 384;

/**
 * OpenStreetMap's tiles behind the grid around a place (RainMap.tsx), at the first zoom that draws the grid's width in at least
 * TILE_TARGET_PX pixels. Web Mercator across, and down too: over the grid's height its rows stay even to within a pixel.
 * shortcut: a grid across the 180th meridian or past 85° gets tiles only on its main side, fine until someone lives there.
 */
export function mapTiles(lat: number, lon: number, step: number): { z: number; tiles: MapTile[] } {
  const dLat = step / KM_PER_DEG;
  const dLon = dLat / Math.cos((Math.min(85, Math.abs(lat)) * Math.PI) / 180);
  const north = Math.min(85, lat + (MAP_ROWS / 2) * dLat);
  const south = Math.max(-85, lat - (MAP_ROWS / 2) * dLat);
  const west = lon - (MAP_COLS / 2) * dLon;
  const east = lon + (MAP_COLS / 2) * dLon;
  const z = Math.max(3, Math.min(14, Math.ceil(Math.log2(((TILE_TARGET_PX / 256) * 360) / (east - west)))));
  const n = 2 ** z;
  const mx = (l: number) => ((l + 180) / 360) * n;
  const my = (l: number) => ((1 - Math.asinh(Math.tan((l * Math.PI) / 180)) / Math.PI) / 2) * n;
  const [x0, x1, y0, y1] = [mx(west), mx(east), my(north), my(south)];
  const tiles: MapTile[] = [];
  for (let ty = Math.floor(y0); ty < y1; ty++)
    for (let tx = Math.floor(x0); tx < x1; tx++) {
      if (ty < 0 || ty >= n) continue;
      tiles.push({
        x: ((tx % n) + n) % n,
        y: ty,
        left: ((tx - x0) / (x1 - x0)) * 100,
        top: ((ty - y0) / (y1 - y0)) * 100,
        width: 100 / (x1 - x0),
        height: 100 / (y1 - y0),
      });
    }
  return { z, tiles };
}
