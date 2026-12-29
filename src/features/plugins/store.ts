import { useEffect, useReducer } from "react";
import { askNotch } from "../../lib/tauriTransport";
import { isNotchWindow } from "../../lib/windowKind";
import { createStore } from "../../lib/store";
import { holdOpen } from "../../notch/useNotchState";
import { pluginApi, type StagedPlugin } from "../../platform/services";
import { settings, updateSettings } from "../../settings/store";
import { keepParts, pluginPartsNow, type PluginParts } from "../notices/pluginParts";
import { nextExpiry, type ScriptPart } from "../notices/scriptParts";
import { usePresenting } from "../privacy/store";
import { toolId, type PluginManifest } from "./model";

/*
 * Installed plugins, as Rust read them from disk. Each is a tool `plugin:<id>` in the tool list, so the tool bar and
 * its order work as for any tool; installing switches it on, removing takes it out of the list.
 */
export const plugins = createStore<PluginManifest[]>([]);

/** What plugins gave with `crest.part`. Saved, so the closed row and the bar show it again after a restart without a page running. */
export const pluginParts = createStore<PluginParts>({}, { persist: "plugin-parts" });

/** What plugins show in the closed row or on the bar now, while `on`; nothing while presenting, since Crest cannot tell what they write. */
export function usePluginParts(on: boolean): ScriptPart[] {
  const saved = pluginParts.use(), installed = plugins.use(), tools = settings.use((s) => s.tools), presenting = usePresenting();
  const [tick, again] = useReducer((n: number) => n + 1, 0);
  const parts = on && !presenting ? pluginPartsNow(saved, installed, tools, Date.now()) : [];
  const at = nextExpiry(parts);
  useEffect(() => {
    if (at === null) return;
    // To the next end, at most a minute at a time for standby and clock changes, like the calendar's part.
    const id = window.setTimeout(again, Math.min(60_000, at - Date.now()) + 20);
    return () => window.clearTimeout(id);
  }, [at, tick]);
  return parts;
}

/** The install in progress: picking, reading, waiting for the user's yes (with what was staged), or the last error code. */
export const install = createStore<{ phase: "idle" | "busy" | "confirm"; staged: StagedPlugin | null; error: string | null }>({ phase: "idle", staged: null, error: null });

export async function refreshPlugins() {
  // The notch reads the plugins and syncs their tools into the settings, so one window writes them.
  if (!isNotchWindow) return askNotch({ kind: "refresh", what: "plugins" });
  // A failed read is not "no plugins": syncing on it would drop every plugin tool and add them back switched off.
  const list = await pluginApi.list().catch(() => null);
  if (!list) return;
  plugins.set(list);
  pluginParts.set((saved) => keepParts(saved, list));
  const ids = new Set(list.map((m) => toolId(m.id)));
  const tools = settings.get().tools;
  const stale = tools.some((x) => x.id.startsWith("plugin:") && !ids.has(x.id));
  const missing = [...ids].filter((id) => !tools.some((x) => x.id === id));
  if (!stale && !missing.length) return;
  updateSettings((cur) => ({
    tools: [...cur.tools.filter((x) => !x.id.startsWith("plugin:") || ids.has(x.id)), ...missing.map((id) => ({ id, enabled: false }))],
  }));
}

/** Picks a folder or .zip and stages it; the settings then show its manifest and permissions for a yes or no. */
export async function pickPlugin(zip: boolean) {
  if (install.get().phase !== "idle") return;
  install.set({ phase: "busy", staged: null, error: null });
  // The picker takes the pointer off the notch; it stays open meanwhile.
  holdOpen(true);
  try {
    const path = await pluginApi.pick(zip);
    if (!path) return install.set({ phase: "idle", staged: null, error: null });
    install.set({ phase: "confirm", staged: await pluginApi.stage(path), error: null });
  } catch (e) {
    install.set({ phase: "idle", staged: null, error: String(e) });
  } finally {
    holdOpen(false);
  }
}

export async function confirmInstall() {
  const staged = install.get().staged;
  if (!staged) return;
  install.set({ phase: "busy", staged: null, error: null });
  try {
    const m = await pluginApi.commit(staged.token);
    await refreshPlugins();
    // An update keeps the on/off choice.
    if (!staged.replaces) setPluginEnabled(m.id, true);
    install.set({ phase: "idle", staged: null, error: null });
  } catch (e) {
    const error = String(e);
    // The staged copy is kept when the installed one is busy, so the confirmation stays open.
    install.set(error === "in-use" ? { phase: "confirm", staged, error } : { phase: "idle", staged: null, error });
  }
}

export function cancelInstall() {
  const staged = install.get().staged;
  if (staged) void pluginApi.discard(staged.token);
  install.set({ phase: "idle", staged: null, error: null });
}

export function setPluginEnabled(id: string, enabled: boolean) {
  const tool = toolId(id);
  updateSettings((cur) => ({
    tools: cur.tools.some((x) => x.id === tool) ? cur.tools.map((x) => (x.id === tool ? { ...x, enabled } : x)) : [...cur.tools, { id: tool, enabled }],
  }));
}

/** Removes the plugin's files and its storage. */
export async function removePlugin(id: string) {
  try {
    await pluginApi.remove(id);
    install.set((s) => ({ ...s, error: null }));
  } catch (e) {
    install.set((s) => ({ ...s, error: String(e) }));
  }
  await refreshPlugins();
}

export function startPlugins() {
  void refreshPlugins();
}
