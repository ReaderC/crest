import { invoke } from "@tauri-apps/api/core";
import { createStore } from "../../lib/store";
import { lang, t, tBackend } from "../../i18n";
import { isNative } from "../../platform/native";
import { capture, secrets, windowShell } from "../../platform/services";
import { settings } from "../../settings/store";
import { providerInfo, streamChat } from "../ask/providers";
import { offlineStatus, translateOffline } from "../now-playing/offlineEngine";
import { askReady } from "../taskbar/search/understand";
import { cardMs, cardText, joinLines, linesOf, MAX_CHARS, plan, providerPrompt, runSelection, sourceOf, targetOf } from "./logic";

/*
 * Translate the selection (shell.rs reads it — UI Automation first, a copy as fallback — or a double Ctrl+C
 * sends what was copied; the OCR shortcut sends the text Windows read in a screen region picked by hand): the same engines as the
 * tool, the answer on a card in the closed notch (SelectionNotice.tsx) that scrolls through it once and goes.
 * Long answers are capped on the card; the whole text waits in the tool (pendingSelection). A translation
 * started by hand in the tool (TranslateView.tsx) shares the card and the one running slot below, so leaving
 * the panel mid-translation still shows its progress, and then its answer, on the closed notch.
 */

export interface SelectionCard {
  id: number;
  state: "busy" | "done" | "error";
  /** The shortcut's card expands through pendingSelection; the tool's own result already waits in the tool. */
  origin: "selection" | "panel";
  source: string;
  /** The translation (done) or the message (error), capped for the card. */
  text: string;
  /** The whole translation (done), for copying; the card itself only scrolls its capped share. */
  full?: string;
  truncated: boolean;
  /** The OCR shortcut is still reading the region: closing this card cancels that read's answer too. */
  ocr?: boolean;
  /** A small note riding on the card (the OCR fallback), shown with the answer, never copied. */
  note?: string;
  /** How long the card stays, when it goes by itself: its bottom line warns over the last stretch. */
  ms?: number;
  /** When the card went up: with a text recognition card up too, the newer of the two shows (NoticeLayer). */
  at: number;
}

export const selectionCard = createStore<SelectionCard | null>(null);
/**
 * The card was expanded into the tool while the tool itself is off: the notch keeps Translate among its
 * visible tools until it closes (Notch.tsx), like a scheduled action keeps Overview. Expanding must not
 * switch the tool on for good — the shortcut and the panel are separate choices.
 */
export const selectionPanel = createStore(false);
/** What expanding the card puts into the tool: the source and its whole translation, or the whole error. */
export const pendingSelection = createStore<{ id: number; source: string; text: string; error?: string; via?: "local" | "provider" | "deepl" } | null>(null);
/**
 * The selection's translation while it runs, so opening the tool mid-run finds its source in the source
 * field and the tool busy, instead of the stale draft and a live Translate button that would supersede
 * the run. Memory only, never persisted: it goes when the run ends, is cancelled or is superseded, and
 * from there pendingSelection's rules decide what the tool keeps — a selection whose card expires unread
 * is still not kept past its card.
 */
export const liveSelection = createStore<{ id: number; source: string } | null>(null);
/** Which OCR engine read the current source (null for a plain selection): the tool's bottom line names it, like it names the translation engine. */
export const ocrEngine = createStore<"enhanced" | "windows" | "fallback" | null>(null);
/**
 * Recognised text sent from the Text recognition tool (its card's or panel's Translate
 * button) into this tool: shown as the source and translated there, memory only. It never
 * enters the draft — clearing it brings the draft back as it was — and is never persisted.
 */
export const ocrSource = createStore<{ id: number; text: string; from: string } | null>(null);
let ocrSourceId = 0;
export function sendOcrToTranslate(text: string, engine?: "enhanced" | "windows" | "fallback" | null) {
  if (!text.trim()) return;
  ocrEngine.set(engine ?? null);
  pendingSelection.set(null);
  ocrSource.set({ id: ++ocrSourceId, text, from: "auto" });
  selectionPanel.set(true);
}

function clearLive(id: number) {
  if (liveSelection.get()?.id === id) liveSelection.set(null);
}

let nextId = 1;
let timer: number | undefined;
/** The outcome card's remaining life and when it started counting: the clock runs only while
 * the card is actually on show — not behind a higher notice, not while presenting, not under
 * the pointer — so a result cannot expire unseen. */
let cardLeft = 0;
let cardSince = 0;
const cardPauses = new Set<string>();

