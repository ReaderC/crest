import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { ArrowDown, ArrowUp, CaretLeft, CaretRight, MagnifyingGlass, MapPin, Plus, Waves, X } from "../../ui/iconset";
import { content, fade } from "../../design/motion";
import { design } from "../../design/design";
import { settings, updateSettings } from "../../settings/store";
import { Button, Empty, Meter, Segmented, Skeleton } from "../../ui/controls";
import { formatTimeAt } from "../../lib/format";
import { locale, t } from "../../i18n";
import { useTides, type TideData } from "./store";
import { addTidePlace, clockOffsetSec, mainTidePlace, placeKey, removeTidePlace, MAX_TIDE_PLACES, type TideClock, type TidePlace } from "./places";
import { searchPlaces, type Place } from "../weather/store";
import { openMeetingLink } from "../../platform/services";
import { Marquee } from "../../notch/row/Marquee";
import { requestSize, sizeOverride } from "../../notch/size";
import { useToolSize, wheelSideways } from "../window/panel";
import { findTab } from "../../notch/tabs";
import { CAPTION_FONT, fontEpoch, measureTabularInPage } from "../../notch/row/measure";
import { useStill } from "../../design/still";
import { availableDays, dayPoints, dayRange, extremes, heightAt, nextExtreme, rateAt, readoutTop, scaleTicks, tideState, turnProgress, turnStanding, turnsInWindow, untilParts, type TideExtreme, type TidePoint } from "./tide";

/*
 * The tide at a tracked place (places.ts; none tracked, the weather's place): place chips and the day switch on top,
 * three stat cards (the height now with its rate, the wait for the next turn, the day's range), the day's curve with
 * its high and low waters, and a card per turn. Both designs draw the same pieces; Material rounder, like its weather.
 * The curve itself is drawn the way the Depot's chart is (trading/Chart.tsx): a line over a soft area, in the theme's
 * blue either way.
 */
