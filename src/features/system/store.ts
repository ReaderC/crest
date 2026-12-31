import { useEffect } from "react";
import { createStore } from "../../lib/store";
import { liveSession } from "../../notch/glass/live";
import { isMac } from "../../platform/native";
import { barParts, rowVisible } from "../../notch/row/visibility";
import { fetchSystem, type GpuReading, type ProcReading, type SystemStats, type SystemWant } from "../../platform/services";
import { settings } from "../../settings/store";
import { onBarShows } from "../taskbar/barPanels";
import { variantOf } from "../taskbar/model";
import { systemWant } from "../taskbar/systemWidgets";
import { fullscreen, fullscreenAny, gamingLive } from "./gaming";
import { addGpuLines, filled, historySteps } from "./interval";
import { shownLoads } from "../../notch/row/parts";
import { buildBattery, discharge, type BatterySample } from "./battery";
import { pickGpu } from "./levels";
import { resolvePower, type PowerSample } from "./power";
import { SteadyRanking } from "./ranking";
import { FIRST_RATE_MS, firstSample, netRates, type NetSample } from "./rates";
import { groupDrives, type Drive } from "./storage";
import { plausible, SteadyZones } from "./temps";
import { addTemps, fansOf, NO_FANS, NO_TEMPS, TEMP_STEP_MS, type Fans, type TempLine } from "./thermals";

/** 60 values = one minute of history at one value per second. */
export const HISTORY = 60;

export type SystemKey = "cpu" | "mem" | "gpu" | "ping" | "down" | "up" | "power";

export interface SystemState {
  stats: SystemStats | null;
  history: Record<SystemKey, number[]>;
  /** Every adapter's minute by key, for the GPUs shown besides the picked one, whose line is `history.gpu` (#194). */
  gpuLines: Record<string, number[]>;
  /** Counts polls (restarts the history's glide animation). */
  tick: number;
  /** The adapter shown (settings.system.gpu, else the one with most VRAM). */
  gpu: GpuReading | null;
  /** Bytes per second. */
  net: { down: number; up: number } | null;
  /** CPU from a thermal zone that moves (frozen-sensor guard), GPU of the adapter shown; °C. */
  cpuTemp: number | null;
  gpuTemp: number | null;
  /** The program a temperature came from (HWiNFO, LibreHardwareMonitor, Core Temp); null for Windows' own sensors. */
  cpuTempFrom: string | null;
  gpuTempFrom: string | null;
  power: PowerSample | null;
  battery: BatterySample | null;
  drives: Drive[];
  /** Ranked steadily; only while the tool is shown or the bar's Top apps widget is on the bar. */
  processes: { cpu: ProcReading[]; mem: ProcReading[] } | null;
  /** The last 10 minutes of cpuTemp and gpuTemp, for the bar's Temperatures widget; kept in memory only, gaps while nothing reads them. */
  tempLine: TempLine;
  /** The fans that widget shows; none while the temperatures are not read. */
  fans: Fans;
}

const emptyHistory = (): Record<SystemKey, number[]> => ({ cpu: [], mem: [], gpu: [], ping: [], down: [], up: [], power: [] });

/**
 * Runs in the background from app start (not only while the tool is open), so the
 * history is a minute long when opened and gaming mode shares the same values.
 * Pauses when locked or asleep, or when neither the Hardware tool, a bar's panel showing it, live gaming nor readings in the row or on Crest's
 * bar are on. The process list is also kept for the bar's Top apps widget, on the background rhythm and fresh at most every 5 s.
 *
 * Three rhythms, slow ones filled in linearly so the history keeps one value per second:
 * - shown (Hardware tool open, here or in a bar's panel): everything once a second, or every 2 or 3 as chosen on its tab;
 * - GPU reading in the closed row (or gaming there) or on the bar: CPU, RAM and GPU every 2 s, without waking the ping;
 * - background: CPU and RAM every 3 s; GPU and ping stay gaps (their counters are the expensive part);
 * - only the bar's Temperatures widget asks: every 15 s, a point of its line each.
 * The closed row's opt-in readings (network, power, battery, temperature) ride on the 2 s / 3 s rhythms, and only
 * the ones switched on are read.
 */
