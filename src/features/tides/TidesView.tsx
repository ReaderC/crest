import { useEffect, useId, useMemo, useState } from "react";
import { motion } from "motion/react";
import { ArrowDown, ArrowUp, CaretLeft, CaretRight, Drop, MagnifyingGlass, MapPin, Plus, X } from "../../ui/iconset";
import { content, fade } from "../../design/motion";
import { design } from "../../design/design";
import { settings, updateSettings } from "../../settings/store";
import { Button, Empty, Skeleton } from "../../ui/controls";
import { formatTime } from "../../lib/format";
import { locale, t } from "../../i18n";
import { useTides, type TideData } from "./store";
import { addTidePlace, mainTidePlace, placeKey, removeTidePlace, MAX_TIDE_PLACES, type TidePlace } from "./places";
import { searchPlaces, type Place } from "../weather/store";
import { openMeetingLink } from "../../platform/services";
import { availableDays, dayPoints, extremes, heightAt, nextExtreme, scaleTicks, tideState, turnsInWindow, untilParts, type TideExtreme, type TidePoint } from "./tide";

/*
 * The tide at a tracked place (places.ts; none tracked, the weather's place): the day's curve with its high and low waters, the height now and the next turn.
 *
 *   Qingdao · Flut        ‹ Heute ›
 *   1,24 m · Hochwasser 14:32 (in 2 h 14 min)
 *   ╭─╮    ╭─╮   ← the day, now marked
 *   Hochwasser 02:10 · 1,31 m   Niedrigwasser 08:24 · −0,42 m …
 *
 * Crest draws it as a card with a list under the curve; Material as a pill and tiles, like its weather. The curve itself is
 * drawn the way the Depot's chart is (trading/Chart.tsx): a line over a soft area, in the theme's blue either way.
 */
export function TidesView() {
  const s = settings.use();
  const material = design.use() === "material";
  const [day, setDay] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const now = useNow();
  const places = s.tides.places;
  const place = places.find((p) => placeKey(p) === picked) ?? mainTidePlace(s);
  const data = useTides(place);

  const chips = (
    <PlaceChips
      places={places}
      weather={s.weather}
      current={place ? placeKey(place) : null}
      onPick={setPicked}
      onRemove={(key) => updateSettings((cur) => ({ tides: { places: removeTidePlace(cur.tides.places, key) } }))}
      onAdd={() => setSearching(true)}
    />
  );
  if (searching)
    return (
      <div className="flex h-full flex-col px-4 pt-1 pb-3">
        <TidePlaceSearch
          onPick={(p) => {
            updateSettings((cur) => ({ tides: { places: addTidePlace(cur.tides.places, p) } }));
            setPicked(placeKey(p));
            setSearching(false);
          }}
          onDone={() => setSearching(false)}
        />
      </div>
    );
  if (!place)
    return (
      <div className="flex h-full flex-col px-4 pt-1 pb-3">
        {chips}
        <Empty icon={MapPin} title={t("Für welchen Ort sollen die Gezeiten angezeigt werden?")} action={<Button onClick={() => setSearching(true)}>{t("Ort hinzufügen")}</Button>} />
      </div>
    );
  if (data === "error" || data === "none" || !data)
    return (
      <div className="flex h-full flex-col px-4 pt-1 pb-3">
        {chips}
        {data === "error" ? (
          <div className="flex flex-1 items-center justify-center text-body text-label-3">{t("Gezeiten gerade nicht erreichbar")}</div>
        ) : data === "none" ? (
          <Empty icon={Drop} title={t("Kein Meer an diesem Ort")} text={t("Für {name} gibt das Modell keine Gezeiten her.", { name: place.name })} />
        ) : (
          <div className="flex flex-col gap-3 pt-2">
            <Skeleton className="h-10 w-48" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-8 w-2/3" />
          </div>
        )}
      </div>
    );
  // Open-Meteo's data is CC BY 4.0: credited where it shows, top-right of the panel where it costs no height.
  const credit = (
    <button onClick={() => void openMeetingLink("https://open-meteo.com/")} className="shrink-0 text-caption text-label-3 hover:text-label-2">
      {t("Daten von Open-Meteo.com")}
    </button>
  );
  const days = availableDays(data.points, data.offset, now);
  const shown = days.includes(day) ? day : (days[0] ?? 0);
  return (
    <motion.div className="relative flex h-full flex-col px-4 pt-1 pb-3" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: content.enter }}>
      <div className="flex min-h-0 flex-1 flex-col">
        {material ? (
          <MaterialTides data={data} name={place.name} day={shown} days={days} onDay={setDay} now={now} chips={chips} credit={credit} />
        ) : (
          <CrestTides data={data} name={place.name} day={shown} days={days} onDay={setDay} now={now} chips={chips} credit={credit} />
        )}
      </div>
    </motion.div>
  );
}

