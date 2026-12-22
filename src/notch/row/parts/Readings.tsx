import { motion } from "motion/react";
import { ArrowDown, ArrowUp, Fan, Lightning, LockSimple, SignOut, Thermometer, type Icon } from "../../../ui/iconset";
import { Knock } from "../../../ui/glyphs";
import { t } from "../../../i18n";
import { chargePulse } from "../../../design/motion";
import { useStill } from "../../../design/still";
import { fps, useFpsPolling } from "../../../features/system/gaming";
import { batteryLevel, batteryTimeText } from "../../../features/system/battery";
import { compactRate, compactWatts, WIDEST } from "../../../features/system/format";
import { ofRate, ofShare, schemeColor, type Level } from "../../../features/system/levels";
import { system } from "../../../features/system/store";
import { tempLevel } from "../../../features/system/temps";
import { settings } from "../../../settings/store";
import { activeTheme } from "../../../features/themes/store";
import { barShowsBattery } from "../../../features/taskbar/model";
import { shownLoads, type ClosedSettings } from "../parts";
import { CAPTION_FONT, measureTabular, measureText } from "../measure";

/** `fan`: a fan's speed, only on the bar's Temperatures widget (the closed row shows no fans). */
export type ReadingId = "fps" | "cpu" | "ram" | "gpu" | "down" | "up" | "power" | "battery" | "temp" | "fan";
/**
 * `source`: which sensor a temperature or which fan a speed comes from; `estimate`: power summed from parts, not measured; `percent`: a fan
 * in percent of its top speed (NVML) rather than rpm.
 */
export interface Reading { id: ReadingId; value: number | null; level: Level; source?: "cpu" | "gpu" | "case"; estimate?: boolean; percent?: boolean; charging?: boolean; detail?: string | null; reserveTime?: boolean }

export const READING_GAP = 6;
/** MARK: the C / G letter after the thermometer. */
const DIAL = 16, DIAL_GAP = 3, GLYPH = 11, MARK = 6;
const LETTER: Partial<Record<ReadingId, string>> = { cpu: "C", ram: "M", gpu: "G" };
/** Settings, Tools, Hardware, "Coloured icons". Tuned for the black closed notch; a theme that paints the closed notch keeps its own ink. */
export const ICON_COLORS: Partial<Record<ReadingId, string>> = {
  cpu: "#ff665e", ram: "#9d7aff", gpu: "#00b38f", down: "#3ec7ff", up: "#ff48b0", power: "#ffb511", battery: "#00c26a", temp: "#ff7c2f", fan: "#4fc3f7",
};
const GLYPHS: Partial<Record<ReadingId, Icon>> = { down: ArrowDown, up: ArrowUp, power: Lightning, temp: Thermometer, fan: Fan };
/** A thermometer or a fan carries the letter of its sensor; a case fan none. */
const marked = (id: ReadingId) => id === "temp" || id === "fan";

/** Each reading reserves its widest figure (tabular digits are each as wide as an 8), so the row never shifts. */
const widest = (id: ReadingId) => (id === "down" || id === "up" ? WIDEST.rate : id === "power" ? WIDEST.watts : id === "temp" ? WIDEST.temp : id === "fan" ? WIDEST.fan : WIDEST.percent);
const tabular = (id: ReadingId) => measureTabular(widest(id).replace(/[0-9]/g, "8"));
/** A fan's room holds its rpm or NVML's "100%", whichever is wider in the font. */
export const digits = (id: ReadingId) => (id === "fan" ? Math.max(tabular("fan"), tabular("cpu")) : tabular(id));
const lead = (id: ReadingId) => (id === "fps" ? measureText("FPS", CAPTION_FONT) : id === "battery" ? BATTERY_W : LETTER[id] ? DIAL : marked(id) ? GLYPH + MARK : GLYPH);
const batteryTimeRoom = () => measureTabular(WIDEST.batteryTime);
export const readingWidth = (id: ReadingId, batteryTime = false) =>
  lead(id) + DIAL_GAP + digits(id) + (id === "battery" && batteryTime ? batteryTimeRoom() : 0);

/** Once the GPU has answered with a number it has counters; before that (or never, without them) it stays out of the row. */
let gpuSeen = false;

/**
 * The readings to show, in order: FPS first during gaming (polled here, once a second), then CPU, RAM, GPU, then the
 * opt-in ones: download and upload, power, battery, temperature (CPU, else the GPU shown). Gaming mode with the part off shows CPU, RAM and GPU;
 * with the part on its switches choose (shownLoads). Battery, power and temperature stay out while the machine has
 * none to give. The values come from the system store's own rhythms (GPU every 2 s while it is in the row); the ping is
 * never woken here.
 */