export const system = createStore<SystemState>({
  stats: null,
  history: emptyHistory(),
  gpuLines: {},
  tick: 0,
  gpu: null,
  net: null,
  cpuTemp: null,
  gpuTemp: null,
  cpuTempFrom: null,
  gpuTempFrom: null,
  power: null,
  battery: null,
  drives: [],
  processes: null,
  tempLine: NO_TEMPS,
  fans: NO_FANS,
});

/**
 * The adapters for the settings' GPU picker, set only when they change: the settings window gets this over the bridge rather than every
 * reading. Kept by the notch (startSystemPolling).
 */
export const gpuList = createStore<Pick<GpuReading, "key" | "name">[]>([]);
let gpuListKey = "[]";

/** The history's step: one value per second, whatever the rhythm. */
const SECOND = 1000;
const GPU_MS = 2000;
const BACKGROUND_MS = 3000;

let timer: ReturnType<typeof setInterval> | null = null;
/** The second read soon after the first one after a pause, for the network rate (rates.ts firstSample). */
let quick: ReturnType<typeof setTimeout> | null = null;
/** Mounted views that show the values (see `useSystemShown`), plus one while a bar's panel shows Hardware (startSystemPolling). */
const shown = createStore(0);
/** The pointer is over the process list: rows keep their rank. */
export const holdProcesses = createStore(false);

/** When the last answer came (performance.now()), so the history gains one value per second that really passed. */
let lastAnswer: number | null = null;
/** Milliseconds read but not yet in the history (historySteps). */
let owed = 0;
let lastNet: NetSample | null = null;
let lastProcesses: number | null = null;
const zones = new SteadyZones();
/** The adapters whose driver has reported a fan above 0 since Crest started (thermals.ts fansOf). */
const spun = new Set<string>();
const byCpu = SteadyRanking.cpu(), byMem = SteadyRanking.memory();

/** What the closed row, or the bar's readings, network line and Top apps widgets, read besides CPU, RAM and GPU. */
function rowWant(): SystemWant {
  const s = settings.get();
  return systemWant(s.closed.parts.readings && rowVisible.get(), s.closed.readings, barParts.get(), variantOf(s.taskbar.variants, "readings"));
}

// An expensive probe may outlive the interval or a change of view. Coalesce
// requests and let only the current subscription publish its answer.
let generation = 0;
let inFlight = false;
let pending: (() => void) | null = null;