export function TidesView() {
  const s = settings.use();
  const material = design.use() === "material";
  const [day, setDay] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const now = useNow();
  const places = s.tides.places;
  // The panel fits the stack instead of a fixed height: measure where the content ends and ask for that
  // (requestSize, as the clipboard preview does), the chrome being whatever the panel has around this view.
  const rootRef = useRef<HTMLDivElement>(null);
  const override = sizeOverride.use();
  const toolSize = useToolSize("tides", findTab("tides")!.size);
  const panelH = override?.tabId === "tides" ? override.h : toolSize.h;
  useLayoutEffect(() => {
    const root = rootRef.current, stack = root?.firstElementChild;
    if (!root || !stack?.lastElementChild) return;
    const content = stack.lastElementChild.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 12;
    const want = Math.min(540, Math.max(440, Math.round(content + (panelH - root.clientHeight))));
    if (Math.abs(want - panelH) > 6) requestSize("tides", { w: 740, h: want });
  });
  useEffect(() => () => requestSize("tides", null), []);
  const place = places.find((p) => placeKey(p) === picked) ?? mainTidePlace(s);
  const data = useTides(place);

  const chips = (
    <PlaceChips
      places={places}
      weather={s.weather}
      current={place ? placeKey(place) : null}
      onPick={(key) => { setPicked(key); setDay(0); }}
      onRemove={(key) => updateSettings((cur) => ({ tides: { ...cur.tides, places: removeTidePlace(cur.tides.places, key) } }))}
      onAdd={() => setSearching(true)}
    />
  );
  if (searching)
    return (
      <div className="flex h-full flex-col px-4 pt-1 pb-3">
        <TidePlaceSearch
          onPick={(p) => {
            updateSettings((cur) => ({ tides: { ...cur.tides, places: addTidePlace(cur.tides.places, p) } }));
            setPicked(placeKey(p));
            setDay(0);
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
          <Empty icon={Waves} title={t("Kein Meer an diesem Ort")} text={t("Für {name} gibt das Modell keine Gezeiten her.", { name: place.name })} />
        ) : (
          <div className="flex flex-col gap-3 pt-2">
            <Skeleton className="h-10 w-48" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-8 w-2/3" />
          </div>
        )}
      </div>
    );
  // Open-Meteo's data is CC BY 4.0: credited where it shows, as the rain map credits OpenStreetMap — a small
  // linked line over the curve's corner, so the top row stays the places', the clock's and the day's. The full
  // wording rides the tooltip.
  const credit = (
    <button
      onClick={() => void openMeetingLink("https://open-meteo.com/")}
      title={t("Daten von Open-Meteo.com")}
      className="absolute end-2 bottom-6 rounded-[4px] bg-elevated/80 px-1 text-[9px] leading-[13px] text-label-2 hover:text-label"
    >
      © Open-Meteo.com
    </button>
  );
  const days = availableDays(data.points, data.offset, now);
  const shown = days.includes(day) ? day : (days[0] ?? 0);
  return (
    <motion.div ref={rootRef} className="relative flex h-full flex-col px-4 pt-1 pb-3" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: content.enter }}>
      <div className="flex min-h-0 flex-1 flex-col">
        {material ? (
          <MaterialTides data={data} day={shown} days={days} onDay={setDay} now={now} chips={chips} credit={credit} clock={s.tides.clock} />
        ) : (
          <CrestTides data={data} day={shown} days={days} onDay={setDay} now={now} chips={chips} credit={credit} clock={s.tides.clock} />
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
    // wheelSideways: the vertical wheel scrolls the chips sideways instead of switching tools in the notch,
    // as the clipboard's and shelf's strips do; with nothing to scroll it lets the wheel through.
    <div ref={wheelSideways} className="flex shrink-0 items-center gap-1.5 overflow-x-auto pb-1.5 [scrollbar-width:none]">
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
    setResults([]);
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
  /** The clock every time on the panel reads on (places.ts TideClock). */
  clock: TideClock;
  data: TideData;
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

let metresFmt: { locale: string; fmt: Intl.NumberFormat } | null = null;
const metres = (v: number) => {
  const loc = locale();
  if (metresFmt?.locale !== loc)
    metresFmt = { locale: loc, fmt: new Intl.NumberFormat(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) };
  return `${metresFmt.fmt.format(v)} m`;
};

const stateWord = (state: ReturnType<typeof tideState>) =>
  state === "rising" ? t("Flut") : state === "falling" ? t("Ebbe") : state === "still" ? t("Stillwasser") : "";

/** The one-word turn, where the long word would squeeze its neighbour (range halves, turn cards, the wait label). */
const turnShort = (kind: TideExtreme["kind"]) => (kind === "high" ? t("Hoch") : t("Tief"));

/**
 * The place's clock or the system's: tide tables read on the place's (the default), but several tracked places each
 * on its own clock compare badly, so the system's is one tap away. The choice is kept (settings.tides.clock) and
 * the closed row and bar widget follow it (TidesPart.tsx).
 */
function ClockSwitch({ clock }: { clock: TideClock }) {
  return (
    <Segmented
      id="tides-clock"
      size="sm"
      label={t("Zeitangabe")}
      value={clock}
      options={[
        { value: "place", label: t("Ortszeit") },
        { value: "system", label: t("Systemzeit") },
      ]}
      onChange={(v) => updateSettings((cur) => ({ tides: { ...cur.tides, clock: v } }))}
    />
  );
}

/** ‹ Heute › through the days the model has heights for (about nine or ten, tide.ts availableDays): arrows, as Screen Time steps. */
function DaySwitch({ day, days, onDay, now, offset, clock }: { day: number; days: number[]; onDay: (d: number) => void; now: number; offset: number; clock: TideClock }) {
  const arrow = "pressable flex size-6 items-center justify-center rounded-full text-label-2 hover:bg-fill-2 disabled:opacity-30";
  // Stepping stays on the place's days either way (the curve is a place's day, tide.ts dayPoints); only the label's
  // clock follows the switch. On the system clock "today" would lie for a place a day behind, so the weekday and
  // date the window starts on here stand instead.
  const start = (() => {
    const local = new Date(now + offset * 1000);
    return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + day) - offset * 1000;
  })();
  const at = new Date(start + clockOffsetSec(clock, offset, start) * 1000);
  const date = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "numeric", timeZone: "UTC" }).format(at);
  const label =
    clock === "system"
      ? new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(at)
      : day === 0
        ? `${t("Heute")} ${date}`
        : day === 1
          ? `${t("Morgen")} ${date}`
          : new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(at);
  const i = days.indexOf(day);
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <button className={arrow} aria-label={t("Vorheriger Tag")} disabled={i <= 0} onClick={() => onDay(days[i - 1])}>
        <CaretLeft size={13} weight="bold" className="rtl:-scale-x-100" />
      </button>
      <span className="tabular min-w-16 text-center text-caption font-medium whitespace-nowrap text-label-2">{label}</span>
      <button className={arrow} aria-label={t("Nächster Tag")} disabled={i < 0 || i >= days.length - 1} onClick={() => onDay(days[i + 1])}>
        <CaretRight size={13} weight="bold" className="rtl:-scale-x-100" />
      </button>
    </span>
  );
}


