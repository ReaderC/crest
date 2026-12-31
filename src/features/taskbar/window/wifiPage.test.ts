// WifiPage.tsx in a fake page, its reads answered in the order each test sets: which list shows when, what reads again and when, and
// how long the refresh icon spins. Node runs neither JSX nor what the page imports, so Vite compiles it and the hook hands it this file's fakes instead, as in
// notch/glass/live.test.ts; its rules (quickPages.ts) are the real ones.

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformWithOxc } from "vite";
import type { SwitchJob } from "../../overview/QuickControls";
import type { WifiList, WifiNetwork } from "../quickPages.ts";

const PAGE = new URL("./WifiPage.tsx", import.meta.url);
const { code } = await transformWithOxc(readFileSync(PAGE, "utf8"), "WifiPage.tsx", { jsx: { runtime: "automatic" } });
/** What the page runs as it is, named without the ".ts" node needs. */
const REAL = ["../quickPages", "../panelModel", "../statusModel"];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL?.startsWith(PAGE.href) || specifier === "react/jsx-runtime") return nextResolve(specifier, context);
    return REAL.includes(specifier) ? nextResolve(`${specifier}.ts`, context) : { url: import.meta.url, shortCircuit: true };
  },
  load: (url, context, nextLoad) => (url.startsWith(PAGE.href) ? { format: "module", source: code, shortCircuit: true } : nextLoad(url, context)),
});

// ---------- What WifiPage.tsx imports ----------

/** The open page's state in the order of its hooks, as React keeps it, whether one changed since its draw, and the effects that draw is due. */
let hooks: unknown[] = [], at = 0, changed = false, effects: (() => void)[] = [];
/** The open page's effects that have run, with what ends each. */
let running: { deps: unknown[]; end?: void | (() => void) }[] = [];
export function useState<T>(first: T | (() => T)) {
  const own = hooks, i = at++;
  if (!(i in own)) own[i] = first instanceof Function ? first() : first;
  return [own[i] as T, (next: T) => { changed ||= own === hooks && own[i] !== next; own[i] = next; }] as const;
}
export function useEffect(run: () => void | (() => void), deps: unknown[]) {
  const i = at++, was = running[i];
  if (was?.deps.every((d, k) => d === deps[k])) return;
  running[i] = { deps };
  effects.push(() => { was?.end?.(); running[i].end = run(); });
}
export const t = (key: string) => key;
export const ArrowClockwise = "svg", LockSimple = "svg", NetGlyph = "svg", RadioSwitch = "button", QuickPageFrame = "div";
export const panel = { get: () => null }, panelHeld = { get: () => false, set() {}, use: () => false };
export const away = () => {};
/** The page's timers stand still until a test moves them on. */
mock.timers.enable({ apis: ["setTimeout"] });
Object.assign(globalThis, { window: globalThis });
/** What the page asked of Rust and has no answer to yet, the oldest first; a word is a refusal. */
let asked: Record<"scan" | "read" | "connect", ((answer?: WifiList | string) => void)[]>;
const ask = (what: keyof typeof asked) => new Promise((answer, refuse) => asked[what].push((a) => (typeof a === "string" ? refuse(a) : answer(a))));
export const taskbar = { wifiScan: (scan: boolean) => ask(scan ? "scan" : "read"), wifiConnect: () => ask("connect") };

// ---------- The page ----------

interface Drawn { type: unknown; props: { children?: unknown; actions?: unknown; className?: string; disabled?: boolean; "aria-label"?: string; note?: string | null; n?: WifiNetwork; busy?: object | null; onClick?: () => void } }
let wifi: typeof import("./WifiPage"), starts = 0, drawn: Drawn[] = [];
/** Crest just started: a new copy of the page's code, which has read nothing yet. */
async function start() {
  asked = { scan: [], read: [], connect: [] };
  wifi = (await import(`./WifiPage.tsx?start=${++starts}`)) as typeof wifi;
}
const elements = (node: unknown): Drawn[] =>
  Array.isArray(node) ? node.flatMap(elements) : node instanceof Object ? [node as Drawn, ...elements((node as Drawn).props.actions), ...elements((node as Drawn).props.children)] : [];
/** Draws the page until its state rests: its networks, the one in use with a *, or the line it shows in their place. */
function draw(): string[] {
  do {
    changed = false;
    at = 0;
    drawn = elements(wifi.WifiPage({ on: true, job: {} as SwitchJob }));
    effects.splice(0).forEach((run) => run());
  } while (changed);
  const rows = drawn.flatMap((e) => e.props.n ?? []);
  return rows.length ? rows.map((n) => n.ssid + (n.connected ? "*" : "")) : drawn.filter((e) => e.type === "p").map((e) => String(e.props.children));
}
function close() {
  running.forEach((e) => e?.end?.());
  running = [];
  hooks = [];
}
/** Opens the page again: what its first frame shows. */
function open(): string[] {
  close();
  return draw();
}
/** Rust answers the oldest `what`. */
async function answer(what: keyof typeof asked, list?: WifiList | string) {
  asked[what].shift()!(list);
  await new Promise((done) => setImmediate(done));
}
/** Rust answers the oldest `what`: what the page shows then. */
async function land(what: keyof typeof asked, list?: WifiList | string): Promise<string[]> {
  await answer(what, list);
  return draw();
}
const list = (...names: string[]): WifiList => ({
  state: "allowed",
  networks: names.map((name) => ({ ssid: name.replace("*", ""), bars: 3, kind: "personal", saved: true, connected: name.endsWith("*") })),
});
const SEARCHING = ["Netzwerke werden gesucht …"];