function poll(ms: number, full: boolean, gpuRhythm: boolean) {
  if (inFlight) {
    pending = () => poll(ms, full, gpuRhythm);
    return;
  }
  inFlight = true;
  const requested = generation;
  const want = full ? { net: true, temps: true, power: true, battery: true, processes: true } : rowWant();
  void fetchSystem(full, gpuRhythm, want).then((raw) => {
    if (requested !== generation) return;
    // Seconds since the last answer, at most one poll's worth: a rhythm switch right after an answer adds nothing, a long pause no more than one poll.
    const at = performance.now();
    let steps = 1;
    if (lastAnswer === null) owed = 0;
    else ({ steps, owed } = historySteps(owed, at - lastAnswer, ms));
    lastAnswer = at;
    const { gpu: name, gpuIndex } = settings.get().system;
    const gpu = pickGpu(raw.gpus ?? [], { name, index: gpuIndex }, system.get().gpu?.key ?? null);
    const counted = gpu?.usage != null;
    // The chosen adapter stands in the classic fields, so gaming and the closed row show the same one.
    const next: SystemStats = gpu ? { ...raw, gpu: gpu.usage, gpuName: gpu.name, gpuMemUsed: gpu.memUsed, gpuMemTotal: gpu.memTotal } : raw;

    const netSample: NetSample = { at: raw.at, net: raw.net };
    const net = want.net ? netRates(lastNet, netSample) : null;
    if (want.net && firstSample(lastNet, netSample) && !quick) quick = setTimeout(() => ((quick = null), poll(ms, full, gpuRhythm)), FIRST_RATE_MS);
    lastNet = want.net ? netSample : null;
    const zone = want.temps ? (zones.choose(raw.zones, raw.at / 1000)?.celsius ?? null) : null;
    const same = (n: { name: string }) => gpu != null && n.name !== "" && (n.name.includes(gpu.name) || gpu.name.includes(n.name));
    const nv = raw.nvml.find(same);
    // HWiNFO, LibreHardwareMonitor or Core Temp, while one runs, before Windows' own sensors.
    const ext = raw.external, extGpu = ext?.gpus.find(same);
    const extCpuTemp = want.temps ? plausible(ext?.cpuTemp) : null, extGpuTemp = want.temps ? plausible(extGpu?.temp) : null;
    const cpuTemp = extCpuTemp ?? zone;
    const gpuTemp = want.temps ? (extGpuTemp ?? plausible(gpu?.temp ?? nv?.temp ?? null)) : null;
    const fans = want.temps ? fansOf(ext && { cpu: ext.cpuFan, case: ext.caseFan, gpu: extGpu?.fan ?? null }, gpu, nv?.fan ?? null, spun) : NO_FANS;
    const battery = want.battery ? buildBattery(raw.battery) : null;
    const power = want.power ? resolvePower({ energy: raw.energy, meter: raw.meter, battery: discharge(battery, raw.battery?.ac ?? null), gpus: raw.nvml.map((n) => n.watts), external: ext && { source: ext.source, cpu: ext.cpuWatts, gpu: extGpu?.watts ?? null } }) : null;

    let processes: SystemState["processes"] = null;
    if (raw.processes) {
      const elapsed = lastProcesses === null ? 0 : (at - lastProcesses) / 1000;
      lastProcesses = at;
      const hold = holdProcesses.get();
      processes = { cpu: byCpu.arrange(raw.processes, (p) => p.cpu, elapsed, hold), mem: byMem.arrange(raw.processes, (p) => p.mem, elapsed, hold) };
    } else lastProcesses = null;

    system.set((cur) => {
      const { stats, history: h, tick } = cur;
      const mem = (next.memUsed / next.memTotal) * 100;
      // Linear from the previous value, so a slow poll still adds one value per second.
      const fill = (prev: number[], v: number) => filled(prev, v, steps);
      const push = (prev: number[], values: number[]) => [...prev, ...values].slice(-HISTORY);
      const gaps = Array<number>(steps).fill(Number.NaN);
      const add = (prev: number[], v: number | null | undefined, read: boolean) => push(prev, read ? fill(prev, v ?? Number.NaN) : gaps);
      // Another adapter shown (picked, or automatic moved on): its line starts fresh rather than continuing the other's.
      const gpuMoved = counted && cur.gpu && gpu && cur.gpu.key !== gpu.key;
      const gpuHistory = gpuMoved ? [] : h.gpu;
      return {
        // Slower rhythms: keep the last numbers they skip for the first frame when opened.
        stats: full || !stats ? next : counted ? { ...next, ping: stats.ping } : { ...next, gpu: stats.gpu, gpuMemUsed: stats.gpuMemUsed, ping: stats.ping },
        tick: steps > 0 ? tick + 1 : tick,
        gpu: counted || !cur.gpu ? gpu : cur.gpu,
        net: want.net ? (net ?? cur.net) : null,
        cpuTemp,
        gpuTemp,
        cpuTempFrom: ext && extCpuTemp !== null ? ext.source : null,
        gpuTempFrom: ext && extGpuTemp !== null ? ext.source : null,
        power,
        battery,
        drives: raw.drives ? groupDrives(raw.drives) : cur.drives,
        processes,
        // Without a read the line stays, and the next read fills the buckets passed with gaps.
        tempLine: want.temps ? addTemps(gpuMoved ? { ...cur.tempLine, gpu: cur.tempLine.gpu.map(() => null) } : cur.tempLine, raw.at, cpuTemp, gpuTemp) : cur.tempLine,
        fans,
        gpuLines: addGpuLines(cur.gpuLines, counted ? (raw.gpus ?? []) : [], steps, HISTORY),
        history: {
          cpu: push(h.cpu, fill(h.cpu, next.cpu)),
          mem: push(h.mem, fill(h.mem, mem)),
          gpu: add(gpuHistory, next.gpu, counted),
          ping: push(h.ping, full ? Array<number>(steps).fill(next.ping ?? Number.NaN) : gaps),
          down: add(h.down, net?.down, want.net),
          up: add(h.up, net?.up, want.net),
          power: add(h.power, power?.watts, want.power),
        },
      };
    });
  }).catch(() => {
    // A failed read skips this poll.
  }).finally(() => {
    inFlight = false;
    const next = pending;
    pending = null;
    next?.();
  });
}