/**
 * One line of card text that never wraps or truncates: wider than its room it scrolls (the row's Marquee, endless,
 * pausing under the pointer and when motion stands still), so a long language's label stays whole at any panel width.
 * In a badge the parent is sized by its content, so measuring the room first would collapse it to nothing: there the
 * line carries its own width instead (the measured text, capped), still shrinking and scrolling if the badge's
 * max-width squeezes it.
 */
function ScrollLine({ text, className, color, cap }: { text: string; className?: string; color?: string; cap?: number }) {
  fontEpoch.use();
  const still = useStill();
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth));
    ro.observe(el);
    setRoom(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // Measured in the page with tabular figures, as the cards draw them: the canvas knows no tnum and came a few px
  // short, clipping the range line's last letter. A touch wide on top: the measured weight is medium, semibold
  // badges draw a little broader.
  const textWidth = measureTabularInPage(text, CAPTION_FONT) * 1.05;
  const own = cap !== undefined ? Math.min(Math.ceil(textWidth) + 2, cap) : null;
  return (
    <div
      ref={ref}
      className={own !== null ? "min-w-0 shrink overflow-clip" : "min-w-0 flex-1 overflow-clip"}
      style={{ height: 14, color, width: own ?? undefined }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      {(own !== null || room > 0) && (
        // A flex line's marquee takes the whole room, never the measured width: a measurement a hair short would
        // otherwise clip the last letter instead of scrolling. A badge keeps its own capped width.
        <Marquee key={text} text={text} textWidth={textWidth} width={own !== null ? Math.min(room > 0 ? room : own, own) : room} paused={hovered || still} endless className={className} />
      )}
    </div>
  );
}

/**
 * The Crest layout: place chips and the day switch on top, three stat cards (the height
 * now with its rate, the wait for the next turn as a progress bar, the day's range), the curve (solid to now, dashed
 * after), and a card per turn with its standing. The panel shell already titles it, so no title repeats here.
 */
function CrestTides(props: Shown) {
  const { points, turns, height, state, next } = read(props);
  const rate = rateAt(props.data.points, props.now);
  const prog = turnProgress(props.data.points, props.now);
  const range = dayRange(turns);
  const signed = (v: number) => `${v >= 0 ? "+" : "−"}${metres(Math.abs(v))}`;
  const badge = "flex min-w-0 items-center gap-0.5 rounded-full bg-fill-2 px-1.5 py-0.5 text-caption whitespace-nowrap font-semibold";
  const card = "min-w-0 rounded-[14px] bg-fill-1 px-3 py-2.5";
  const label = "text-caption font-medium whitespace-nowrap text-label-3";
  return (
    <>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">{props.chips}</div>
        <ClockSwitch clock={props.clock} />
        <DaySwitch day={props.day} days={props.days} onDay={props.onDay} now={props.now} offset={props.data.offset} clock={props.clock} />
      </div>
      <div className="mt-1 grid grid-cols-[1.1fr_1.4fr_1.05fr] gap-1.5">
        <div className={card}>
          <ScrollLine text={t("Aktueller Wasserstand")} className={label} />
          <div className="mt-0.5 flex items-center gap-2">
            <span className="tabular text-[19px] leading-6 font-semibold whitespace-nowrap text-label">{height !== null ? metres(height) : "–"}</span>
            {state && (
              <span className={`${badge} max-w-[65%] text-link`}>
                {state === "rising" ? <ArrowUp size={10} weight="bold" /> : state === "falling" ? <ArrowDown size={10} weight="bold" /> : null}
                <ScrollLine text={stateWord(state)} className="text-caption font-semibold" cap={96} />
              </span>
            )}
          </div>
          <div className="tabular mt-1 flex items-baseline justify-between text-caption text-label-3">
            <span>{formatTimeAt(props.now, clockOffsetSec(props.clock, props.data.offset, props.now))}</span>
            {rate !== null && (
              <span className="font-semibold" style={{ color: rate >= 0 ? "var(--color-green)" : "var(--color-orange)" }}>
                {rate >= 0 ? "+" : "−"}
                {metres(Math.abs(rate))}/h
              </span>
            )}
          </div>
        </div>
        <div className={card}>
          <div className="flex items-baseline justify-between gap-2">
            <ScrollLine text={next ? t("Bis {kind} {time}", { kind: turnShort(next.kind), time: formatTimeAt(next.at, clockOffsetSec(props.clock, props.data.offset, next.at)) }) : "–"} className={label} />
            {next && <span className="tabular shrink-0 text-caption font-semibold text-link">{waitWord(next, props.now)}</span>}
          </div>
          <div className="mt-2.5">
            <Meter percent={prog.percent} height={6} color="var(--hue-blue)" />
          </div>
          <div className="tabular mt-2 flex items-baseline justify-between gap-2 text-caption whitespace-nowrap text-label-3">
            <ScrollLine text={next ? t("Ziel {height}", { height: signed(next.height) }) : ""} className="text-caption text-label-3" />
            <ScrollLine text={t("{percent} % geschafft", { percent: prog.percent })} className="text-caption text-label-3" />
          </div>
        </div>
        <div className={card}>
          <ScrollLine text={t("Tageshub")} className={label} />
          <div className="tabular mt-0.5 text-[19px] leading-6 font-semibold whitespace-nowrap text-label">{range ? metres(range.range) : "–"}</div>
          {range && (
            <div className="tabular mt-0.5 flex items-baseline gap-2 text-caption whitespace-nowrap">
              <ScrollLine text={`${t("Hoch")} ${signed(range.high.height)}`} className="text-caption" color="var(--color-green)" />
              <ScrollLine text={`${t("Tief")} ${signed(range.low.height)}`} className="text-caption" color="var(--color-orange)" />
            </div>
          )}
        </div>
      </div>
      <div className="relative mt-1.5 rounded-[14px] bg-fill-1 px-3 pt-1.5 pb-1">
        <TideCurve points={points} turns={turns} now={props.day === 0 ? props.now : null} offset={props.data.offset} clock={props.clock} h={148} />
        {props.credit}
      </div>
      <div className="mt-1.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.max(1, turns.length)}, minmax(0, 1fr))` }}>
        {turns.map((e) => {
          const standing = turnStanding(e, props.now, next?.at ?? null);
          const high = e.kind === "high";
          return (
            <div
              key={e.at}
              className="min-w-0 rounded-[14px] border bg-fill-1 px-2.5 py-1.5"
              style={{ borderColor: standing === "next" ? "var(--hue-blue)" : "transparent" }}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="flex items-center gap-1 text-footnote font-semibold whitespace-nowrap" style={{ color: high ? "var(--color-green)" : "var(--color-orange)" }}>
                  {high ? <ArrowUp size={10} weight="bold" /> : <ArrowDown size={10} weight="bold" />}
                  {turnShort(e.kind)}
                </span>
                <span className={`${badge} max-w-[65%] ${standing === "next" ? "text-link" : "text-label-3"}`}>
                  <ScrollLine text={standing === "past" ? t("Vorbei") : standing === "next" ? t("Nächste Gezeit") : waitWord(e, props.now)} className="text-caption font-semibold" cap={96} />
                </span>
              </div>
              <div className="tabular mt-0.5 flex items-baseline justify-between gap-1">
                <span className="text-[15px] leading-5 font-semibold whitespace-nowrap text-label">{formatTimeAt(e.at, clockOffsetSec(props.clock, props.data.offset, e.at))}</span>
                <span className="text-footnote font-medium whitespace-nowrap text-label-2">{signed(e.height)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** "in 1 h 13 min" for a card badge. */
function waitWord(e: TideExtreme, now: number): string {
  const { hours, minutes } = untilParts(now, e.at);
  return hours > 0 ? t("in {h}h{m}m", { h: hours, m: String(minutes).padStart(2, "0") }) : t("in {m} Min.", { m: minutes });
}

/**
 * The Material layout: the same three stat cards, curve and turn cards as Crest, rounder —
 * big-radius cards on fill, the drop in a secondary-container disc, the next turn's card filled secondary-container
 * (MaterialWeather's pill and tiles, at the Crest panel's size so nothing truncates).
 */
function MaterialTides(props: Shown) {
  const { points, turns, height, state, next } = read(props);
  const rate = rateAt(props.data.points, props.now);
  const prog = turnProgress(props.data.points, props.now);
  const range = dayRange(turns);
  const signed = (v: number) => `${v >= 0 ? "+" : "−"}${metres(Math.abs(v))}`;
  const badge = "flex min-w-0 items-center gap-0.5 rounded-full bg-secondary-container px-1.5 py-0.5 text-caption whitespace-nowrap font-semibold text-on-secondary-container";
  const card = "min-w-0 rounded-[24px] bg-fill-1 px-3.5 py-3";
  const label = "text-caption font-medium whitespace-nowrap text-label-3";
  return (
    <>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">{props.chips}</div>
        <ClockSwitch clock={props.clock} />
        <DaySwitch day={props.day} days={props.days} onDay={props.onDay} now={props.now} offset={props.data.offset} clock={props.clock} />
      </div>
      <div className="mt-1 grid grid-cols-[1.1fr_1.4fr_1.05fr] gap-1.5">
        <div className={card}>
          <div className="flex items-start gap-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary-container">
              <Waves size={18} weight="bold" className="text-on-secondary-container" />
            </span>
            <div className="min-w-0 flex-1">
              <ScrollLine text={t("Aktueller Wasserstand")} className={label} />
              <div className="tabular mt-0.5 text-[23px] leading-7 font-medium whitespace-nowrap text-primary">{height !== null ? metres(height) : "–"}</div>
            </div>
          </div>
          <div className="tabular mt-1.5 flex items-center justify-between gap-2 text-caption text-label-3">
            <span className="shrink-0">{formatTimeAt(props.now, clockOffsetSec(props.clock, props.data.offset, props.now))}</span>
            {state && (
              <span className={`${badge} w-max max-w-full`}>
                {state === "rising" ? <ArrowUp size={10} weight="bold" /> : state === "falling" ? <ArrowDown size={10} weight="bold" /> : null}
                <ScrollLine text={stateWord(state)} className="text-caption font-semibold" cap={96} />
              </span>
            )}
            {rate !== null && (
              <span className="shrink-0 font-semibold" style={{ color: rate >= 0 ? "var(--color-primary)" : "var(--color-tertiary)" }}>
                {rate >= 0 ? "+" : "−"}
                {metres(Math.abs(rate))}/h
              </span>
            )}
          </div>
        </div>
        <div className={card}>
          <div className="flex items-baseline justify-between gap-2">
            <ScrollLine text={next ? t("Bis {kind} {time}", { kind: turnShort(next.kind), time: formatTimeAt(next.at, clockOffsetSec(props.clock, props.data.offset, next.at)) }) : "–"} className={label} />
            {next && <span className="tabular shrink-0 text-caption font-semibold text-link">{waitWord(next, props.now)}</span>}
          </div>
          <div className="mt-3">
            <Meter percent={prog.percent} height={7} color="var(--hue-blue)" />
          </div>
          <div className="tabular mt-2 flex items-baseline justify-between gap-2 text-caption whitespace-nowrap text-label-3">
            <ScrollLine text={next ? t("Ziel {height}", { height: signed(next.height) }) : ""} className="text-caption text-label-3" />
            <ScrollLine text={t("{percent} % geschafft", { percent: prog.percent })} className="text-caption text-label-3" />
          </div>
        </div>
        <div className={card}>
          <ScrollLine text={t("Tageshub")} className={label} />
          <div className="tabular mt-0.5 text-[23px] leading-7 font-medium whitespace-nowrap text-primary">{range ? metres(range.range) : "–"}</div>
          {range && (
            <div className="tabular mt-1.5 flex items-baseline gap-3 text-caption">
              <ScrollLine text={`${t("Hoch")} ${signed(range.high.height)}`} className="text-caption" color="var(--color-primary)" />
              <ScrollLine text={`${t("Tief")} ${signed(range.low.height)}`} className="text-caption" color="var(--color-tertiary)" />
            </div>
          )}
        </div>
      </div>
      <div className="relative mt-1.5 rounded-[28px] bg-fill-1 px-3.5 pt-2 pb-1">
        <TideCurve points={points} turns={turns} now={props.day === 0 ? props.now : null} offset={props.data.offset} clock={props.clock} h={148} />
        {props.credit}
      </div>
      <div className="mt-1.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.max(1, turns.length)}, minmax(0, 1fr))` }}>
        {turns.map((e) => {
          const standing = turnStanding(e, props.now, next?.at ?? null);
          const high = e.kind === "high";
          const filled = standing === "next";
          return (
            <div key={e.at} className={`min-w-0 rounded-[20px] px-3 py-2 ${filled ? "bg-secondary-container text-on-secondary-container" : "bg-fill-1"}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="flex items-center gap-1 text-footnote font-semibold whitespace-nowrap" style={{ color: high ? "var(--color-primary)" : "var(--color-tertiary)" }}>
                  {high ? <ArrowUp size={10} weight="bold" /> : <ArrowDown size={10} weight="bold" />}
                  {turnShort(e.kind)}
                </span>
                <span className={`${badge} max-w-[65%] ${filled ? "bg-fill-2" : ""}`}>
                  <ScrollLine text={standing === "past" ? t("Vorbei") : waitWord(e, props.now)} className="text-caption font-semibold" cap={96} />
                </span>
              </div>
              <div className="tabular mt-0.5 flex items-baseline justify-between gap-1">
                <span className="text-[15px] leading-5 font-semibold whitespace-nowrap">{formatTimeAt(e.at, clockOffsetSec(props.clock, props.data.offset, e.at))}</span>
                <span className={`text-footnote font-medium whitespace-nowrap ${filled ? "" : "text-label-2"}`}>{signed(e.height)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * The day's curve, drawn as the Depot's chart draws (a line over a soft area), smoothed between the hours the way the water
 * moves, with the turning points dotted, the present ruled, round heights ruled across with their labels in a gutter, and
 * under the pointer a rule with the time and height there (the Depot chart's readout). Colour is the theme's blue in both styles.
 */
function TideCurve({ points, turns, now, offset, clock, h }: { points: TidePoint[]; turns: TideExtreme[]; now: number | null; offset: number; clock: TideClock; h: number }) {
  const fmt = (at: number) => formatTimeAt(at, clockOffsetSec(clock, offset, at));
  const fill = useId();
  const [hover, setHover] = useState<number | null>(null);
  const readoutBelow = useRef<boolean | null>(null);
  const w = 560;
  const shape = useMemo(() => {
    if (points.length < 2) return null;
    const lo = Math.min(...points.map((p) => p.height), ...turns.map((e) => e.height));
    const hi = Math.max(...points.map((p) => p.height), ...turns.map((e) => e.height));
    const span = hi - lo || 1;
    const t0 = points[0].at, t1 = points[points.length - 1].at;
    const x = (at: number) => ((at - t0) / (t1 - t0)) * w;
    // Room above and below the extremes for their height labels, so they sit clear of the curve.
    const padT = 20, padB = 24;
    const y = (v: number) => padT + (1 - (v - lo) / span) * (h - padT - padB);
    const pts = points.map((p) => [x(p.at), y(p.height)] as const);
    // Catmull-Rom through the hours, as cubic segments: the tide has no corners.
    const path = (list: readonly (readonly [number, number])[]) => {
      if (list.length < 2) return "";
      let d = `M${list[0][0].toFixed(1)},${list[0][1].toFixed(1)}`;
      for (let i = 0; i < list.length - 1; i++) {
        const p0 = list[Math.max(0, i - 1)], p1 = list[i], p2 = list[i + 1], p3 = list[Math.min(list.length - 1, i + 2)];
        const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
        const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
        d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
      }
      return d;
    };
    const line = path(pts);
    // The curve is solid to now and dashed after it, split at the interpolated present point.
    let past = line, future = "";
    if (now !== null && now > t0 && now < t1) {
      const nowH = heightAt(points, now);
      if (nowH !== null) {
        const cut = [x(now), y(nowH)] as const;
        past = path([...pts.filter((_, i) => points[i].at < now), cut]);
        future = path([cut, ...pts.filter((_, i) => points[i].at > now)]);
      }
    }
    return { line, past, future, area: `${line} L${w},${h} L0,${h} Z`, x, y, t0, t1, ticks: scaleTicks(lo, hi, h - padT - padB) };
  }, [points, turns, h, now]);
  if (!shape) return <div style={{ height: h }} />;
  const color = "var(--hue-blue)";
  const nowH = now !== null ? heightAt(points, now) : null;
  const hoverH = hover !== null ? heightAt(points, hover) : null;
  const tickLabel = (v: number) => `${v > 0 ? "+" : ""}${new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(v)}`;
  // The turning points' height labels, where the readout must not land (readoutTop in tide.ts).
  const turnLabelTop = (e: TideExtreme) => (e.kind === "high" ? Math.max(0, shape.y(e.height) - 19) : Math.min(h - 14, shape.y(e.height) + 7));
  // The readout (hover, and now when not hovering) sits on the far side of the curve from the water's half, clear of
  // the curve across its width and of the height labels, instead of pinned to the top over a high tide.
  const dots = turnsInWindow(turns, shape.t0, shape.t1);
  const readout = (at: number, height: number) => {
    const share = shape.x(at) / w;
    const curveYs = [-0.09, -0.045, 0, 0.045, 0.09].map((d) => {
      const t = Math.min(shape.t1, Math.max(shape.t0, at + d * (shape.t1 - shape.t0)));
      const v = heightAt(points, t);
      return v === null ? shape.y(height) : shape.y(v);
    });
    const obstacles = dots.map((e) => ({ x: Math.min(0.96, Math.max(0.04, shape.x(e.at) / w)), top: turnLabelTop(e) }));
    return {
      left: `${Math.min(92, Math.max(8, share * 100))}%`,
      top: (() => {
        const top = readoutTop(Math.min(0.92, Math.max(0.08, share)), shape.y(height), curveYs, h, obstacles, readoutBelow.current);
        readoutBelow.current = top + 11 >= shape.y(height);
        return top;
      })(),
    };
  };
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
          <motion.path d={shape.past} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={content.enter} />
          {shape.future && (
            <path d={shape.future} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
          )}
          {/* Dots for every listed turn; one just outside the drawn hours clamps to the edge (tide.ts). */}
          {dots.map((e) => (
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
        {dots.map((e) => (
          <span
            key={e.at}
            className="tabular pointer-events-none absolute -translate-x-1/2 text-caption font-medium whitespace-nowrap text-label-2"
            style={{
              left: `${Math.min(96, Math.max(4, (shape.x(e.at) / w) * 100))}%`,
              top: turnLabelTop(e),
            }}
          >
            {e.height >= 0 ? "+" : "−"}
            {metres(Math.abs(e.height))}
          </span>
        ))}
      {hover === null && now !== null && nowH !== null && now >= shape.t0 && now <= shape.t1 && (
        <span
          className="tabular pointer-events-none absolute z-10 -translate-x-1/2 rounded-[7px] border border-label-4/40 bg-elevated px-2 py-0.5 text-footnote font-semibold whitespace-nowrap text-label shadow-lg transition-[top] duration-300 ease-out"
          style={readout(now, nowH)}
        >
          {fmt(now)} <span className="font-medium text-label-2">{metres(nowH)}</span>
        </span>
      )}
        {hover !== null && hoverH !== null && (
          <span
            className="tabular pointer-events-none absolute z-10 -translate-x-1/2 rounded-[7px] border border-label-4/40 bg-elevated px-2 py-0.5 text-footnote font-semibold whitespace-nowrap text-label shadow-lg transition-[top] duration-300 ease-out"
            style={readout(hover, hoverH)}
          >
            {fmt(hover)} <span className="font-medium text-label-2">{metres(hoverH)}</span>
          </span>
        )}
      </div>
      <div className="tabular flex justify-between text-caption text-label-3">
        {[0, 6, 12, 18, 24].map((hour) => (
          <span key={hour}>{clock === "system" ? fmt(shape.t0 + hour * 3_600_000) : `${String(hour % 24).padStart(2, "0")}:00`}</span>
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
