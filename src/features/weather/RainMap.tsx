import { useEffect, useState } from "react";
import { CloudSun, GlobeHemisphereWest, Pause, Play } from "../../ui/iconset";
import { Segmented, Skeleton, Slider } from "../../ui/controls";
import { useStill } from "../../design/still";
import { formatTime } from "../../lib/format";
import { locale, t } from "../../i18n";
import { GLOW_PIXEL, pixelGrid } from "../taskbar/window/glow";
import { mapTile, openMeetingLink } from "../../platform/services";
import { settings, updateSettings } from "../../settings/store";
import { CENTRE, MAP_COLS, MAP_ROWS, RAIN_COLOURS, RAIN_RADII, hourIndex, mapTiles, normalizeRainRadius, rainBand, stepKm, type MapTile, type RainRadius } from "./rain";
import { mapWait, useRainMap } from "./store";

/** Auto-play moves one hour on this often: slow enough to read each hour's map. */
const PLAY_MS = 900;
const MASK = pixelGrid();

/**
 * Today's rain around the place, hour by hour: each of rain.ts's points a square block of the bar glow's pixels (glow.ts) over
 * OpenStreetMap's map of the area (or, without it, land and sea in two fills so the coast shows), rain in a radar's colours, the
 * place ringed in the middle. Under it a slider over the hours
 * and, unless motion is reduced, a play button that loops through them.
 */
export function RainMapView({ place }: { place: { lat: number; lon: number } }) {
  const { map, failed } = useRainMap(place);
  const { rainRadius } = settings.use();
  const tiles = useTiles(place.lat, place.lon, rainRadius);
  const still = useStill();
  const [hour, setHour] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const count = map?.times.length ?? 0;
  const shown = map ? Math.min(hour ?? hourIndex(map.times, map.offset, Date.now()), count - 1) : 0;

  useEffect(() => {
    if (!playing || still || count === 0) return;
    const id = window.setInterval(() => setHour((h) => ((h ?? 0) + 1) % count), PLAY_MS);
    return () => window.clearInterval(id);
  }, [playing, still, count]);

  const label = map && count > 0 ? formatTime(new Date(map.times[shown])) : "";
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 rounded-[14px] bg-fill-1 p-2 material:rounded-[16px]">
      <div className="flex min-h-0 flex-1 gap-2">
        {/* A size container: the cells take the largest whole number of pixels that fits 11 across and 9 down. */}
        <div className="relative min-w-0 flex-1 [container-type:size]">
          {map ? (
            <div
              className="absolute inset-0 flex items-center justify-center"
              style={{ ["--cell" as string]: `round(down, min(100cqw / ${MAP_COLS}, 100cqh / ${MAP_ROWS}), ${GLOW_PIXEL}px)` }}
            >
              <div className="relative">
                {tiles && (
                  <div
                    aria-hidden
                    className="absolute inset-0 overflow-clip opacity-70 [filter:grayscale(0.6)] [[data-theme=dark]_&]:opacity-60 [[data-theme=dark]_&]:[filter:invert(1)_hue-rotate(180deg)_grayscale(0.5)_brightness(0.9)]"
                  >
                    {tiles.map((t) => (
                      <img
                        key={`${t.x},${t.y}`}
                        src={t.src}
                        alt=""
                        draggable={false}
                        className="absolute max-w-none"
                        style={{ left: `${t.left}%`, top: `${t.top}%`, width: `${t.width}%`, height: `${t.height}%` }}
                      />
                    ))}
                  </div>
                )}
                <div
                  aria-hidden
                  className="grid"
                  style={{ gridTemplateColumns: `repeat(${MAP_COLS}, var(--cell))`, gridAutoRows: "var(--cell)", maskImage: MASK, maskComposite: "intersect" }}
                >
                  {map.cells.map((c, i) => {
                    const band = rainBand(c.mm[shown]);
                    // Over the map, a cell without rain lets it show; without it, the cell draws land or sea.
                    if (!band) return <span key={i} className={tiles ? undefined : c.sea ? "bg-fill-2" : "bg-fill-3"} />;
                    return <span key={i} style={{ background: RAIN_COLOURS[band - 1], opacity: tiles ? 0.85 : undefined }} />;
                  })}
                </div>
                {tiles && (
                  <button
                    onClick={() => void openMeetingLink("https://www.openstreetmap.org/copyright")}
                    className="absolute bottom-0 left-0 rounded-tr-[4px] bg-elevated/80 px-1 text-[9px] leading-[13px] text-label-2 hover:text-label"
                  >
                    © OpenStreetMap
                  </button>
                )}
                <span
                  className="absolute rounded-full ring-2 ring-accent material:ring-primary"
                  style={{ width: "var(--cell)", height: "var(--cell)", left: `calc(var(--cell) * ${CENTRE % MAP_COLS})`, top: `calc(var(--cell) * ${Math.floor(CENTRE / MAP_COLS)})` }}
                />
              </div>
            </div>
          ) : failed ? null : (
            <Skeleton className="absolute inset-0" />
          )}
          {failed && (
            <div className="absolute inset-0 flex items-end justify-center p-1 text-center">
              <span className="rounded-full bg-elevated px-2 py-0.5 text-caption text-label-2">{t("Wetter gerade nicht erreichbar")}</span>
            </div>
          )}
        </div>
        <Legend />
      </div>
      {map && count > 0 && (
        <div className="flex h-5 shrink-0 items-center gap-2">
          {!still && (
            <button
              onClick={() => {
                setHour(shown);
                setPlaying(!playing);
              }}
              title={playing ? t("Pause") : t("Abspielen")}
              aria-label={playing ? t("Pause") : t("Abspielen")}
              className="pressable flex size-5 shrink-0 items-center justify-center text-label-2 hover:text-label"
            >
              {playing ? <Pause size={12} weight="fill" /> : <Play size={12} weight="fill" />}
            </button>
          )}
          <Slider
            value={shown}
            min={0}
            max={count - 1}
            label={t("Stunde")}
            valueText={label}
            onChange={(v) => {
              setPlaying(false);
              setHour(v);
            }}
          />
          <span className="tabular min-w-11 shrink-0 text-end text-caption font-semibold whitespace-nowrap text-label">{label}</span>
          <RadiusPicker value={rainRadius} />
        </div>
      )}
    </div>
  );
}