function gamingNow(): boolean {
  const s = settings.get();
  const target = s.display.monitorMode === "all" ? "fullscreen" : s.gaming.monitor;
  return gamingLive(s.gaming.mode, fullscreen.get(), target, fullscreenAny.get());
}

/** Whether anything but the bar's Temperatures widget asks for the values. */
function wantedBesidesTemps(): boolean {
  // A bar's panel can show Hardware while the tool is off here.
  if (shown.get() > 0) return true;
  const s = settings.get();
  // The nest's pet runs with the CPU load, so it reads the background rhythm too.
  // The enabled Hardware tool keeps its one-minute history. Merely enabling
  // automatic gaming mode should not keep the probe alive between games.
  const history = s.tools.some((x) => x.id === "system" && x.enabled);
  const row = rowVisible.get() && (s.closed.parts.readings || s.closed.pet.id !== null || gamingNow());
  return history || row || barParts.get().includes("readings") || barParts.get().includes("processes");
}

// system_stats has no Mac backend.
function wanted() {
  const { asleep, locked } = liveSession.get();
  return !isMac && !asleep && !locked && (wantedBesidesTemps() || barParts.get().includes("temps"));
}

/**
 * How far apart the reads are, whether they are full, and whether they read the GPU: shown, every half second to 5 seconds as chosen on the
 * tool's tab; otherwise the closed row's interval when one is chosen and readings are in sight (#180), else every 3 seconds, 2 with the GPU.
 */
function rhythm(): [ms: number, full: boolean, gpu: boolean] {
  const s = settings.get();
  if (shown.get() > 0) return [s.system.interval * SECOND, true, true];
  // Temperatures alone: one read per point of its line, a fifth of the background's reads.
  if (!wantedBesidesTemps()) return [TEMP_STEP_MS, false, false];
  const gaming = gamingNow();
  const inRow = rowVisible.get() && (s.closed.parts.readings || gaming), onBar = barParts.get().includes("readings");
  // Gaming puts the GPU in the row even with the readings part off.
  const gpu = (rowVisible.get() && shownLoads(s.closed, gaming).includes("gpu")) || (onBar && s.closed.readings.gpu);
  const row = s.system.rowInterval;
  if (row !== "auto" && (inRow || onBar)) return [row * SECOND, false, gpu];
  return [gpu ? GPU_MS : BACKGROUND_MS, false, gpu];
}

/** Rhythm and the closed row's extras: a change of either restarts polling at once. */
let applied = "";

function apply() {
  if (!wanted()) {
    if (!timer) return;
    generation++;
    pending = null;
    lastAnswer = null;
    lastNet = null;
    lastProcesses = null;
    clearInterval(timer);
    if (quick) clearTimeout(quick);
    timer = quick = null;
    applied = "";
    return;
  }
  const [ms, full, gpu] = rhythm();
  const key = `${ms}|${full}|${gpu}|${Object.values(rowWant()).join()}|${settings.get().system.gpu}#${settings.get().system.gpuIndex}`;
  if (timer && applied === key) return;
  generation++;
  pending = null;
  if (timer) clearInterval(timer);
  if (quick) clearTimeout(quick);
  quick = null;
  // Switching rhythm: request fresh values immediately.
  poll(ms, full, gpu);
  timer = setInterval(() => poll(ms, full, gpu), ms);
  applied = key;
}

export function startSystemPolling() {
  system.subscribe(() => {
    const list = (system.get().stats?.gpus ?? []).map(({ key, name }) => ({ key, name }));
    const key = JSON.stringify(list);
    if (key === gpuListKey) return;
    gpuListKey = key;
    gpuList.set(list);
  });
  apply();
  settings.subscribe(apply);
  liveSession.subscribe(apply);
  shown.subscribe(apply);
  rowVisible.subscribe(apply);
  barParts.subscribe(apply);
  fullscreen.subscribe(apply);
  fullscreenAny.subscribe(apply);
  // A bar's panel showing Hardware counts as one more shown view: the notch reads for it as for its own, at the tab's interval with
  // the process list, since the bar may not read system_stats itself and gets these values from the notch.
  onBarShows("system", (on) => shown.set((n) => n + (on ? 1 : -1)));
}

/** For views that show the values: full polling at the tab's interval while mounted. */
export function useSystemShown() {
  useEffect(() => {
    shown.set((n) => n + 1);
    return () => shown.set((n) => n - 1);
  }, []);
}
