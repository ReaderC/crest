import { useEffect, useRef, useState } from "react";
import { PuzzlePiece } from "../../ui/iconset";
import { isNative } from "../../platform/native";
import { demo } from "../../dev/showcase-data";
import { pluginApi } from "../../platform/services";
import { requestSize, sizeOverride } from "../../notch/size";
import { design } from "../../design/design";
import { activeTheme } from "../themes/store";
import { withPart } from "../notices/pluginParts";
import { receivePluginNotice } from "../notices/store";
import { lang, t } from "../../i18n";
import { Empty } from "../../ui/controls";
import { API, PART_MAX, THEME_TOKENS, allowNotice, clampSize, pageUrl, pageVars, parseRequest, partEntries, permitted, plainText, toolId, type PluginManifest, type PluginRequest } from "./model";
import { pluginParts } from "./store";

/** The theme as a page gets it: the style, the tokens as the browser computes them, forced colours included, and the font. */
function themeTokens(): Record<string, string> {
  const el = document.createElement("div");
  for (const [name, value] of Object.entries(pageVars(activeTheme.get()))) el.style.setProperty(name, value);
  document.body.append(el);
  const style = getComputedStyle(el);
  const out: Record<string, string> = Object.fromEntries(THEME_TOKENS.map((k) => [k, style.getPropertyValue(`--color-${k}`).trim()]));
  out.font = style.fontFamily;
  out.design = design.get();
  el.remove();
  return out;
}

/** Fetches one plugin page may have running at once. */
const MAX_FETCHES = 4;

/** Answers one checked request. Errors are short codes the page gets as the message of a rejected promise. */
function handler(m: PluginManifest) {
  const notices: number[] = [], parts: number[] = [];
  let fetching = 0;
  return async (req: PluginRequest): Promise<unknown> => {
    if (!permitted(req, m)) throw "permission";
    switch (req.type) {
      case "hello":
        return { api: API, plugin: { id: m.id, name: m.name, version: m.version }, permissions: m.permissions, theme: themeTokens(), language: lang() };
      case "theme":
        return themeTokens();
      case "storage.keys":
        return pluginApi.storage(m.id, { op: "keys" });
      case "storage.get":
        return pluginApi.storage(m.id, { op: "get", key: req.key });
      case "storage.remove":
        return pluginApi.storage(m.id, { op: "remove", key: req.key });
      case "storage.set":
        return pluginApi.storage(m.id, { op: "set", key: req.key, value: req.value });
      case "fetch": {
        if (fetching >= MAX_FETCHES) throw "busy";
        fetching++;
        try {
          return await pluginApi.fetch(m.id, { url: req.url, method: req.method, headers: req.headers, body: req.body });
        } finally {
          fetching--;
        }
      }
      case "notify": {
        const title = plainText(req.title);
        if (!title) throw "bad-field";
        if (!allowNotice(notices, Date.now())) throw "rate-limited";
        receivePluginNotice({ source: "plugin", appId: toolId(m.id), appName: m.name, title, body: plainText(req.body ?? ""), at: Date.now() });
        return null;
      }
      case "part": {
        const entries = partEntries(req.entries, Date.now());
        if (!entries) throw "bad-field";
        if (!allowNotice(parts, Date.now(), PART_MAX)) throw "rate-limited";
        pluginParts.set((saved) => withPart(saved, m.id, entries));
        return null;
      }
      case "resize": {
        const size = clampSize(req.w, req.h);
        requestSize(toolId(m.id), size);
        return size;
      }
    }
  };
}

/**
 * A plugin's page in a sandboxed frame: scripts run, but with an opaque origin, so it reaches nothing of Crest's
 * (no storage, no cookies, no Tauri bridge). Messages count only when they come from this frame's window; each is
 * checked (model.ts) before anything runs. The page loads fresh each time the tool opens.
 */
export function PluginView({ manifest }: { manifest: PluginManifest }) {
  const frame = useRef<HTMLIFrameElement>(null);
  // Demo: the sample plugin's files are inlined into the frame, there is no folder to serve them from.
  const [page, setPage] = useState<string | null>(null);
  useEffect(() => {
    if (demo) void import("../../dev/demo-plugin").then((m) => m.pluginPage()).then(setPage);
  }, []);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const handle = handler(manifest);
    const post = (msg: unknown) => el.contentWindow?.postMessage(msg, "*");
    const onMessage = (e: MessageEvent) => {
      if (!el.contentWindow || e.source !== el.contentWindow) return;
      const parsed = parseRequest(e.data);
      if (parsed.kind === "ignore") return;
      if (parsed.kind === "error") return post({ crest: API, id: parsed.id, ok: false, error: parsed.error });
      handle(parsed.req).then(
        (result) => post({ crest: API, id: parsed.id, ok: true, result: result ?? null }),
        (error) => post({ crest: API, id: parsed.id, ok: false, error: String(error).slice(0, 64) }),
      );
    };
    window.addEventListener("message", onMessage);
    const offTheme = activeTheme.subscribe(() => post({ crest: API, event: "theme", data: themeTokens() }));
    const tool = toolId(manifest.id);
    return () => {
      window.removeEventListener("message", onMessage);
      offTheme();
      if (sizeOverride.get()?.tabId === tool) requestSize(tool, null);
    };
  }, [manifest, page]);

  if (!isNative && !demo) return <Empty icon={PuzzlePiece} title={t("Plugins laufen nur in der App")} />;
  if (demo && page === null) return null;
  return (
    <iframe
      ref={frame}
      {...(demo ? { srcDoc: page ?? "" } : { src: pageUrl(manifest) })}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title={manifest.name}
      className="block h-full w-full border-0 bg-transparent"
    />
  );
}