/**
 * The tracked places as chips, the weather's place standing in while none are tracked; the first tracked is the closed
 * row's (places.ts). A chip's × untracks it; + searches for another (the weather's geocoding, weather/store.ts).
 */
function PlaceChips(props: {
  places: TidePlace[];
  weather: TidePlace | null;
  current: string | null;
  onPick: (key: string) => void;
  onRemove: (key: string) => void;
  onAdd: () => void;
}) {
  const chip = (active: boolean) =>
    `pressable flex h-6 shrink-0 items-center gap-1 rounded-full ps-2.5 pe-1.5 text-caption font-medium ${
      active ? "bg-secondary-container text-on-secondary-container" : "bg-fill-1 text-label-2 hover:text-label"
    }`;
  return (
    <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto pb-1.5">
      {props.places.length === 0 && props.weather && (
        <span className={chip(true)}>
          <MapPin size={11} weight="fill" />
          {props.weather.name}
        </span>
      )}
      {props.places.map((p) => (
        <span key={placeKey(p)} className={chip(placeKey(p) === props.current)}>
          <button onClick={() => props.onPick(placeKey(p))} className="max-w-28 truncate">
            {p.name}
          </button>
          <button aria-label={t("Entfernen")} title={t("Entfernen")} onClick={() => props.onRemove(placeKey(p))} className="flex size-4 items-center justify-center rounded-full opacity-60 hover:opacity-100">
            <X size={10} weight="bold" />
          </button>
        </span>
      ))}
      {props.places.length < MAX_TIDE_PLACES && (
        <button onClick={props.onAdd} className={chip(false)}>
          <Plus size={11} weight="bold" />
          {t("Ort hinzufügen")}
        </button>
      )}
    </div>
  );
}

/** Searching for a place to track: the weather's geocoding search, the pick added to the list instead of replacing the weather's. */
function TidePlaceSearch({ onPick, onDone }: { onPick: (p: TidePlace) => void; onDone: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[]>([]);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const q = query.trim();
    setNote(null);
    if (q.length < 2) {
      setResults([]);
      return;
    }
    let alive = true;
    const id = setTimeout(() => {
      searchPlaces(q)
        .then((r) => alive && (setResults(r), setNote(r.length ? null : t("Nichts gefunden"))))
        .catch(() => alive && (setResults([]), setNote(t("Keine Verbindung"))));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [query]);
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex h-9 shrink-0 items-center gap-2 rounded-[12px] bg-fill-1 px-3">
        <MagnifyingGlass size={14} weight="bold" className="text-label-3" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results[0] && !e.nativeEvent.isComposing) onPick(results[0]);
            else if (e.key === "Escape") onDone();
            else return;
            e.preventDefault();
          }}
          placeholder={t("Ort suchen, z. B. Berlin")}
          className="min-w-0 flex-1 bg-transparent text-body text-label outline-none placeholder:text-label-4"
        />
        <button onClick={onDone} className="text-caption text-label-3 hover:text-label-2">
          {t("Abbrechen")}
        </button>
      </div>
      <div className="flex min-h-0 flex-col overflow-y-auto">
        {results.map((p) => (
          <button
            key={`${p.lat},${p.lon}`}
            onClick={() => onPick(p)}
            className="flex items-baseline gap-2 rounded-[10px] px-3 py-2 text-start hover:bg-fill-1"
          >
            <span className="text-body font-medium text-label">{p.name}</span>
            <span className="truncate text-caption text-label-3">{p.detail}</span>
          </button>
        ))}
        {note && <div className="px-3 py-2 text-body text-label-3">{note}</div>}
      </div>
    </div>
  );
}

interface Shown {
  chips: React.ReactNode;
  credit: React.ReactNode;
  data: TideData;
  name: string;
  day: number;
  days: number[];
  onDay: (d: number) => void;
  now: number;
}

/** What both layouts read: the chosen day's points and turns, and the state now (today only). */
function read({ data, day, now }: Shown) {
  const points = dayPoints(data.points, data.offset, now, day);
  const turns = extremes(data.points).filter((e) => points.length > 0 && e.at >= points[0].at - 3_600_000 && e.at <= points[points.length - 1].at + 3_600_000);
  return {
    points,
    turns,
    height: heightAt(data.points, now),
    state: tideState(data.points, now),
    next: nextExtreme(data.points, now),
  };
}

const metres = (v: number) =>
  `${new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)} m`;

const stateWord = (state: ReturnType<typeof tideState>) =>
  state === "rising" ? t("Flut") : state === "falling" ? t("Ebbe") : state === "still" ? t("Stillwasser") : "";