function armCardTimer(id: number) {
  window.clearTimeout(timer);
  if (cardPauses.size > 0 || cardLeft <= 0) return;
  cardSince = Date.now();
  timer = window.setTimeout(() => {
    // The card going takes its pending text with it: the selection is not kept past its card.
    if (pendingSelection.get()?.id === id) pendingSelection.set(null);
    selectionCard.set((c) => (c?.id === id ? null : c));
  }, cardLeft);
}

/** Hold the card's clock (a higher notice over it, presenting, the pointer on it), or let it run. */
export function pauseSelectionCard(reason: string, paused: boolean) {
  const card = selectionCard.get();
  if (paused) {
    if (cardPauses.size === 0 && cardLeft > 0) cardLeft = Math.max(0, cardLeft - (Date.now() - cardSince));
    cardPauses.add(reason);
    window.clearTimeout(timer);
  } else {
    cardPauses.delete(reason);
    if (card && cardPauses.size === 0) armCardTimer(card.id);
  }
}
/** The one translation running, the shortcut's or the tool's: a newer one takes its place and aborts it. */
let running: { id: number; stop: AbortController } | null = null;
/** Told when a run is superseded, so the tool can drop its busy state at once instead of when the old engine
 * (DeepL, the local worker — neither takes a signal) eventually answers. */
let superseded: ((id: number) => void) | null = null;
export function onTranslateRunSuperseded(fn: (id: number) => void) {
  superseded = fn;
}

function show(card: Omit<SelectionCard, "ms" | "at">, ms?: number) {
  window.clearTimeout(timer);
  // A pause left over from the card before (its actions unmounted under the pointer, so no leave ever came)
  // must not hold this card's clock for good; the layer re-pauses at once if it is still covered.
  cardPauses.clear();
  cardLeft = ms ?? 0;
  selectionCard.set({ ...card, ms, at: Date.now() });
  if (ms) armCardTimer(card.id);
}

/**
 * Start a translation in the shared slot, aborting the one before it. With `card` the busy card goes up at
 * once (the notch only draws it while closed, so the tool starting one by hand sees no card until it closes);
 * without, a busy card the aborted run left behind goes, but a done or error card stays for its own time.
 */
export function beginTranslateRun(source: string, origin: SelectionCard["origin"], card: boolean, note?: string): { id: number; stop: AbortController } {
  if (running) superseded?.(running.id);
  running?.stop.abort();
  const id = nextId++;
  const stop = new AbortController();
  running = { id, stop };
  // The tool mirrors a running selection (liveSelection); a run of the tool's own supersedes it, so the
  // mirror goes with the run it showed.
  if (origin === "selection") {
    liveSelection.set({ id, source });
    ocrSource.set(null);
    // The busy card replaces whatever card was up; its pending text must not outlive it and land in
    // the tool if this run is cancelled.
    pendingSelection.set(null);
  } else liveSelection.set(null);
  if (card) show({ id, state: "busy", origin, source, text: t("Wird übersetzt …"), truncated: false, note });
  else {
    const shown = selectionCard.get();
    if (shown?.state === "busy") clearTranslateCard(shown.id);
  }
  return { id, stop };
}

/** Take the card down if it is still this run's: the tool finished in plain sight, or its text was cleared. */
export function clearTranslateCard(id: number) {
  clearLive(id);
  if (selectionCard.get()?.id !== id) return;
  window.clearTimeout(timer);
  cardLeft = 0;
  selectionCard.set(null);
}

/** Cancel this run and take its card down, unless a newer run has already taken the slot and the card. */
export function cancelTranslateRun(id: number) {
  clearLive(id);
  if (running?.id === id) {
    // The tool drops its busy state now, not when the cancelled engine eventually answers.
    superseded?.(id);
    running.stop.abort();
    running = null;
  }
  clearTranslateCard(id);
}

/** An outcome card: the answer capped and timed as the selection's is, the failure whole, so it can be read and copied. */
function outcomeCard(id: number, origin: SelectionCard["origin"], source: string, state: "done" | "error", text: string, note?: string) {
  const s = settings.get().translate;
  if (state === "done") {
    const capped = cardText(text, s.cardMax);
    show({ id, state, origin, source, text: capped.text, full: text, truncated: capped.truncated, note }, cardMs(capped.text, s.cardSpeed));
  } else {
    // A provider's error can echo the input or carry a whole endpoint answer: the card shows
    // a capped share; the whole error waits in the tool (pendingSelection / the panel).
    const capped = cardText(text, 320);
    show({ id, state, origin, source, text: capped.text, full: text, truncated: capped.truncated, note }, cardMs(capped.text, s.cardSpeed));
  }
}

