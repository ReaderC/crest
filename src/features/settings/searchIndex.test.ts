// The settings search's hidden copy of the pages, which comes and goes with the field: what it asks for, and what it leaves to the page
// on screen. Node runs neither JSX nor what these components import, so Vite compiles them and the hook gives them fakes instead, as in
// notch/glass/live.test.ts: this file's, and something hollow for every other name. Each component is drawn alone, by this file's React.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformWithOxc } from "vite";
import { SearchedContext, SearchIndexContext } from "./searchIndex.ts";

const compiled = new Map<string, string>();
for (const file of ["./SettingsView.tsx", "../notices/NoticesSettings.tsx", "../pomelo/PomeloSettings.tsx", "../files/LicenseRows.tsx", "../cloudflare/CloudflareSettings.tsx"]) {
  const url = new URL(file, import.meta.url);
  compiled.set(url.href, (await transformWithOxc(readFileSync(url, "utf8"), file, { jsx: { runtime: "automatic" } })).code);
}
/** What they run as it is, named without the ".ts" node needs. */
const REAL = ["./shell", "./search", "./searchIndex", "../settings/searchIndex"];
registerHooks({
  resolve(specifier, context, nextResolve) {
    const code = compiled.get(context.parentURL ?? "");
    if (!code || specifier === "react/jsx-runtime") return nextResolve(specifier, context);
    if (REAL.includes(specifier)) return nextResolve(`${specifier}.ts`, context);
    const names = [...code.matchAll(/^import \{(.*)\} from "(.*)";$/gm)].flatMap((line) => (line[2] === specifier ? line[1] : []));
    return { url: `data:text/javascript,${encodeURIComponent(`export const {${names}} = globalThis.fakes`)}`, shortCircuit: true };
  },
  load: (url, context, nextLoad) => (compiled.has(url) ? { format: "module", source: compiled.get(url)!, shortCircuit: true } : nextLoad(url, context)),
});

// ---------- As much of React as they use ----------

type Cell = { value?: any; set?: (next: any) => void; deps?: unknown[]; stop?: (() => void) | void };
type Contexts = Map<unknown, unknown>;
/** The component being drawn, and which of its hooks comes next. */
let me: { cells: Cell[]; effects: (() => void)[]; stale: boolean; contexts: Contexts }, at = 0;
const cell = () => (me.cells[at++] ??= {});
const changed = (c: Cell, deps?: unknown[]) => {
  const was = c.deps;
  c.deps = deps;
  return !was || !deps || deps.some((d, i) => !Object.is(d, was[i]));
};
const useEffect = (run: () => void | (() => void), deps?: unknown[]) => {
  const c = cell();
  if (!changed(c, deps)) return;
  me.effects.push(() => {
    c.stop?.();
    c.stop = run();
  });
};
const react = {
  useEffect,
  useLayoutEffect: useEffect,
  useState(first?: unknown) {
    const own = me, c = cell();
    if (!c.set) {
      c.value = first instanceof Function ? first() : first;
      c.set = (next) => {
        const value = next instanceof Function ? next(c.value) : next;
        if (Object.is(value, c.value)) return;
        c.value = value;
        own.stale = true;
      };
    }
    return [c.value, c.set];
  },
  useRef: (first: unknown) => (cell().value ??= { current: first }),
  useMemo(make: () => unknown, deps: unknown[]) {
    const c = cell();
    if (changed(c, deps)) c.value = make();
    return c.value;
  },
  useContext: (context: { _currentValue: unknown }) => (me.contexts.has(context) ? me.contexts.get(context) : context._currentValue),
  useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
  useDeferredValue: (value: unknown) => value,
  startTransition: (run: () => void) => run(),
  memo: (component: unknown) => component,
};

/** What a component drew, each with its place in the tree: React keeps an element's node only while that stays the same. */
interface Drawn { type: unknown; props: any; place: string }
function elements(node: any, place = ""): Drawn[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => elements(n, `${place}.${i}`));
  if (!node?.props) return [];
  const own = `${place}/${typeof node.type === "string" ? node.type : ""}`;
  return [{ type: node.type, props: node.props, place: own }, ...elements(node.props.children, own)];
}