const turnWord = (kind: TideExtreme["kind"]) => (kind === "high" ? t("Hochwasser") : t("Niedrigwasser"));

/** "Hochwasser 14:32 · in 2 h 14 min", the next turn and the wait for it. */
function nextLine(next: TideExtreme | null, now: number): string {
  if (!next) return "";
  const { hours, minutes } = untilParts(now, next.at);
  const wait = hours > 0 ? t("in {h} Std. {m} Min.", { h: hours, m: minutes }) : t("in {m} Min.", { m: minutes });
  return `${turnWord(next.kind)} ${formatTime(next.at)} · ${wait}`;
}

/** ‹ Heute › through the days the model has heights for (about nine or ten, tide.ts availableDays): arrows, as Screen Time steps. */
function DaySwitch({ day, days, onDay, now, offset }: { day: number; days: number[]; onDay: (d: number) => void; now: number; offset: number }) {
  const arrow = "pressable flex size-6 items-center justify-center rounded-full text-label-2 hover:bg-fill-2 disabled:opacity-30";
  const at = new Date(now + offset * 1000 + day * 86_400_000);
  const label =
    day === 0
      ? t("Heute")
      : day === 1
        ? t("Morgen")
        : new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(at);
  const i = days.indexOf(day);
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <button className={arrow} aria-label={t("Vorheriger Tag")} disabled={i <= 0} onClick={() => onDay(days[i - 1])}>
        <CaretLeft size={13} weight="bold" className="rtl:-scale-x-100" />
      </button>
      <span className="min-w-14 text-center text-caption font-medium text-label-2">{label}</span>
      <button className={arrow} aria-label={t("Nächster Tag")} disabled={i < 0 || i >= days.length - 1} onClick={() => onDay(days[i + 1])}>
        <CaretRight size={13} weight="bold" className="rtl:-scale-x-100" />
      </button>
    </span>
  );
}

function CrestTides(props: Shown) {
  const { points, turns, height, state, next } = read(props);
  const StateIcon = state === "falling" ? ArrowDown : ArrowUp;
  return (
    <>
      {/* One header row: the place chips, then the state now; the height line under it, so the curve gets the room. */}
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">{props.chips}</div>
        {state && (
          <span className="flex shrink-0 items-center gap-1 text-footnote font-semibold text-label-2">
            <MapPin size={11} weight="fill" />
            {props.name} · {stateWord(state)}
          </span>
        )}
        {props.credit}
      </div>
      <div className="flex items-center justify-between gap-3">
        <div className="tabular flex min-w-0 items-baseline gap-2">
          <span className="text-display font-semibold text-label">{height !== null ? metres(height) : "–"}</span>
          {state && state !== "still" && <StateIcon size={16} weight="bold" className="shrink-0 text-link" />}
          <span className="truncate text-footnote text-label-3">{nextLine(next, props.now)}</span>
        </div>
        <DaySwitch day={props.day} days={props.days} onDay={props.onDay} now={props.now} offset={props.data.offset} />
      </div>
      <div className="mt-2 rounded-[14px] bg-fill-1 px-3 pt-2 pb-1">
        <TideCurve points={points} turns={turns} now={props.day === 0 ? props.now : null} h={108} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {turns.map((e) => (
          <span key={e.at} className="tabular text-footnote whitespace-nowrap text-label-2">
            <span className={e.kind === "high" ? "font-semibold text-label" : ""}>{turnWord(e.kind)}</span> {formatTime(e.at)} · {metres(e.height)}
          </span>
        ))}
      </div>
    </>
  );
}