/** The busy card becomes the answer; a card no longer this run's stays. */
export function finishTranslateCard(id: number, text: string, via?: "local" | "provider" | "deepl") {
  const card = selectionCard.get();
  if (card?.id !== id || card.state !== "busy") return;
  if (card.origin === "selection") pendingSelection.set({ id, source: card.source, text, via });
  clearLive(id);
  outcomeCard(id, card.origin, card.source, "done", text, card.note);
}

/** The busy card becomes the failure; a card no longer this run's stays. */
export function failTranslateCard(id: number, text: string) {
  const card = selectionCard.get();
  if (card?.id !== id || card.state !== "busy") return;
  if (card.origin === "selection") pendingSelection.set({ id, source: card.source, text: "", error: text });
  clearLive(id);
  outcomeCard(id, card.origin, card.source, "error", text, card.note);
}

/**
 * The tool's outcome as a card, put up after the fact: its translation ended while the panel was closing, so
 * the busy card was taken down as if read, and the panel going away brings the answer or failure back
 * (TranslateView.tsx). The result and the whole error already wait in the tool, as a panel card's do.
 */
export function showTranslateCard(id: number, source: string, state: "done" | "error", text: string) {
  outcomeCard(id, "panel", source, state, text);
}

/**
 * The card's close button, and opening the tool from it. Only a busy card cancels its run: closing a done or
 * error card must not abort an unrelated translation (the tool's automatic one, or a newer run) behind it.
 */
export function dismissSelection(keepPending = false, id?: number) {
  const card = selectionCard.get();
  // A copy finishing late takes down only its own card, never a newer one that replaced it.
  if (id !== undefined && card?.id !== id) return;
  if (card) clearLive(card.id);
  window.clearTimeout(timer);
  cardPauses.clear();
  cardLeft = 0;
  // Closing the recognising card cancels the read: its answer must not bring a card back.
  if (card?.ocr) void capture.ocrCancel().catch(() => {});
  if (card?.state === "busy" && running?.id === card.id) {
    superseded?.(card.id);
    running.stop.abort();
    running = null;
  }
  if (!keepPending && card && pendingSelection.get()?.id === card.id) pendingSelection.set(null);
  selectionCard.set(null);
}

async function translate(id: number, source: string, stop: AbortController) {
  const s = settings.get();
  const ask = s.ask;
  // Every failure ends the busy card with an error card, wherever it is thrown; only a cancel (the card
  // dismissed, a newer translation) or a card that is no longer this one stays quiet.
  const fail = (text: string) => {
    if (selectionCard.get()?.id !== id) return;
    failTranslateCard(id, text);
  };
  let kind: "local" | "provider" | "deepl" | null = null;
  try {
    const [askKey, deeplKey] = await Promise.all([
      secrets.has(`ai.${ask.provider}`).catch(() => false),
      secrets.has("translate.deepl").catch(() => false),
    ]);
    // Cancelled or superseded while the keys were checked: the text goes nowhere.
    if (stop.signal.aborted) return;
    // The model set for translating stands in for Ask's, so a flagship there need not bill every selection.
    const config = { ...ask.configs[ask.provider], ...(s.translate.model ? { model: s.translate.model } : {}), effort: "off" as const };
    const useProvider = s.translate.provider && askReady(ask.provider, config, askKey);
    const useDeepl = s.translate.deepl && isNative && deeplKey;
    const to = targetOf("", s.translate.target, lang());
    const from = sourceOf("auto", source);
    const p = plan(source, from, to, offlineStatus.get(), useProvider, useDeepl);
    if (p.kind === "too-long") return fail(t("Zu lang: höchstens {max} Zeichen", { max: MAX_CHARS }));
    if (p.kind === "same") return fail(t("Der Text ist schon auf {lang}", { lang: new Intl.DisplayNames([lang()], { type: "language" }).of(to) ?? to }));
    if (p.kind === "pick") return fail(t("Sprache nicht erkannt, bitte oben wählen"));
    if (p.kind === "download") return fail(t("Kein Übersetzer bereit: im Werkzeug „Übersetzen“ ein Modell laden oder einen Anbieter einschalten"));
    // The entry already turned an empty selection away; this only narrows the plan to its engines.
    if (p.kind === "empty") return clearTranslateCard(id);
    kind = p.kind;
    const work = async (signal: AbortSignal): Promise<string> => {
      if (p.kind === "local") {
        const { lines, at } = linesOf(source);
        return joinLines(source, at, await translateOffline(p.pairs, lines));
      }
      if (p.kind === "deepl") return invoke<string>("translate_deepl", { text: source, from: p.from, to });
      let out = "";
      await streamChat(ask.provider, config, [{ role: "user", content: source }], (d) => (out += d), signal, providerPrompt(p.from, to));
      return out;
    };
    // The busy card has no timer of its own, and the engines' own limits are long (the provider reads for
    // 180 s, DeepL 30 s, the local worker only its watchdog): a selection gives up after a minute and says so.
    const run = await runSelection(work, stop, 60_000);
    if (run.kind === "cancelled" || selectionCard.get()?.id !== id) return;
    if (run.kind === "timeout") return fail(t("Zeitüberschreitung: keine Antwort nach 60 Sekunden"));
    if (run.kind === "error") throw run.error;
    if (!run.text.trim()) return fail(t("Übersetzung fehlgeschlagen"));
    finishTranslateCard(id, run.text, p.kind);
  } catch (e) {
    if (stop.signal.aborted || selectionCard.get()?.id !== id) return;
    const msg = e instanceof Error ? e.message : String(e);
    fail(msg === "no-key" ? t("Kein API-Schlüssel für {p}, in den Einstellungen eintragen.", { p: kind === "deepl" ? "DeepL" : t(providerInfo[ask.provider].label) }) : kind === "local" ? t("Übersetzung fehlgeschlagen") : tBackend(msg));
  }
}