/** Puts a component on the page. Each draw goes on until its state has settled, as React's does. */
function mount(component: (props: any) => unknown, props: object = {}, contexts: Contexts = new Map()) {
  let nodes = new Map<string, unknown>();
  const own = {
    cells: [] as Cell[], effects: [] as (() => void)[], stale: false, contexts, drawn: [] as Drawn[],
    draw() {
      do {
        [me, at, own.stale] = [own, 0, false];
        own.drawn = elements(component(props));
        const before = nodes, refs = own.drawn.filter((e) => e.props.ref);
        nodes = new Map(refs.map((e) => [e.place, before.get(e.place) ?? { getBoundingClientRect: () => ({ width }), querySelectorAll: () => [] }]));
        for (const e of refs) e.props.ref.current = nodes.get(e.place);
        // A node taken away leaves the focus to nobody, and tells nobody.
        if (![...nodes.values()].includes(document.activeElement)) Object.assign(document, { activeElement: null });
        for (const e of refs) if (e.props.autoFocus && !before.has(e.place)) focus(e.props);
        own.effects.splice(0).forEach((run) => run());
      } while (own.stale);
      return own;
    },
    unmount: () => own.cells.forEach((c) => c.stop?.()),
  };
  return own.draw();
}
function focus(field: Drawn["props"]) {
  Object.assign(document, { activeElement: field.ref.current });
  field.onFocus?.();
}

// ---------- What they import, and the page ----------

/** Any property or call of it is itself. */
const hollow: any = new Proxy(() => hollow, { get: (_, key) => (key === Symbol.toPrimitive ? () => "" : hollow) });
const createStore = (value: any) => ({ get: () => value, use: () => value, subscribe() {}, set: (next: any) => void (value = next instanceof Function ? next(value) : next) });
const design = createStore("crest");
/** What was asked of the notch, the engine and Cloudflare. */
let asked: string[] = [];
const ask = (what: string, answer?: unknown) => async () => (asked.push(what), answer);
let width = 820, resize = (_: { contentRect: { width: number } }[]) => {};
const fakes: Record<string, unknown> = {
  ...react, createStore, design,
  t: (key: string) => key,
  nav: createStore({ section: null }), settingsQuery: createStore(null), language: createStore("de"), engine: createStore(null), schema: createStore(null),
  settings: createStore({ themes: { contours: false }, cloudflare: { zone: "" }, notices: { enabled: true } }),
  pomeloOffered: false, noWinApis: false, isMac: false, useTaskbarShown: () => false, useIconColors: () => false, useReducedMotion: () => false,
  refreshStatus: ask("notices"), reloadPomeloValues: ask("values"), fetchCloudflareZones: ask("zones", []), filesEngine: { license: ask("license"), linkKey: async () => null },
};
Object.assign(globalThis, {
  fakes: new Proxy(fakes, { get: (_, name: string) => (name in fakes ? fakes[name] : hollow) }),
  // As a browser's, it keeps one of two equal listeners.
  window: new EventTarget(),
  document: { activeElement: null },
  cancelAnimationFrame() {},
  MutationObserver: class { observe() {} disconnect() {} },
  ResizeObserver: class { constructor(resized: typeof resize) { resize = resized; } observe() {} disconnect() {} },
});

const { NoticeSwitches } = await import("../notices/NoticesSettings.tsx");
const { PomeloSchemaPage } = await import("../pomelo/PomeloSettings.tsx");
const { LicenseRows } = await import("../files/LicenseRows.tsx");
const { CloudflareSettings } = await import("../cloudflare/CloudflareSettings.tsx");
const { SettingsView } = await import("./SettingsView.tsx");

/** The window comes back to the front: what is asked then. */
function back() {
  asked = [];
  window.dispatchEvent(new Event("focus"));
  return asked;
}
/** Around the hidden copy, with a text in the field or none. */
const hidden = (searched: boolean): Contexts => new Map<unknown, unknown>([[SearchIndexContext, true], [SearchedContext, searched]]);