function MaterialTides(props: Shown) {
  const { points, turns, height, state, next } = read(props);
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">{props.chips}</div>
        {props.credit}
      </div>
      <div className="flex items-center gap-3 rounded-[48px] bg-fill-1 ps-5 pe-2 py-1.5">
        <Drop size={28} weight="regular" className="shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="tabular text-[24px] leading-none font-medium text-primary">{height !== null ? metres(height) : "–"}</div>
          <div className="truncate text-body text-label-2">
            {props.name}
            {state && ` · ${stateWord(state)}`}
            {next && ` · ${nextLine(next, props.now)}`}
          </div>
        </div>
        <DaySwitch day={props.day} days={props.days} onDay={props.onDay} now={props.now} offset={props.data.offset} />
      </div>
      <div className="rounded-[24px] bg-fill-1 px-4 pt-2 pb-1">
        <TideCurve points={points} turns={turns} now={props.day === 0 ? props.now : null} h={80} />
      </div>
      <div className="grid grid-cols-4 gap-2">
        {turns.slice(0, 4).map((e) => (
          <div key={e.at} className="min-w-0 rounded-[16px] bg-fill-1 px-2 py-1.5 text-center">
            <div className="tabular truncate text-footnote text-label-2">
              <span className={e.kind === "high" ? "font-semibold text-label" : ""}>{turnWord(e.kind)}</span>{" "}
              <span className="font-semibold text-label">{formatTime(e.at)}</span>
            </div>
            <div className="tabular text-caption text-label-3">{metres(e.height)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The day's curve, drawn as the Depot's chart draws (a line over a soft area), smoothed between the hours the way the water
 * moves, with the turning points dotted, the present ruled, round heights ruled across with their labels in a gutter, and
 * under the pointer a rule with the time and height there (the Depot chart's readout). Colour is the theme's blue in both styles.
 */
function TideCurve({ points, turns, now, h }: { points: TidePoint[]; turns: TideExtreme[]; now: number | null; h: number }) {
  const fill = useId();
  const [hover, setHover] = useState<number | null>(null);
  const w = 560;
  const shape = useMemo(() => {
    if (points.length < 2) return null;
    const lo = Math.min(...points.map((p) => p.height), ...turns.map((e) => e.height));
    const hi = Math.max(...points.map((p) => p.height), ...turns.map((e) => e.height));
    const span = hi - lo || 1;
    const t0 = points[0].at, t1 = points[points.length - 1].at;
    const x = (at: number) => ((at - t0) / (t1 - t0)) * w;
    const y = (v: number) => 10 + (1 - (v - lo) / span) * (h - 24);
    const pts = points.map((p) => [x(p.at), y(p.height)] as const);
    // Catmull-Rom through the hours, as cubic segments: the tide has no corners.
    let line = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      line += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    return { line, area: `${line} L${w},${h} L0,${h} Z`, x, y, t0, t1, ticks: scaleTicks(lo, hi) };
  }, [points, turns, h]);
  if (!shape) return <div style={{ height: h }} />;
  const color = "var(--hue-blue)";
  const nowH = now !== null ? heightAt(points, now) : null;
  const hoverH = hover !== null ? heightAt(points, hover) : null;
  const tickLabel = (v: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(v);
  return (
    <div dir="ltr" className="relative ps-8">
      {/* The scale: round heights in the gutter, ruled across under the curve. */}
      {shape.ticks.map((v) => (
        <span key={v} className="tabular absolute start-0 w-7 -translate-y-1/2 pe-1.5 text-end text-caption text-label-3" style={{ top: shape.y(v) }}>
          {tickLabel(v)}
        </span>
      ))}
      <div
        className="relative"
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const share = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          setHover(shape.t0 + share * (shape.t1 - shape.t0));
        }}
      >
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full overflow-visible" style={{ height: h }} aria-hidden>
          <defs>
            <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity="0.3" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          {shape.ticks.map((v) => (
            <line key={v} x1={0} x2={w} y1={shape.y(v)} y2={shape.y(v)} stroke="var(--color-label-3)" strokeOpacity={0.25} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          <motion.path d={shape.area} fill={`url(#${fill})`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={fade} />
          <motion.path d={shape.line} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={content.enter} />
          {/* Dots for every listed turn; one just outside the drawn hours clamps to the edge (tide.ts). */}
          {turnsInWindow(turns, shape.t0, shape.t1).map((e) => (
            <circle key={e.at} cx={shape.x(e.at)} cy={shape.y(e.height)} r={3.5} fill={color} stroke="var(--color-label)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          ))}
          {now !== null && nowH !== null && now >= shape.t0 && now <= shape.t1 && (
            <>
              <line x1={shape.x(now)} x2={shape.x(now)} y1={0} y2={h} stroke="var(--color-label-3)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <circle cx={shape.x(now)} cy={shape.y(nowH)} r={4} fill="var(--color-label)" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
            </>
          )}
          {hover !== null && hoverH !== null && (
            <>
              <line x1={shape.x(hover)} x2={shape.x(hover)} y1={0} y2={h} stroke={color} strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <circle cx={shape.x(hover)} cy={shape.y(hoverH)} r={4} fill={color} stroke="var(--color-label)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            </>
          )}
        </svg>
        {hover !== null && hoverH !== null && (
          <span
            className="tabular pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-[7px] border border-label-4/40 bg-elevated px-2 py-0.5 text-footnote font-semibold whitespace-nowrap text-label shadow-lg"
            style={{ left: `${Math.min(92, Math.max(8, (shape.x(hover) / w) * 100))}%` }}
          >
            {formatTime(hover)} <span className="font-medium text-label-2">{metres(hoverH)}</span>
          </span>
        )}
      </div>
      <div className="tabular flex justify-between text-caption text-label-3">
        {[0, 6, 12, 18, 24].map((hour) => (
          <span key={hour}>{String(hour % 24).padStart(2, "0")}</span>
        ))}
      </div>
    </div>
  );
}

function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