/** The radar's colours with where each starts and ends in mm/h, the band's name on hover. */
function Legend() {
  const n = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 });
  const names = [t("Leichter Regen"), t("Mäßiger Regen"), t("Starker Regen"), t("Sehr starker Regen")];
  const ranges = [`${n.format(0.1)}-${n.format(1)}`, `${n.format(1)}-${n.format(4)}`, `${n.format(4)}-${n.format(10)}`, `> ${n.format(10)}`];
  return (
    <div dir="ltr" className="flex shrink-0 flex-col justify-end gap-1 text-caption text-label-3">
      <span>mm/h</span>
      {ranges.map((r, i) => (
        <span key={r} className="tabular flex items-center gap-1.5 whitespace-nowrap" title={names[i]}>
          <span className="size-2 rounded-[2px]" style={{ background: RAIN_COLOURS[i] }} />
          {r}
        </span>
      ))}
    </div>
  );
}

/** How far the map reaches from the place: 5, 15 or 30 km, kept in the settings for the notch and the bars alike. */
function RadiusPicker({ value }: { value: RainRadius }) {
  return (
    <div dir="ltr" className="flex shrink-0 items-center gap-1 text-caption text-label-3">
      <Segmented
        id="rain-radius"
        size="sm"
        label={t("Umkreis der Karte")}
        value={String(value)}
        options={RAIN_RADII.map((r) => ({ value: String(r), label: r }))}
        onChange={(v) => updateSettings({ rainRadius: normalizeRainRadius(Number(v)) })}
      />
      km
    </div>
  );
}

/** Switches the forecast's area to the rain map and back. */
export function MapToggle({ on, onChange, className = "" }: { on: boolean; onChange: (on: boolean) => void; className?: string }) {
  const I = on ? CloudSun : GlobeHemisphereWest;
  return (
    <button
      onClick={() => onChange(!on)}
      aria-pressed={on}
      title={t("Regenkarte")}
      aria-label={t("Regenkarte")}
      className={`pressable flex shrink-0 items-center justify-center rounded-full text-label-2 hover:text-label aria-pressed:text-label ${className}`}
    >
      <I size={14} weight={on ? "fill" : "regular"} />
    </button>
  );
}

/** OpenStreetMap under the grid around a place: all of its tiles or none, so a half-drawn map never shows. Asked once per place and radius. */
function useTiles(lat: number, lon: number, radius: RainRadius): (MapTile & { src: string })[] | null {
  const key = `${lat},${lon},${radius}`;
  const [got, setGot] = useState<{ key: string; tiles: (MapTile & { src: string })[] } | null>(null);
  useEffect(() => {
    let alive = true;
    const id = window.setTimeout(() => {
      const { z, tiles } = mapTiles(lat, lon, stepKm(radius));
      void Promise.all(tiles.map((t) => mapTile(z, t.x, t.y))).then((srcs) => {
        if (alive && srcs.every((src) => src !== null)) setGot({ key, tiles: tiles.map((t, i) => ({ ...t, src: srcs[i]! })) });
      });
    }, mapWait(key));
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [key]);
  return got?.key === key ? got.tiles : null;
}
