// Widget plugins: the manifest as Rust checked it, and the checks on every message a plugin page sends (docs/plugins.md). Pure.

import type { ResolvedTheme } from "../themes/themes.ts";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  /** One of ICON_NAMES. */
  icon: string;
  entry: string;
  size: { w: number; h: number };
  permissions: Permissions;
}

/** `part`: a short text in the closed row and on the bar. */
export interface Permissions { network: string[]; storage: boolean; notices: boolean; part: boolean }

/** What `next` asks for and the installed version did not (null: none installed), so the confirmation can say "new" beside it. */
export function addedPermissions(next: Permissions, had: Permissions | null): (keyof Permissions)[] {
  if (!had) return [];
  return (["network", "storage", "notices", "part"] as const).filter((k) => (k === "network" ? next.network.some((d) => !had.network.includes(d)) : next[k] && !had[k]));
}

/** The API version a page talks (`crest: 1` in every message). */
export const API = 1;
/** Where the notch webview loads plugin pages from (src-tauri/src/plugins.rs; also frame-src in tauri.conf.json). */
export const PLUGIN_ORIGIN = "http://crestplugin.localhost";
export const pageUrl = (m: PluginManifest) => `${PLUGIN_ORIGIN}/${m.id}/${m.entry}`;

/** Plugins are tools with this prefix in the tool list. */
export const toolId = (id: string) => `plugin:${id}`;
export const pluginOf = (tool: string): string | null => (tool.startsWith("plugin:") ? tool.slice(7) : null);

/** Icons a plugin or a crest-notify part may name (the same list as ICONS in src-tauri/src/notify_wire.rs). */
export const ICON_NAMES = [
  "puzzle", "star", "heart", "bell", "clock", "timer", "calendar", "cloud", "sun", "moon", "chart", "code", "terminal", "music", "book",
  "quote", "globe", "rocket", "lightning", "check", "warning", "flag", "fire", "coffee", "game", "build", "bug", "branch", "download",
  "upload", "cpu", "battery", "wifi", "money", "cart", "mail", "chat", "user", "home", "leaf", "waves",
] as const;
export type IconName = (typeof ICON_NAMES)[number];

/** The theme tokens a page gets: Crest's colour variables by their short name, then Material's roles, which both styles fill. */
export const THEME_TOKENS = [
  "accent", "label", "label-2", "label-3", "label-4", "fill-1", "fill-2", "fill-3", "separator", "elevated", "notch", "link", "green", "orange", "red", "yellow",
  "primary", "on-primary", "primary-container", "on-primary-container", "secondary", "secondary-container", "on-secondary-container",
  "tertiary", "tertiary-container", "on-tertiary-container", "surface-container", "outline",
];

/**
 * The variables those tokens are read from, all set on an element of their own (PluginView.tsx): <html> blends its colours for 500 ms
 * after a change (themes.css) and never has the theme's --accent. --color-accent once more, since a child inherits it resolved.
 */
export const pageVars = ({ vars, roles }: Pick<ResolvedTheme, "vars" | "roles">): Record<string, string> => ({ ...vars, ...roles, "--accent": vars["--theme-accent"], "--color-accent": "var(--accent)" });

/** The open panel's size bounds for a plugin, header and dock included (as in the manifest check). */
export const SIZE = { minW: 320, maxW: 740, minH: 160, maxH: 540 } as const;

export function clampSize(w: number, h: number): { w: number; h: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  return { w: clamp(w, SIZE.minW, SIZE.maxW), h: clamp(h, SIZE.minH, SIZE.maxH) };
}

export type ReqId = number | string;

export type PluginRequest =
  | { type: "hello" }
  | { type: "theme" }
  | { type: "storage.keys" }
  | { type: "storage.get"; key: string }
  | { type: "storage.remove"; key: string }
  | { type: "storage.set"; key: string; value: unknown }
  | { type: "fetch"; url: string; method?: string; headers?: Record<string, string>; body?: string }
  | { type: "notify"; title: string; body?: string }
  | { type: "part"; entries: unknown[] }
  | { type: "resize"; w: number; h: number };

/** `ignore`: not a Crest message, or one without an id to answer; `error`: answered with the code. */
export type Parsed = { kind: "ignore" } | { kind: "error"; id: ReqId; error: string } | { kind: "ok"; id: ReqId; req: PluginRequest };

const MAX_VALUE = 32 * 1024;
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const str = (max: number, min = 0) => (v: unknown) => typeof v === "string" && v.length >= min && v.length <= max;
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const key = str(128, 1);
const json = (v: unknown) => {
  try {
    const s = JSON.stringify(v);
    return s !== undefined && s.length <= MAX_VALUE;
  } catch {
    return false;
  }
};
const headers = (v: unknown) => isPlain(v) && Object.keys(v).length <= 16 && Object.values(v).every(str(2048));
const method = (v: unknown) => typeof v === "string" && METHODS.includes(v);