export function useReadings(closed: ClosedSettings, gaming: boolean, noTime = false): Reading[] {
  useFpsPolling(gaming);
  const f = fps.use();
  const st = system.use();
  // While the bar shows the battery (its widget, or else Stato) it shows there alone, out of the notch and the Hardware widget (model.ts).
  const widget = settings.use((s) => barShowsBattery(s.taskbar));
  const stats = st.stats;
  if (stats?.gpu != null) gpuSeen = true;
  if (!gaming && (!closed.parts.readings || !stats)) return [];
  const on = closed.readings, list: Reading[] = [];
  const share = (id: ReadingId, v: number | null) => list.push({ id, value: v, level: ofShare(v ?? 0) });
  if (gaming) list.push({ id: "fps", value: f.value, level: 0 });
  const loads = shownLoads(closed, gaming);
  if (loads.includes("cpu")) share("cpu", stats?.cpu ?? null);
  if (loads.includes("ram")) share("ram", stats ? (stats.memUsed / stats.memTotal) * 100 : null);
  if (loads.includes("gpu") && gpuSeen) share("gpu", stats?.gpu ?? null);
  if (!closed.parts.readings) return list;
  if (on.net) {
    list.push({ id: "down", value: st.net?.down ?? null, level: ofRate(st.net?.down ?? 0) });
    list.push({ id: "up", value: st.net?.up ?? null, level: ofRate(st.net?.up ?? 0) });
  }
  if (on.power && st.power) list.push({ id: "power", value: st.power.watts, level: 0, estimate: st.power.estimate });
  if (on.battery && st.battery && !widget)
    list.push({
      id: "battery",
      value: st.battery.percent,
      level: batteryLevel(st.battery),
      charging: st.battery.state === "charging",
      // Side edges leave out the time (like the clock's date) so the narrow column stays compact.
      reserveTime: !noTime && closed.batteryTime,
      detail: !noTime && closed.batteryTime ? batteryTimeText(st.battery) : null,
    });
  if (on.temp && st.cpuTemp !== null) list.push({ id: "temp", value: st.cpuTemp, level: tempLevel("cpu", st.cpuTemp), source: "cpu" });
  else if (on.temp && st.gpuTemp !== null) list.push({ id: "temp", value: st.gpuTemp, level: tempLevel("gpu", st.gpuTemp), source: "gpu" });
  return list;
}

const text = ({ id, value: v, estimate, percent }: Reading) => {
  if (v === null) return "-";
  // Revolutions without a unit: the label says it.
  if (id === "fan") return percent ? `${Math.round(v)}%` : `${Math.round(v)}`;
  if (id === "down" || id === "up") return compactRate(v);
  // "~" as in the tool: a sum of parts, not a measurement.
  if (id === "power") return `${estimate ? "~" : ""}${compactWatts(v)}W`;
  if (id === "temp") return `${Math.round(v)}°`;
  return `${Math.round(v)}%`;
};

/** What a screen reader says for a reading; FPS has its word on screen. */
function spoken(r: Reading): string | undefined {
  if (r.id === "fan") {
    const fan = t(r.source === "gpu" ? "GPU-Lüfter" : r.source === "case" ? "Gehäuselüfter" : "CPU-Lüfter");
    if (r.value === null) return `${fan} -`;
    const n = Math.round(r.value);
    return `${fan} ${r.percent ? t("{p} %", { p: n }) : t("{n} U/min", { n })}`;
  }
  const name =
    r.id === "down" ? t("Download") : r.id === "up" ? t("Upload") : r.id === "power" ? t("Leistung") : r.id === "battery" ? t("Akku")
    : r.id === "temp" ? t(r.source === "gpu" ? "GPU-Temperatur" : "CPU-Temperatur") : r.id === "cpu" || r.id === "ram" || r.id === "gpu" ? r.id.toUpperCase() : null;
  return name === null ? undefined : `${name} ${text(r)}${r.detail ? ` · ${r.detail}` : ""}`;
}

/** A dial open at the bottom with its letter, then the number; FPS as a word, the others with a small glyph. */
export function ReadingView({ reading }: { reading: Reading }) {
  const { id, value, level, source, charging, detail, reserveTime } = reading;
  const scheme = settings.use((s) => s.system.colors);
  const iconColors = settings.use((s) => s.themes.iconColors);
  const still = useStill();
  const themedNotch = !!activeTheme.use().closedNotch;
  const color = id === "fps" ? "var(--color-label)" : id === "battery" && charging ? "var(--color-green)" : schemeColor(scheme, level);
  // Fixed colours, not the theme's hues: the closed notch stays black on light themes too.
  const iconColor = iconColors && !themedNotch ? ICON_COLORS[id] : undefined;
  const G = GLYPHS[id];
  const label = spoken(reading);
  const detailW = id === "battery" && reserveTime ? batteryTimeRoom() : 0;
  return (
    <span className="flex shrink-0 items-center" style={{ gap: DIAL_GAP, width: readingWidth(id, !!reserveTime), color }} role={label ? "img" : undefined} aria-label={label}>
      <span className="flex shrink-0 items-center" style={{ color: iconColor }}>
        {id === "fps" ? (
          <span className="text-caption font-medium text-label-3">FPS</span>
        ) : LETTER[id] ? (
          <Dial letter={LETTER[id]} value={value ?? 0} arc={iconColor ? color : undefined} />
        ) : id === "battery" ? (
          <BatteryGlyph value={value ?? 0} charging={!!charging} still={still} />
        ) : G ? (
          <span className="flex shrink-0 items-center" aria-hidden>
            <G size={GLYPH} weight="bold" />
            {/* C or G: which sensor the temperature or the fan is from; none for a case fan, in the same room. */}
            {marked(id) && (
              <span className="text-[8px] leading-none font-bold" style={{ width: MARK }}>
                {source === "case" ? "" : LETTER[source ?? "cpu"]}
              </span>
            )}
          </span>
        ) : null}
      </span>
      {/* Left-aligned next to its own icon: the space left for wider figures falls before the next reading. */}
      <span className="tabular whitespace-nowrap text-left text-footnote font-medium transition-colors duration-300" style={{ width: digits(id) + detailW }} aria-hidden={label ? true : undefined}>
        {id === "fps" ? <FpsValue /> : text(reading)}
        {id === "battery" && detail && <span className="text-label-2">{` · ${detail}`}</span>}
      </span>
    </span>
  );
}

