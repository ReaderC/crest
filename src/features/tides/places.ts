// The places whose tides are tracked (settings.tides.places), picked by hand in the tool; none picked, the weather's place
// stands in, as before. Pure, so the list's rules are tested without the app around them.

/** Which clock the tide times read on: the place's own (the tide-table way, the default) or the system's, so several
 * places compare on one clock instead of each on its own. */
export type TideClock = "place" | "system";

/** The saved clock, whatever an older settings file holds (no field at all reads as the place's). */
export const normalizeTideClock = (raw: unknown): TideClock => (raw === "system" ? "system" : "place");

/**
 * The UTC offset (seconds) a tide time is formatted with: the place's, or the system's at that moment (its daylight
 * saving included, read off the date itself). `systemOffsetSec` is only for tests, whose machine sits anywhere.
 */
export function clockOffsetSec(clock: TideClock, placeOffsetSec: number, at: number, systemOffsetSec?: number): number {
  if (clock === "place") return placeOffsetSec;
  return systemOffsetSec ?? -new Date(at).getTimezoneOffset() * 60;
}

export interface TidePlace {
  name: string;
  detail?: string;
  lat: number;
  lon: number;
}

/** A place's identity for caches and selection: its coordinates, as the weather search hands them over. */
export const placeKey = (p: TidePlace): string => `${p.lat},${p.lon}`;

/** At most this many tracked places: each is a request when shown, and the chips row has to stay readable. */
export const MAX_TIDE_PLACES = 8;

/** The saved list, whatever an older or hand-edited settings file holds: real places only, no doubles, capped. */
export function normalizeTidePlaces(raw: unknown): TidePlace[] {
  if (!Array.isArray(raw)) return [];
  const out: TidePlace[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object") continue;
    const { name, detail, lat, lon } = p as Partial<TidePlace>;
    if (typeof name !== "string" || !name || typeof lat !== "number" || typeof lon !== "number") continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const place: TidePlace = { name, lat, lon, ...(typeof detail === "string" && detail ? { detail } : {}) };
    if (!out.some((q) => placeKey(q) === placeKey(place))) out.push(place);
    if (out.length >= MAX_TIDE_PLACES) break;
  }
  return out;
}

/** Adding a place already tracked changes nothing; past the cap the list stands. */
export function addTidePlace(places: readonly TidePlace[], place: TidePlace): TidePlace[] {
  if (places.length >= MAX_TIDE_PLACES || places.some((p) => placeKey(p) === placeKey(place))) return [...places];
  return [...places, place];
}

export function removeTidePlace(places: readonly TidePlace[], key: string): TidePlace[] {
  return places.filter((p) => placeKey(p) !== key);
}

/** The place the closed row and the bar follow: the first tracked, else the weather's. */
export function mainTidePlace(s: { tides?: { places: TidePlace[] }; weather: TidePlace | null }): TidePlace | null {
  return s.tides?.places[0] ?? s.weather;
}
