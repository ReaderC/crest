import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowCounterClockwise, Drop, GearSix } from "../../ui/iconset";
import { fade, popover, springs } from "../../design/motion";
import { useStill } from "../../design/still";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { navigate } from "../../notch/nav";
import { settings } from "../../settings/store";
import { Segmented } from "../../ui/controls";
import { Glide, useGlide } from "../../ui/Glide";
import { formatTime } from "../../lib/format";
import { locale, t } from "../../i18n";
import { hourly, nextWaterAlert, progress, todayTotal, weeklyStats } from "./water";
import { water, waterActions, waterDue } from "./store";
import { formatMl } from "./format";

const CHART_H = 68;
type ViewMode = "today" | "week";

interface HoverTip {
  index: number;
  count: number;
  barHeight: number;
  primary: string;
  secondary?: string;
}

/*
 *  1.25 L / 2 L                          [↺] [💧 Drink · 250 ml]
 *  63 % · next reminder 15:30
 *  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━──────────────
 *  [Today | Week]                 8.5 L · Avg 1.21 L/day · +18 % vs. last week
 *  ▁ ▃ ▅   █ ▂ ▁                  ← ml per hour today / per day this week
 *  09    12    15    18    21
 */
export function WaterView() {
  const { log, lastAt } = water.use();
  const cfg = settings.use((s) => s.productivity.water);
  const due = waterDue.use();
  const still = useStill();
  const now = useNow();
  const [view, setView] = useState<ViewMode>("today");
  const [hover, setHover] = useState<HoverTip | null>(null);
  const [pulse, setPulse] = useState<{ id: number; ml: number } | null>(null);
  const pulseTimer = useRef<number | undefined>(undefined);

  const total = todayTotal(log, now);
  const p = progress(total, cfg.goalMl);
  const next = nextWaterAlert(now, lastAt, cfg, log);
  const bars = hourly(log, now, cfg);
  const hourPeak = Math.max(cfg.bottleMl, ...bars.map((b) => b.ml));
  const hourNow = new Date(now).getHours();

  const week = weeklyStats(log, now);
  const weekPeak = Math.max(cfg.goalMl, ...week.days.map((d) => d.ml));
  const goalPct = Math.round(p * 100);
  const goalReached = total >= cfg.goalMl;

  const glidedMl = useGlide(total, total);
  const glidedPct = useGlide(goalPct, goalPct);

  useEffect(() => () => window.clearTimeout(pulseTimer.current), []);
  // Clear hover tooltip when switching views so stale indices never show.
  useEffect(() => setHover(null), [view]);

  const handleDrink = () => {
    waterActions.drink();
    if (still) return;
    window.clearTimeout(pulseTimer.current);
    const id = Date.now() + Math.random();
    setPulse({ id, ml: cfg.bottleMl });
    pulseTimer.current = window.setTimeout(() => setPulse((cur) => (cur?.id === id ? null : cur)), 720);
  };

  const status = goalReached
    ? t("Ziel erreicht")
    : !cfg.remind
      ? t("Erinnerungen aus")
      : due
        ? t("Zeit zu trinken")
        : next !== null
          ? t("Nächste Erinnerung {time}", { time: formatTime(next) })
          : "";

  const weekdayShort = (dayMs: number) =>
    new Intl.DateTimeFormat(locale(), { weekday: "short" }).format(dayMs).replace(/\.$/, "");
  const dayLabel = (dayMs: number) =>
    new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short" }).format(dayMs);

  const deltaLabel =
    week.deltaPercent === null
      ? null
      : `${week.deltaPercent > 0 ? "+" : ""}${week.deltaPercent} % ${t("vs. Vorwoche")}`;
  const deltaTone =
    week.deltaPercent === null
      ? "text-label-3"
      : week.deltaPercent > 0
        ? "text-green"
        : week.deltaPercent < 0
          ? "text-orange"
          : "text-label-2";

  return (
    <div className="flex h-full flex-col gap-2.5 px-4 pt-1 pb-3">
      <HeaderActions>
        <HeaderButton label={t("Einstellungen")} onClick={() => navigate("settings", "water")}>
          <GearSix size={14} weight="bold" />
        </HeaderButton>
      </HeaderActions>

      <div className="flex shrink-0 items-end justify-between gap-3">
        <div className="relative min-w-0">
          <div className="tabular flex items-baseline gap-1.5 text-display font-semibold text-label">
            <Glide value={glidedMl} format={formatMl} />
            <span className="text-title font-medium text-label-3">/ {formatMl(cfg.goalMl)}</span>
            <AnimatePresence>
              {pulse && !still && (
                <motion.span
                  key={pulse.id}
                  className="pointer-events-none text-footnote font-semibold text-link"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: [0, 1, 0], y: -8 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.68, ease: [0.23, 1, 0.32, 1] }}
                >
                  +{formatMl(pulse.ml)}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
          <div className="tabular mt-0.5 truncate text-footnote text-label-3">
            <Glide value={glidedPct} format={(n) => `${n} %`} className={goalReached ? "font-medium text-green" : undefined} />
            {status ? ` · ${status}` : ""}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <HeaderButton label={t("Letzten Eintrag zurücknehmen")} disabled={total === 0} onClick={waterActions.undo}>
            <ArrowCounterClockwise size={14} weight="bold" />
          </HeaderButton>
          <div className="relative">
            <AnimatePresence>
              {pulse && !still && (
                <motion.span
                  key={`ring-${pulse.id}`}
                  aria-hidden
                  className="pointer-events-none absolute inset-0 rounded-full border border-link"
                  initial={{ opacity: 0.55, scale: 1 }}
                  animate={{ opacity: 0, scale: 1.16 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.45, ease: [0.23, 1, 0.32, 1] }}
                />
              )}
            </AnimatePresence>
            <button
              onClick={handleDrink}
              className="pressable relative flex h-8 items-center gap-1.5 overflow-hidden rounded-full bg-link px-3.5 text-footnote font-semibold text-black"
            >
              <AnimatePresence>
                {pulse && !still && (
                  <motion.span
                    key={`sheen-${pulse.id}`}
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-white/30 blur-[2px]"
                    initial={{ x: "-120%", opacity: 0.9 }}
                    animate={{ x: "260%", opacity: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.48, ease: [0.23, 1, 0.32, 1] }}
                  />
                )}
              </AnimatePresence>
              <Drop size={14} weight="fill" className="relative" />
              <span className="relative">
                {t("Trinken")} · {formatMl(cfg.bottleMl)}
              </span>
            </button>
          </div>
        </div>
      </div>

      <div className="h-1.5 shrink-0 overflow-hidden rounded-full bg-fill-2">
        <motion.div
          className={`h-full origin-left rtl:origin-right rounded-full transition-colors duration-300 ${goalReached ? "bg-green" : "bg-link"}`}
          initial={false}
          animate={{ transform: `scaleX(${p})` }}
          transition={still ? { duration: 0 } : springs.morph}
        />
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2">
        <Segmented<ViewMode>
          id="water-view"
          size="sm"
          label={t("Zeitspanne")}
          value={view}
          onChange={setView}
          options={[
            { value: "today", label: t("Heute") },
            { value: "week", label: t("Woche") },
          ]}
        />
        {view === "week" && (
          <div className="tabular flex min-w-0 items-center gap-1.5 truncate text-caption text-label-3">
            <span className="font-medium text-label-2">{formatMl(week.totalMl)}</span>
            {week.averageMl > 0 && (
              <>
                <span>·</span>
                <span>{t("Ø {amount}/Tag", { amount: formatMl(week.averageMl) })}</span>
              </>
            )}
            {deltaLabel && (
              <>
                <span>·</span>
                <span className={`min-w-0 truncate font-medium ${deltaTone}`}>{deltaLabel}</span>
              </>
            )}
          </div>
        )}
      </div>

      <div className="relative flex flex-1 flex-col justify-end">
        <AnimatePresence>
          {hover && <BarTooltip tip={hover} />}
        </AnimatePresence>

        <AnimatePresence mode="wait" initial={false}>
          {view === "today" ? (
            <motion.div
              key="today"
              className="flex flex-col"
              initial={still ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={still ? undefined : { opacity: 0 }}
              transition={fade}
            >
              <div
                className="flex items-end gap-1"
                style={{ height: CHART_H }}
                role="img"
                aria-label={t("Getrunken pro Stunde")}
                onPointerLeave={() => setHover(null)}
              >
                {bars.map((b, i) => {
                  const targetH = b.ml > 0 ? Math.max(5, (b.ml / hourPeak) * CHART_H) : 3;
                  const active = hover?.index === i;
                  return (
                    <div
                      key={b.hour}
                      className="flex h-full flex-1 cursor-default flex-col justify-end"
                      onPointerEnter={() =>
                        setHover({
                          index: i,
                          count: bars.length,
                          barHeight: targetH,
                          primary: `${String(b.hour).padStart(2, "0")}:00`,
                          secondary: formatMl(b.ml),
                        })
                      }
                    >
                      <div
                        className={`w-full rounded-[3px] transition-opacity duration-150 ${
                          b.ml > 0 ? "bg-link" : b.hour === hourNow ? "bg-fill-3" : "bg-fill-2"
                        } ${hover && !active ? "opacity-55" : "opacity-100"}`}
                        style={{ height: targetH }}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="tabular mt-1 flex gap-1 text-caption text-label-3">
                {bars.map((b, i) => (
                  <span key={b.hour} className={`flex-1 text-center ${b.hour === hourNow ? "font-medium text-label-2" : ""}`}>
                    {i % 3 === 0 ? String(b.hour).padStart(2, "0") : ""}
                  </span>
                ))}
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="week"
              className="flex flex-col"
              initial={still ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={still ? undefined : { opacity: 0 }}
              transition={fade}
            >
              <div
                className="relative flex items-end gap-2"
                style={{ height: CHART_H }}
                role="img"
                aria-label={t("Getrunken pro Tag")}
                onPointerLeave={() => setHover(null)}
              >
                {/* Daily goal reference line across the 7-day bars. */}
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 border-t border-dashed border-label-3/30"
                  style={{ bottom: Math.min(CHART_H - 1, Math.max(4, (cfg.goalMl / weekPeak) * CHART_H)) }}
                />
                {week.days.map((d, i) => {
                  const targetH = d.ml > 0 ? Math.max(5, (d.ml / weekPeak) * CHART_H) : 3;
                  const met = d.ml >= cfg.goalMl;
                  const pct = cfg.goalMl > 0 ? Math.round((d.ml / cfg.goalMl) * 100) : 0;
                  const active = hover?.index === i;
                  return (
                    <div
                      key={d.day}
                      className="relative flex h-full flex-1 cursor-default flex-col justify-end"
                      onPointerEnter={() =>
                        setHover({
                          index: i,
                          count: week.days.length,
                          barHeight: targetH,
                          primary: dayLabel(d.day),
                          secondary: `${formatMl(d.ml)} · ${pct} %`,
                        })
                      }
                    >
                      <div
                        className={`w-full rounded-[4px] transition-opacity duration-150 ${
                          met ? "bg-green" : d.ml > 0 ? "bg-link" : d.today ? "bg-fill-3" : "bg-fill-2"
                        } ${hover && !active ? "opacity-55" : "opacity-100"}`}
                        style={{ height: targetH }}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="tabular mt-1 flex gap-2 text-caption text-label-3">
                {week.days.map((d) => (
                  <span key={d.day} className={`flex-1 text-center ${d.today ? "font-medium text-label" : ""}`}>
                    {weekdayShort(d.day)}
                  </span>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

/** Crest-styled floating pill tooltip positioned just above the hovered bar and clamped inside the chart width (RTL-aware). */
function BarTooltip({ tip }: { tip: HoverTip }) {
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";
  const pct = ((tip.index + 0.5) / Math.max(1, tip.count)) * 100;
  const clamped = Math.min(82, Math.max(18, pct));
  const left = rtl ? 100 - clamped : clamped;
  // 18 px for the label row + bar height + 6 px gap, capped so tall bars stay clear of the summary row above.
  const bottom = Math.min(CHART_H + 4, tip.barHeight + 24);
  return (
    <div
      className="pointer-events-none absolute z-10"
      style={{ left: `${left}%`, bottom, transform: "translateX(-50%)" }}
    >
      <motion.div
        className="tabular flex items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-separator bg-elevated px-2 py-0.5 text-caption text-label shadow-md"
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0, transition: popover.enter }}
        exit={{ opacity: 0, y: 2, transition: popover.exit }}
      >
        <span className="font-medium text-label-2">{tip.primary}</span>
        {tip.secondary && <span className="font-semibold text-label">{tip.secondary}</span>}
      </motion.div>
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