/** `arc`: the value's colour when the icon has a colour of its own, so a red CPU letter never reads as high load. */
export function Dial({ letter, value, arc }: { letter: string; value: number; arc?: string }) {
  const v = Math.min(100, Math.max(0, value)) * 0.75;
  return (
    <svg width={DIAL} height={DIAL} viewBox="0 0 16 16" className="shrink-0" aria-hidden>
      {/* 270 degrees from bottom left round to bottom right, the gap at the bottom. */}
      <g transform="rotate(135 8 8)" fill="none" strokeWidth="2" strokeLinecap="round">
        <circle cx="8" cy="8" r="7" stroke="currentColor" strokeOpacity={0.25} pathLength={100} strokeDasharray="75 100" />
        {v > 0 && <circle cx="8" cy="8" r="7" stroke={arc ?? "currentColor"} pathLength={100} strokeDasharray={`${v} 100`} />}
      </g>
      <text x="8" y="8.5" textAnchor="middle" dominantBaseline="middle" fontSize="7" fontWeight="700" fill="currentColor">
        {letter}
      </text>
    </svg>
  );
}

const BATTERY_W = 17;
const BATTERY_BOLT = "M8.7 1.3L5.6 5.4h2.1l-.8 3.3 3.1-4.1H7.9l.8-3.3z";
/** Tracks plug-in across closed-row remounts so the charging pulse runs a few beats after plugging in, then rests (#199). */
let lastCharging: boolean | null = null;
let pulseUntil = 0;

/** A battery outline filled to its charge, with a knocked-out bolt and a brief pulse right after plugging in (#199). */
function BatteryGlyph({ value, charging, still }: { value: number; charging: boolean; still: boolean }) {
  const fill = (Math.min(100, Math.max(0, value)) / 100) * 11;
  if (lastCharging === false && charging) pulseUntil = Date.now() + 3500;
  else if (!charging) pulseUntil = 0;
  lastCharging = charging;
  const pulsing = charging && !still && Date.now() < pulseUntil;
  const body = (
    <>
      <rect x="0.75" y="0.75" width="14" height="8.5" rx="2" fill="none" stroke="currentColor" strokeOpacity={0.5} strokeWidth="1.5" />
      <rect x="15.5" y="3.5" width="1.5" height="3" rx="0.5" fill="currentColor" fillOpacity={0.5} />
      {fill > 0 &&
        (pulsing ? (
          <motion.rect x="2.25" y="2.25" width={fill} height="5.5" rx="1" fill="currentColor" animate={{ opacity: [1, 0.4, 1] }} transition={chargePulse} />
        ) : (
          <rect x="2.25" y="2.25" width={fill} height="5.5" rx="1" fill="currentColor" />
        ))}
    </>
  );
  return (
    <svg width={BATTERY_W} height={10} viewBox="0 0 17 10" className="shrink-0" aria-hidden>
      {charging ? (
        <>
          <Knock cuts={[[BATTERY_BOLT, 1.4, true]]} width={BATTERY_W} height={10}>
            {body}
          </Knock>
          {pulsing ? (
            <motion.path d={BATTERY_BOLT} fill="currentColor" animate={{ opacity: [1, 0.4, 1] }} transition={chargePulse} />
          ) : (
            <path d={BATTERY_BOLT} fill="currentColor" />
          )}
        </>
      ) : (
        body
      )}
    </svg>
  );
}

/** Lock = not unlocked yet (Settings, Display), sign-out = unlocked, active after the next sign-in, dash = no frame measured yet. */
function FpsValue() {
  const f = fps.use();
  if (f.error === "no-admin") return <LockSimple size={11} weight="bold" className="inline text-label-3" aria-label={t("FPS freischalten: Einstellungen → Darstellung")} />;
  if (f.error === "relogin") return <SignOut size={11} weight="bold" className="inline text-orange" aria-label={t("Einmal ab- und wieder anmelden, dann laufen die FPS")} />;
  return <>{f.value === null ? "-" : Math.round(f.value)}</>;
}
