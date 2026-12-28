import { askNotch } from "../../lib/tauriTransport";
import { isNotchWindow } from "../../lib/windowKind";
import { invoke } from "@tauri-apps/api/core";
import { isNative } from "../../platform/native";
import { createStore } from "../../lib/store";
import { afterWorkerTimeout, lacksPair, lostPair } from "./offline";

/*
 * The offline translator's worker and the files it needs (src-tauri/src/translate.rs, public/translate/worker.js).
 * The worker keeps the engine and the models it loaded while songs come in, and is closed IDLE_MS after the last
 * translation: longer than a song, so the next one doesn't read the engine (5 MB) and its models (37 to 52 MB a pair)
 * again. The models take a few hundred MB while loaded, so a song in another language starts a new worker with only its
 * own, and each song is translated only once (the lyrics cache keeps the answer).
 */
const IDLE_MS = 10 * 60_000;

export interface OfflineStatus {
  engine: boolean;
  /** Downloaded pairs ("ja-en"), their size in bytes, and whether the vocabulary comes as two files. */
  pairs: [string, number, boolean][];
}

export const offlineStatus = createStore<OfflineStatus>({ engine: false, pairs: [] });

export function refreshOfflineStatus() {
  if (isNative) void invoke<OfflineStatus>("translate_status").then(offlineStatus.set, () => {});
  // In the browser a made-up Spanish to English model that knows a few sentences only (src/dev/translate-sample.ts)
  else void import("../../dev/translate-sample").then((m) => offlineStatus.set(m.SAMPLE_STATUS));
}
refreshOfflineStatus();

export const hasPair = (s: OfflineStatus, [from, to]: [string, string]) => s.pairs.some(([p]) => p === `${from}-${to}`);

/** Downloads the pairs one after the other; the status follows. */
export async function downloadPairs(pairs: [string, string][]) {
  try {
    for (const [from, to] of pairs) if (!hasPair(offlineStatus.get(), [from, to])) await invoke("translate_download", { from, to }).finally(refreshOfflineStatus);
  } finally {
    statusChanged();
  }
}

export async function removePair([from, to]: [string, string]) {
  closeWorker();
  await invoke("translate_remove", { from, to }).finally(statusChanged);
}

/** Reads the status again; from the settings window the notch, which translates the songs, reads it too (syncOfflineStatus). */
function statusChanged() {
  refreshOfflineStatus();
  if (!isNotchWindow) askNotch({ kind: "refresh", what: "offline" });
}

let worker: Worker | null = null;
/** Pairs the current worker has loaded: their files are not sent again. */
let inWorker = new Set<string>();
let idle = 0;
let nextId = 0;

/**
 * One translation waiting on the worker. The worker answers in order and takes no signal, so a task
 * already posted cannot be cancelled; one not yet posted can, and then never joins the queue.
 * `retries` counts the times it was reposted after a stuck head timed out (offline.ts).
 */
interface Task {
  id: number;
  pairs: [string, string][];
  lines: string[];
  signal?: AbortSignal;
  retries: number;
  /** Posted to the current worker, and in which order: the worker runs the earliest posted first. */
  posted: boolean;
  postedSeq: number;
  /** A posting for it is already in the chain, loading its files: not queued a second time. */
  inChain: boolean;
  /** Settled or dropped: a posting still loading its files must not post it after all. */
  dead: boolean;
  resolve: (lines: string[]) => void;
  reject: (e: Error) => void;
}

/** Every task not settled yet, in the order asked; the worker's own order is `postedSeq`. */
const waiting = new Map<number, Task>();
/** Postings one after another, so file loading cannot reorder the queue or send the engine twice. */
let posting: Promise<void> = Promise.resolve();
let watchdog = 0;
let watchdogFor = -1;
let nextPostedSeq = 0;

function settle(task: Task, done: () => void) {
  if (task.dead) return;
  task.dead = true;
  waiting.delete(task.id);
  done();
  armWatchdog();
  if (waiting.size === 0) idle = window.setTimeout(closeWorker, IDLE_MS);
}

/** The head's minute: only the task the worker is actually on can be stuck, so only it is timed. */
function armWatchdog() {
  const head = [...waiting.values()].filter((task) => task.posted).sort((a, b) => a.postedSeq - b.postedSeq)[0];
  // The same head keeps its deadline: a task behind it settling must not give it another minute.
  if (head?.id === watchdogFor) return;
  window.clearTimeout(watchdog);
  watchdogFor = head?.id ?? -1;
  if (head) watchdog = window.setTimeout(() => workerTimedOut(), 60_000);
}

function killWorker() {
  window.clearTimeout(idle);
  window.clearTimeout(watchdog);
  worker?.terminate();
  worker = null;
  inWorker = new Set();
  watchdogFor = -1;
}

function closeWorker() {
  killWorker();
  for (const task of [...waiting.values()]) settle(task, () => task.reject(new Error("closed")));
}

/**
 * The head task gave no answer for a minute, far past any real one: it alone times out and the
 * worker is replaced. The tasks queued behind it are not stuck — killing them with the worker
 * would fail translations that never ran — so each is posted again to the new worker once, its
 * files read again (the buffers sent to the old worker are gone with it). A task already reposted
 * once is dropped rather than reposted behind every stuck head.
 */