/** The shortcut's text: "" when nothing was selected. Started once in the notch window (main.tsx). */
let started = false;
export function startTranslateSelection() {
  if (started) return;
  started = true;
  // The enhanced OCR switch is synced to Rust by the text recognition tool (ocr/store.ts
  // startOcr), which both OCR shortcuts share.
  windowShell.onTranslateOcrReading(() => {
    if (selectionCard.get()?.state === "busy") return;
    // A watchdog, so a read whose answer never comes cannot leave this card up for good.
    show({ id: nextId++, state: "busy", origin: "selection", source: "", text: t("Text wird erkannt …"), truncated: false, ocr: true }, 20000);
  });
  windowShell.onTranslateSelection((text, password, error, engine) => {
    // Defence in depth: a password refusal never carries text onward, whatever arrived with it.
    const source = password ? "" : text.trim();
    if (!source) {
      // Nothing selected is a stray press, not a new translation: it must not cancel one already running,
      // and while one runs its busy card is feedback enough. A password field says so, rather than
      // "nothing selected" over a selection the user can see.
      // The recognising card is not a translation running: an empty OCR answer replaces it
      // with the no-text note instead of being swallowed and leaving it up for good.
      const busyCard = selectionCard.get();
      if (busyCard?.state === "busy" && !busyCard.ocr) return;
      // A stray press with nothing selected must not take a result card the user has not read yet.
      if (!password && !error && selectionCard.get()?.state === "done") return;
      const id = nextId++;
      // The OCR shortcut says why no text came back, naming the engine that actually read:
      // the language-pack note belongs to Windows' OCR alone, not to an enhanced empty read.
      const note = password
        ? t("Passwortfelder werden nicht gelesen. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
        : error === "unconfirmed"
          ? t("Nicht gelesen: ob das ein Passwortfeld ist, ließ sich nicht sicher feststellen. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
          : error === "no-text"
          ? engine === "enhanced"
            ? t("Kein Text im Bereich erkannt")
            : engine === "fallback"
              ? t("Kein Text im Bereich erkannt. Die erweiterte Texterkennung ist nicht verfügbar; Windows OCR hat gelesen")
              : t("Kein Text im Bereich erkannt. Windows liest nur Sprachen mit installiertem OCR-Sprachpaket")
          : error === "no-ocr"
            ? t("Windows hat keine Texterkennung für deine Sprachen")
            : error
              ? t("Texterkennung fehlgeschlagen")
              : t("Nichts markiert");
      ocrEngine.set(engine ?? null);
      ocrSource.set(null);
      pendingSelection.set({ id, source: "", text: "", error: note });
      return show({ id, state: "error", origin: "selection", source: "", text: note, truncated: false }, 4000);
    }
    // Name the engine that read this in the tool's bottom line; a fallback says so there
    // instead of passing as the enhanced read.
    ocrEngine.set(engine ?? null);
    const { id, stop } = beginTranslateRun(source, "selection", true);
    void translate(id, source, stop);
  });
}