test("while its scan runs the page lists what Windows knows, then what it finds, and scans no more for it", async () => {
  await start();
  assert.deepEqual(open(), SEARCHING);
  assert.deepEqual(await land("read", list()), SEARCHING);
  mock.timers.tick(600);
  assert.deepEqual(await land("read", list("Home*")), ["Home*"]);
  mock.timers.tick(600);
  assert.deepEqual(await land("read", list("Zoo", "Home*")), ["Home*", "Zoo"]);
  // Only the scan's own list drops a row and sets the order.
  assert.deepEqual(await land("scan", list("Home*", "Cafe")), ["Home*", "Cafe"]);
  mock.timers.tick(60_000);
  assert.deepEqual([asked.read.length, asked.scan.length], [0, 0]);
});

test("closed during its scan the page reads no more, and a read already asked changes nothing", async () => {
  await start();
  open();
  await land("read", list("Home*"));
  mock.timers.tick(600);
  close();
  await answer("read", list("Home*", "Cafe"));
  mock.timers.tick(60_000);
  assert.equal(asked.read.length, 0);
  // Its scan's list is still the next open's.
  await answer("scan", list("Home*", "Lab"));
  assert.deepEqual(open(), ["Home*", "Lab"]);
});

test("from its second open the page draws the last list at once, then what each read finds, but no read older than the scan's list", async () => {
  await start();
  open();
  await land("scan", list("Home*", "Cafe"));

  assert.deepEqual(open(), ["Home*", "Cafe"]);
  asked.read.shift(); // the first open's, which closed before its answer
  assert.deepEqual(await land("read", list("Cafe*")), ["Cafe*", "Home"]);
  assert.deepEqual(await land("scan", list("Cafe*", "Lab")), ["Cafe*", "Lab"]);

  assert.deepEqual(open(), ["Cafe*", "Lab"]);
  assert.deepEqual(await land("scan", list("Lab*")), ["Lab*"]);
  assert.deepEqual(await land("read", list("Cafe*", "Lab")), ["Lab*"]);
});

test("after a scan that found nothing, a refusal or no adapter the next open searches again, whatever may have changed since", async () => {
  for (const state of ["allowed", "denied", "none"] as const) {
    await start();
    open();
    await land("read", { state, networks: [] });
    await land("scan", { state, networks: [] });
    assert.deepEqual(open(), SEARCHING, state);
    // Access given or an adapter plugged in meanwhile: nothing scanned with it yet.
    assert.deepEqual(await land("read", list()), SEARCHING, state);
    assert.deepEqual(await land("scan", list("Home*")), ["Home*"], state);
  }
});

test("the scan started by the pointer is the next open's: joined while it runs, what Windows knew at its start already in the first frame", async () => {
  await start();
  wifi.prescanWifi();
  await answer("read", list("Home*"));
  assert.deepEqual(open(), ["Home*"]);
  assert.equal(asked.scan.length, 1);
  assert.deepEqual(await land("scan", list("Home*", "Lab")), ["Home*", "Lab"]);
  close();
  wifi.prescanWifi();
  await answer("scan", list("Home*", "Zoo"));
  assert.deepEqual(open(), ["Home*", "Zoo"]);
});

test("a network joined while the open's scan runs shows at once, the refresh icon spinning and its button off until that scan ends", async () => {
  const refresh = () => [drawn.find((e) => e.props["aria-label"] === "Aktualisieren")!.props.disabled, drawn.some((e) => e.props.className === "animate-spin")];
  await start();
  open();
  await land("read", list("Home*", "Cafe"));
  assert.deepEqual(refresh(), [true, true]);
  drawn.find((e) => e.props.n?.ssid === "Cafe")!.props.onClick!();
  await land("connect");
  assert.deepEqual(await land("read", list("Cafe*", "Home")), ["Cafe*", "Home"]);
  assert.deepEqual(refresh(), [true, true]);
  await land("scan", list("Cafe*", "Home"));
  assert.deepEqual(refresh(), [false, false]);
});

test("a connect that runs out of time says so, frees its row and shows what Windows joined meanwhile; one refused at once reads nothing", async () => {
  const click = (ssid: string) => drawn.find((e) => e.props.n?.ssid === ssid)!.props.onClick!();
  const page = () => [drawn.find((e) => e.props.note !== undefined)!.props.note, drawn.find((e) => e.props.n)!.props.busy];
  await start();
  open();
  await land("read", list("Home*", "Cafe"));
  await land("scan", list("Home*", "Cafe"));
  click("Cafe");
  await land("connect", "unavailable");
  assert.deepEqual([asked.read.length, ...page()], [0, "Netzwerk nicht erreichbar", null]);
  click("Cafe");
  await land("connect", "timeout");
  assert.deepEqual([asked.read.length, ...page()], [1, "Zeitüberschreitung", null]);
  assert.deepEqual(await land("read", list("Lab*", "Home", "Cafe")), ["Lab*", "Home", "Cafe"]);
  assert.deepEqual(page(), ["Zeitüberschreitung", null]);
});
