import { invoke } from "@tauri-apps/api/core";
import { createStore } from "../../lib/store";
import { lang, t, tBackend } from "../../i18n";
import { isNative } from "../../platform/native";
import { secrets, windowShell } from "../../platform/services";
import { settings } from "../../settings/store";
import { providerInfo, streamChat } from "../ask/providers";
import { offlineStatus, translateOffline } from "../now-playing/offlineEngine";
import { askReady } from "../taskbar/search/understand";
import { cardMs, cardText, joinLines, linesOf, MAX_CHARS, plan, providerPrompt, sourceOf, targetOf } from "./logic";

/*
 * Translate the selection (the shortcut in shell.rs copies it and sends the text here): the same engines as the
 * tool, the answer on a card in the closed notch (SelectionNotice.tsx) that scrolls through it once and goes.
 * Long answers are capped on the card; the whole text waits in the tool (pendingSelection).
 */

export interface SelectionCard {
  id: number;
  state: "busy" | "done" | "error";
  source: string;
  /** The translation (done) or the message (error). */
  text: string;
  truncated: boolean;
  /** How long the card stays, when it goes by itself: its bottom line warns over the last stretch. */
  ms?: number;
}

export const selectionCard = createStore<SelectionCard | null>(null);
/**
 * The card was expanded into the tool while the tool itself is off: the notch keeps Translate among its
 * visible tools until it closes (Notch.tsx), like a scheduled action keeps Overview. Expanding must not
 * switch the tool on for good — the shortcut and the panel are separate choices.
 */
export const selectionPanel = createStore(false);
/** What expanding the card puts into the tool: the source and its whole translation, or the whole error. */
export const pendingSelection = createStore<{ source: string; text: string; error?: string; via?: "local" | "provider" | "deepl" } | null>(null);

let nextId = 1;
let timer: number | undefined;
let running: AbortController | null = null;

function show(card: SelectionCard, ms?: number) {
  window.clearTimeout(timer);
  selectionCard.set({ ...card, ms });
  if (ms) timer = window.setTimeout(() => selectionCard.set((c) => (c?.id === card.id ? null : c)), ms);
}

export function dismissSelection() {
  window.clearTimeout(timer);
  running?.abort();
  selectionCard.set(null);
}

async function translate(id: number, source: string) {
  const s = settings.get();
  const ask = s.ask;
  const [askKey, deeplKey] = await Promise.all([
    secrets.has(`ai.${ask.provider}`).catch(() => false),
    secrets.has("translate.deepl").catch(() => false),
  ]);
  // The model set for translating stands in for Ask's, so a flagship there need not bill every selection.
  const config = { ...ask.configs[ask.provider], ...(s.translate.model ? { model: s.translate.model } : {}), effort: "off" as const };
  const useProvider = s.translate.provider && askReady(ask.provider, config, askKey);
  const useDeepl = s.translate.deepl && isNative && deeplKey;
  const to = targetOf("", s.translate.target, lang());
  const from = sourceOf("auto", source);
  const p = plan(source, from, to, offlineStatus.get(), useProvider, useDeepl);
  const fail = (text: string) => {
    pendingSelection.set({ source, text: "", error: text });
    show({ id, state: "error", source, text, truncated: false }, cardMs(text, s.translate.cardSpeed));
  };
  if (p.kind === "too-long") return fail(t("Zu lang: höchstens {max} Zeichen", { max: MAX_CHARS }));
  if (p.kind === "same") return fail(t("Der Text ist schon auf {lang}", { lang: new Intl.DisplayNames([lang()], { type: "language" }).of(to) ?? to }));
  if (p.kind === "pick") return fail(t("Sprache nicht erkannt, bitte oben wählen"));
  if (p.kind === "download") return fail(t("Kein Übersetzer bereit: im Werkzeug „Übersetzen“ ein Modell laden oder einen Anbieter einschalten"));
  if (p.kind !== "local" && p.kind !== "provider" && p.kind !== "deepl") return dismissSelection();
  const stop = (running = new AbortController());
  try {
    let out = "";
    const work = async () => {
      if (p.kind === "local") {
        const { lines, at } = linesOf(source);
        out = joinLines(source, at, await translateOffline(p.pairs, lines));
      } else if (p.kind === "deepl") {
        out = await invoke<string>("translate_deepl", { text: source, from: p.from, to });
      } else {
        await streamChat(ask.provider, config, [{ role: "user", content: source }], (d) => (out += d), stop.signal, providerPrompt(p.from, to));
      }
    };
    // The busy card has no timer of its own, and the engines' own limits are long (the provider reads for
    // 180 s, DeepL 30 s, the local worker none): a selection gives up after a minute and says so.
    let timer = 0;
    try {
      await Promise.race([work(), new Promise<never>((_, reject) => (timer = window.setTimeout(() => reject(new Error("timeout")), 60_000)))]);
    } catch (e) {
      if (e instanceof Error && e.message === "timeout") stop.abort();
      throw e;
    } finally {
      window.clearTimeout(timer);
    }
    if (stop.signal.aborted || selectionCard.get()?.id !== id) return;
    const capped = cardText(out, s.translate.cardMax);
    pendingSelection.set({ source, text: out, via: p.kind });
    show({ id, state: "done", source, text: capped.text, truncated: capped.truncated }, cardMs(capped.text, s.translate.cardSpeed));
  } catch (e) {
    if (stop.signal.aborted || selectionCard.get()?.id !== id) return;
    const msg = e instanceof Error ? e.message : String(e);
    fail(msg === "timeout" ? t("Zeitüberschreitung: keine Antwort nach 60 Sekunden") : msg === "no-key" ? t("Kein API-Schlüssel für {p}, in den Einstellungen eintragen.", { p: p.kind === "deepl" ? "DeepL" : t(providerInfo[ask.provider].label) }) : p.kind === "local" ? t("Übersetzung fehlgeschlagen") : tBackend(msg));
  }
}

/** The shortcut's text: "" when nothing was selected. Started once in the notch window (main.tsx). */
export function startTranslateSelection() {
  windowShell.onTranslateSelection((text) => {
    const source = text.trim();
    const id = nextId++;
    running?.abort();
    if (!source) {
      pendingSelection.set({ source: "", text: "", error: t("Nichts markiert") });
      return show({ id, state: "error", source: "", text: t("Nichts markiert"), truncated: false }, 3000);
    }
    show({ id, state: "busy", source, text: t("Wird übersetzt …"), truncated: false });
    void translate(id, source);
  });
}