function workerTimedOut() {
  // Only posted tasks were in the stuck worker; one still loading its files was never queued there
  // and its posting simply reads for the new worker instead (post below).
  const posted = [...waiting.values()].filter((task) => task.posted).sort((a, b) => a.postedSeq - b.postedSeq);
  const { timedOut, repost, drop } = afterWorkerTimeout(posted);
  killWorker();
  if (timedOut) settle(timedOut, () => timedOut.reject(new Error("timeout")));
  for (const task of drop) settle(task, () => task.reject(new Error("closed")));
  for (const task of repost) {
    task.retries++;
    task.posted = false;
    if (!task.inChain) queuePost(task);
  }
}

/**
 * The notch, after the settings window downloaded or removed pairs (or closed in the middle): reads the status, and closes the
 * worker only when a pair it loaded is gone, so a translation running here is not cut short by a download.
 */
export function syncOfflineStatus() {
  if (!isNative) return;
  void invoke<OfflineStatus>("translate_status").then((s) => {
    offlineStatus.set(s);
    if (lostPair(inWorker, s.pairs)) closeWorker();
  }, () => {});
}

const file = (pair: string | null, kind: string) => invoke<ArrayBuffer>("translate_file", { pair, kind });

function queuePost(task: Task) {
  task.inChain = true;
  posting = posting.then(() => post(task)).catch(() => {});
}

/** Load what the worker still needs and post the task, unless it was cancelled or dropped meanwhile. */
async function post(task: Task) {
  task.inChain = false;
  try {
    for (;;) {
      if (task.dead) return;
      // Cancelled while its files loaded, or before they did: never queued behind the running task.
      if (task.signal?.aborted) return settle(task, () => task.reject(new Error("aborted")));
      const current = worker;
      const fresh = !current;
      const wasm = fresh ? await file(null, "engine") : null;
      const models = await Promise.all(
        task.pairs.map(async ([from, to]) => {
          const key = `${from}-${to}`;
          if (!fresh && inWorker.has(key)) return { from, to };
          const split = offlineStatus.get().pairs.find(([p]) => p === key)?.[2] ?? false;
          const kinds = ["model", "lex", ...(split ? ["srcvocab", "trgvocab"] : ["vocab"])];
          const files = await Promise.all(kinds.map((kind) => file(key, kind)));
          return { from, to, ...Object.fromEntries(kinds.map((kind, i) => [kind, files[i]])) };
        }),
      );
      // The worker died while the files loaded (its head timed out): what was read for it — no
      // engine, models it already had — is not what the new worker needs, so read again for that one.
      if (worker !== current) continue;
      if (task.dead) return;
      if (task.signal?.aborted) return settle(task, () => task.reject(new Error("aborted")));
      if (!worker) {
        const created = new Worker("/translate/worker.js");
        worker = created;
        created.onmessage = ({ data }: MessageEvent<{ id: number; lines?: string[]; error?: string }>) => {
          if (worker !== created) return;
          const done = waiting.get(data.id);
          if (done) settle(done, () => (data.lines ? done.resolve(data.lines) : done.reject(new Error(data.error ?? "failed"))));
        };
        created.onerror = () => {
          if (worker === created) closeWorker();
        };
      }
      for (const [from, to] of task.pairs) inWorker.add(`${from}-${to}`);
      task.posted = true;
      task.postedSeq = nextPostedSeq++;
      window.clearTimeout(idle);
      const transfer = [wasm, ...models.flatMap((m) => Object.values(m))].filter((b): b is ArrayBuffer => b instanceof ArrayBuffer);
      worker.postMessage({ id: task.id, wasm, models, lines: task.lines }, transfer);
      armWatchdog();
      return;
    }
  } catch (e) {
    settle(task, () => task.reject(e instanceof Error ? e : new Error(String(e))));
  }
}

/**
 * The lines translated along `pairs` (one model, or two through English). With a `signal`, a
 * translation cancelled before it reaches the worker's queue is never queued; one already posted
 * runs to its answer or the watchdog, as the worker takes no signal. Callers without one (the
 * lyrics) are unaffected.
 */
export async function translateOffline(pairs: [string, string][], lines: string[], signal?: AbortSignal): Promise<string[]> {
  if (signal?.aborted) throw new Error("aborted");
  if (!isNative) return (await import("../../dev/translate-sample")).translateSample(pairs, lines);
  window.clearTimeout(idle);
  // A song in another language starts a new worker, unless a translation still waits on this one: closing it would drop that answer.
  if (worker && waiting.size === 0 && lacksPair(inWorker, pairs)) closeWorker();
  let resolveTask!: (lines: string[]) => void;
  let rejectTask!: (e: Error) => void;
  const result = new Promise<string[]>((resolve, reject) => {
    resolveTask = resolve;
    rejectTask = reject;
  });
  const task: Task = { id: nextId++, pairs, lines, signal, retries: 0, posted: false, postedSeq: 0, inChain: false, dead: false, resolve: resolveTask, reject: rejectTask };
  waiting.set(task.id, task);
  queuePost(task);
  return result;
}
