import type { Place } from "./store";

/** The most cities beside your own: about what the strip shows without scrolling at the Standard size. */
export const MAX_CITIES = 8;

/** A place by its coordinates, as the forecasts are kept: two cities can share a name. */
export const placeKey = (p: { lat: number; lon: number }) => `${p.lat},${p.lon}`;

const within = (v: unknown, max: number): v is number => typeof v === "number" && Math.abs(v) <= max;

/** The list as saved, restored or added to: places with a name and real coordinates, none twice, the first MAX_CITIES. */
export function normalizeCities(list: unknown): Place[] {
  const out: Place[] = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (typeof c?.name !== "string" || !c.name || !within(c.lat, 90) || !within(c.lon, 180)) continue;
    if (out.length < MAX_CITIES && !out.some((o) => placeKey(o) === placeKey(c))) out.push({ name: c.name, detail: typeof c.detail === "string" ? c.detail : "", lat: c.lat, lon: c.lon });
  }
  return out;
}