type Check = (v: unknown) => boolean;
/** Fields, each with its check and whether it must be there. Any other field refuses the whole. */
type Spec = Record<string, [Check, boolean]>;
const fits = (o: Record<string, unknown>, spec: Spec) =>
  Object.keys(o).every((k) => Object.hasOwn(spec, k)) && Object.entries(spec).every(([k, [check, required]]) => (o[k] === undefined ? !required : check(o[k])));
/** The fields per type; the entries of `part` are checked by partEntries, which knows the time. */
const SPEC: Record<PluginRequest["type"], Spec> = {
  hello: {},
  theme: {},
  "storage.keys": {},
  "storage.get": { key: [key, true] },
  "storage.remove": { key: [key, true] },
  "storage.set": { key: [key, true], value: [json, true] },
  fetch: { url: [str(2048, 1), true], method: [method, false], headers: [headers, false], body: [str(64 * 1024), false] },
  notify: { title: [str(80, 1), true], body: [str(300), false] },
  part: { entries: [Array.isArray, true] },
  resize: { w: [finite, true], h: [finite, true] },
};

/** Checks one message from a plugin page. The caller has already checked it came from that plugin's frame. */
export function parseRequest(data: unknown): Parsed {
  if (!isPlain(data) || data.crest !== API) return { kind: "ignore" };
  const { crest: _api, id, type, ...rest } = data;
  const idOk = (typeof id === "number" && Number.isSafeInteger(id) && id >= 0) || (typeof id === "string" && id.length > 0 && id.length <= 64);
  if (!idOk) return { kind: "ignore" };
  if (typeof type !== "string" || !Object.hasOwn(SPEC, type)) return { kind: "error", id, error: "unknown-type" };
  if (!fits(rest, SPEC[type as PluginRequest["type"]])) return { kind: "error", id, error: "bad-field" };
  const req = { type, ...rest } as PluginRequest;
  // Only plain JSON is stored, whatever structured clone carried.
  if (req.type === "storage.set") req.value = JSON.parse(JSON.stringify(req.value));
  return { kind: "ok", id, req };
}

/** Whether the manifest grants what the request needs. */
export function permitted(req: PluginRequest, m: PluginManifest): boolean {
  if (req.type.startsWith("storage.")) return m.permissions.storage;
  if (req.type === "fetch") return m.permissions.network.length > 0;
  if (req.type === "notify") return m.permissions.notices;
  if (req.type === "part") return m.permissions.part;
  return true;
}

/** One line for the closed row and the bar, from `crest.part`: it shows until `until`, in milliseconds since 1970. */
export interface PartEntry { text: string | null; progress: number | null; until: number }

/** Entries in one `crest.part`, the length of a text (as MAX_PART_TEXT in src-tauri/src/notify_wire.rs) and how far ahead one may end. */
export const PART_ENTRIES = 64;
export const PART_TEXT = 48;
const PART_AHEAD_MS = 14 * 24 * 60 * 60_000;
const ENTRY: Spec = { text: [str(PART_TEXT), false], progress: [(v) => finite(v) && (v as number) >= 0 && (v as number) <= 100, false], until: [finite, true] };

/** The entries as Crest keeps them, or null when one is wrong: over already, too far ahead, out of order or with nothing to show. */
export function partEntries(entries: unknown[], now: number): PartEntry[] | null {
  if (entries.length > PART_ENTRIES) return null;
  const out: PartEntry[] = [];
  for (const e of entries) {
    if (!isPlain(e) || !fits(e, ENTRY)) return null;
    const { text = "", progress = null, until } = e as { text?: string; progress?: number; until: number };
    const entry = { text: plainText(text) || null, progress, until };
    if (entry.text === null && progress === null) return null;
    if (until <= now || until > now + PART_AHEAD_MS || until < (out.at(-1)?.until ?? 0)) return null;
    out.push(entry);
  }
  return out;
}

/** Notices and `crest.part` calls a plugin may make in NOTICE_WINDOW_MS. `times` is the plugin's own list. */
export const NOTICE_MAX = 3;
export const PART_MAX = 10;
export const NOTICE_WINDOW_MS = 60_000;
export function allowNotice(times: number[], now: number, max = NOTICE_MAX): boolean {
  while (times.length && now - times[0] >= NOTICE_WINDOW_MS) times.shift();
  if (times.length >= max) return false;
  times.push(now);
  return true;
}

/** Text from a plugin shown in Crest: no control characters or direction overrides. */
export const plainText = (s: string) => s.replace(/[\p{Cc}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu, " ").replace(/\s+/g, " ").trim();