test("a page on screen reads again when its window comes back, also after the search's copy of it has come and gone", () => {
  const notices = mount(NoticeSwitches);
  mount(NoticeSwitches, {}, hidden(false)).unmount();
  assert.deepEqual(back(), ["notices"]);
  notices.unmount();

  const wheel = mount(PomeloSchemaPage, { id: "wheel" });
  const copies = ["wheel", "files", "look"].map((id) => mount(PomeloSchemaPage, { id }, hidden(false)));
  copies.forEach((copy) => copy.unmount());
  assert.deepEqual(back(), ["values"]);
  // Another page opened from it is there before it has faded out.
  const files = mount(PomeloSchemaPage, { id: "files" });
  wheel.unmount();
  assert.deepEqual(back(), ["values"]);
  files.unmount();
  assert.deepEqual(back(), []);
});

test("with results on screen the copies read again in the page's place, Pomelo's pages once for all, as each read starts the engine", () => {
  const copies = [mount(NoticeSwitches, {}, hidden(true)), ...["wheel", "files", "look"].map((id) => mount(PomeloSchemaPage, { id }, hidden(true)))];
  assert.deepEqual(back(), ["notices", "values"]);
  copies.forEach((copy) => copy.unmount());
  assert.deepEqual(back(), []);
});

test("the copy starts the engine for the licence and asks Cloudflare for the zones once for each search, not for a field with nothing typed", () => {
  const asks = (component: (props: any) => unknown, what: string) => {
    asked = [];
    mount(component, { installed: true }).unmount();
    assert.deepEqual(asked, [what], "a page on screen asks as it opens");

    asked = [];
    const copy = mount(component, { installed: true }, hidden(false));
    const type = (searched: boolean) => {
      copy.contexts.set(SearchedContext, searched);
      copy.draw();
      return asked.length;
    };
    assert.equal(asked.length, 0);
    assert.equal(type(true), 1);
    assert.equal(type(true), 1);
    assert.equal(type(false), 1);
    assert.equal(type(true), 2);
    copy.unmount();
  };
  asks(LicenseRows, "license");
  asks(CloudflareSettings, "zones");
});

/** The settings without their pages: the search's field, its index, and what is on screen. */
function openSettings() {
  const view = mount(SettingsView, { chrome: {} });
  const find = (is: (e: Drawn) => unknown) => view.drawn.find(is);
  const field = () => find((e) => e.type === "input")!.props;
  return {
    view, field,
    type(value: string) {
      field().onChange({ target: { value } });
      view.draw();
    },
    openSearch() {
      find((e) => e.type === "button" && e.props["aria-label"] === "Suchen")!.props.onClick();
      view.draw();
    },
    index: () => find((e) => e.props.onRows),
    searched: () => find((e) => e.type === SearchedContext)?.props.value,
    results: () => !!find((e) => e.props.hits),
    /** Mounts the index, which reads its rows. */
    readIndex() {
      const { type, props } = find((e) => e.props.onRows)!;
      const index = mount(type as () => unknown, props);
      view.draw();
      return index;
    },
  };
}

test("the index is there while the field has a text, not for focus alone or an empty search left open as the window's shape changes", () => {
  design.set("material");
  width = 540;
  const s = openSettings();
  assert.ok(!s.index());
  s.openSearch();
  assert.ok(!s.index(), "the opened field takes the focus, but focus alone builds no index");
  assert.equal(s.searched(), undefined);

  // The rail gives way to the list, whose field is another one.
  resize([{ contentRect: { width: 820 } }]);
  s.view.draw();
  assert.ok(!s.index());

  s.type("dunkel");
  assert.ok(s.index(), "a text sent by the bar's search needs no focus");
  assert.equal(s.searched(), true);
  s.view.unmount();
});

test("results stay on screen while a new style mounts the index anew, and the rows go with the index", () => {
  design.set("crest");
  width = 820;
  const s = openSettings();
  s.type("dunkel");
  const index = s.readIndex(), place = s.index()!.place;
  assert.ok(s.results());

  design.set("material");
  s.view.draw();
  assert.notEqual(s.index()!.place, place);
  index.unmount();
  s.view.draw();
  assert.ok(s.results(), "with the rows read before");
  const anew = s.readIndex();
  assert.ok(s.results());

  // Emptied and left: the next search waits on the page until its own index has been read.
  s.field().onBlur({ currentTarget: { value: "" } });
  s.type("");
  assert.ok(!s.index());
  anew.unmount();
  s.type("dunkel");
  assert.ok(!s.results());
  s.readIndex();
  assert.ok(s.results());
  s.view.unmount();
});
