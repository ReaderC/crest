import { useEffect, useId, useMemo, useState } from "react";
import { motion } from "motion/react";
import { ArrowDown, ArrowUp, Drop, MapPin } from "../../ui/iconset";
import { content, fade } from "../../design/motion";
import { design } from "../../design/design";
import { settings } from "../../settings/store";
import { isNotchWindow } from "../../lib/windowKind";
import { navigate } from "../../notch/nav";
import { Button, Empty, Segmented, Skeleton } from "../../ui/controls";
import { formatTime } from "../../lib/format";
import { locale, t } from "../../i18n";
import { useTides, type TideData } from "./store";
import { dayPoints, extremes, heightAt, nextExtreme, tideState, untilParts, type TideExtreme, type TidePoint } from "./tide";

/*
 * The tide at the weather's place (store.ts): the day's curve with its high and low waters, the height now and the next turn.
 *
 *   Qingdao · Flut        [Heute|Morgen]
 *   1,24 m · Hochwasser 14:32 (in 2 h 14 min)
 *   ╭─╮    ╭─╮   ← the day, now marked
 *   Hochwasser 02:10 · 1,31 m   Niedrigwasser 08:24 · −0,42 m …
 *
 * Crest draws it as a card with a list under the curve; Material as a pill and tiles, like its weather. The curve itself is
 * drawn the way the Depot's chart is (trading/Chart.tsx): a line over a soft area, in the theme's blue either way.
 */
export function TidesView() {
  const place = settings.use().weather;
  const data = useTides();
  const material = design.use() === "material";
  const [day, setDay] = useState<"today" | "tomorrow">("today");
  const now = useNow();

  if (!place && !isNotchWindow)
    return (
      <div className="flex h-full flex-col px-4 pt-1 pb-3">
        <Empty icon={MapPin} title={t("Für welchen Ort sollen die Gezeiten angezeigt werden?")} action={<Button onClick={() => navigate("settings", "weather")}>{t("Einstellungen")}</Button>} />
      </div>
    );
  if (data === "error")
    return (
      <div className="flex h-full items-center justify-center px-4 text-body text-label-3">
        {t("Gezeiten gerade nicht erreichbar")}
      </div>
    );
  if (data === "none")
    return (
      <div className="flex h-full flex-col px-4 pt-1 pb-3">
        <Empty icon={Drop} title={t("Kein Meer an diesem Ort")} text={t("Für {name} gibt das Modell keine Gezeiten her.", { name: place?.name ?? "" })} />
      </div>
    );
  if (!data || !place)
    return (
      <div className="flex h-full flex-col gap-3 px-4 pt-1 pb-3">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-8 w-2/3" />
      </div>
    );
  return (
    <motion.div className="flex h-full flex-col px-4 pt-1 pb-3" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: content.enter }}>
      {material ? (
        <MaterialTides data={data} name={place.name} day={day} onDay={setDay} now={now} />
      ) : (
        <CrestTides data={data} name={place.name} day={day} onDay={setDay} now={now} />
      )}
    </motion.div>
  );
}

interface Shown {
  data: TideData;
  name: string;
  day: "today" | "tomorrow";
  onDay: (d: "today" | "tomorrow") => void;
  now: number;
}

/** What both layouts read: the chosen day's points and turns, and the state now (today only). */
function read({ data, day, now }: Shown) {
  const points = dayPoints(data.points, data.offset, now, day === "today" ? 0 : 1);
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

function DaySwitch({ day, onDay }: { day: Shown["day"]; onDay: Shown["onDay"] }) {
  return (
    <Segmented
      id="tides-day"
      label={t("Gezeiten")}
      size="sm"
      value={day}
      onChange={onDay}
      options={[
        { value: "today", label: t("Heute") },
        { value: "tomorrow", label: t("Morgen") },
      ]}
    />
  );
}

function CrestTides(props: Shown) {
  const { points, turns, height, state, next } = read(props);
  const StateIcon = state === "falling" ? ArrowDown : ArrowUp;
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-footnote font-semibold text-label-2">
            <MapPin size={11} weight="fill" />
            <span className="truncate">{props.name}</span>
            {state && <span className="text-label-3">· {stateWord(state)}</span>}
          </div>
          <div className="tabular mt-0.5 flex items-baseline gap-2">
            <span className="text-display font-semibold text-label">{height !== null ? metres(height) : "–"}</span>
            {state && state !== "still" && <StateIcon size={16} weight="bold" className="text-link" />}
            <span className="truncate text-footnote text-label-3">{nextLine(next, props.now)}</span>
          </div>
        </div>
        <DaySwitch day={props.day} onDay={props.onDay} />
      </div>
      <div className="mt-2 rounded-[14px] bg-fill-1 px-3 pt-2 pb-1">
        <TideCurve points={points} turns={turns} now={props.day === "today" ? props.now : null} h={104} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {turns.map((e) => (
          <span key={e.at} className="tabular text-footnote text-label-2">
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
    <div className="flex h-full flex-col gap-2">
      <div className="flex items-center gap-3 rounded-[48px] bg-fill-1 ps-5 pe-3 py-2">
        <Drop size={40} weight="regular" className="shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="tabular text-[34px] leading-none font-medium text-primary">{height !== null ? metres(height) : "–"}</div>
          <div className="truncate text-body text-label-2">
            {props.name}
            {state && ` · ${stateWord(state)}`}
            {next && ` · ${nextLine(next, props.now)}`}
          </div>
        </div>
        <DaySwitch day={props.day} onDay={props.onDay} />
      </div>
      <div className="rounded-[24px] bg-fill-1 px-4 pt-3 pb-1">
        <TideCurve points={points} turns={turns} now={props.day === "today" ? props.now : null} h={92} />
      </div>
      <div className="grid grid-cols-4 gap-2">
        {turns.slice(0, 4).map((e) => (
          <div key={e.at} className="rounded-[16px] bg-fill-1 px-3 py-2 text-center">
            <div className="truncate text-caption text-label-3">{turnWord(e.kind)}</div>
            <div className="tabular text-body font-semibold text-label">{formatTime(e.at)}</div>
            <div className="tabular text-caption text-label-2">{metres(e.height)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The day's curve, drawn as the Depot's chart draws (a line over a soft area), smoothed between the hours the way the water
 * moves, with the turning points dotted and the present ruled. Colour is the theme's blue in both styles.
 */
function TideCurve({ points, turns, now, h }: { points: TidePoint[]; turns: TideExtreme[]; now: number | null; h: number }) {
  const fill = useId();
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
    return { line, area: `${line} L${w},${h} L0,${h} Z`, x, y };
  }, [points, turns, h]);
  if (!shape) return <div style={{ height: h }} />;
  const color = "var(--hue-blue)";
  const nowH = now !== null ? heightAt(points, now) : null;
  return (
    <div dir="ltr" className="relative">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full overflow-visible" style={{ height: h }} aria-hidden>
        <defs>
          <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity="0.3" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <motion.path d={shape.area} fill={`url(#${fill})`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={fade} />
        <motion.path d={shape.line} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={content.enter} />
        {turns.map((e) => (
          <circle key={e.at} cx={shape.x(e.at)} cy={shape.y(e.height)} r={3.5} fill={color} stroke="var(--color-label)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        ))}
        {now !== null && nowH !== null && (
          <>
            <line x1={shape.x(now)} x2={shape.x(now)} y1={0} y2={h} stroke="var(--color-label-3)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <circle cx={shape.x(now)} cy={shape.y(nowH)} r={4} fill="var(--color-label)" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </>
        )}
      </svg>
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
