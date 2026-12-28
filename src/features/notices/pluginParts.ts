// What plugins show in the closed row and on the bar with `crest.part`: of each plugin's entries, the one that counts now. Pure.

import { toolId, type PartEntry, type PluginManifest } from "../plugins/model.ts";
import { MAX_SCRIPT_PARTS, type ScriptPart } from "./scriptParts.ts";

/** Each plugin's entries by its id, in order of `until` (model.ts partEntries). */
export type PluginParts = Record<string, PartEntry[]>;

/** After one `crest.part`: its entries take the place of all the plugin gave before, and none takes its line away. */
export function withPart(saved: PluginParts, id: string, entries: PartEntry[]): PluginParts {
  const { [id]: _old, ...rest } = saved;
  return entries.length ? { ...rest, [id]: entries } : rest;
}

/** Without what a removed plugin gave, which goes with its data, and one that an update left without the permission. */
export const keepParts = (saved: PluginParts, installed: PluginManifest[]): PluginParts =>
  Object.fromEntries(Object.entries(saved).filter(([id]) => installed.some((m) => m.id === id && m.permissions.part)));

/** The plugins that may show a part: on and with the permission, in the tools' order. */
export const partPlugins = (installed: PluginManifest[], tools: { id: string; enabled: boolean }[]): PluginManifest[] =>
  tools.flatMap((tool) => (tool.enabled && installed.find((m) => m.permissions.part && toolId(m.id) === tool.id)) || []);

/** The names of the installed plugins with the permission, on or off. With none ("") the settings offer neither the part nor its widget. */
export const partNames = (installed: PluginManifest[]) => installed.filter((m) => m.permissions.part).map((m) => m.name).join(", ");

/**
 * The parts at `now`, drawn like the ones scripts set: the first entry not over yet of each plugin that may show one, at most four
 * plugins. The next change is their nextExpiry (scriptParts.ts).
 */
export const pluginPartsNow = (saved: PluginParts, installed: PluginManifest[], tools: { id: string; enabled: boolean }[], now: number): ScriptPart[] =>
  partPlugins(installed, tools)
    .flatMap((m) => {
      const list: unknown = saved[m.id];
      // Not always a list: a plugin may be called "constructor".
      const e = Array.isArray(list) ? (list as PartEntry[]).find((x) => x.until > now) : undefined;
      return e ? [{ id: m.id, source: m.name, text: e.text, icon: m.icon, progress: e.progress, open: toolId(m.id), expires: e.until, at: 0 }] : [];
    })
    .slice(0, MAX_SCRIPT_PARTS);
