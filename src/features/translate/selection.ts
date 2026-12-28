import { invoke } from "@tauri-apps/api/core";
import { createStore } from "../../lib/store";
import { lang, t, tBackend } from "../../i18n";
import { isNative } from "../../platform/native";
import { alertsRevealNow } from "../../notch/revealer";
import { secrets, windowShell } from "../../platform/services";
import { settings } from "../../settings/store";
import { providerInfo, streamChat } from "../ask/providers";
import { offlineStatus, translateOffline } from "../now-playing/offlineEngine";
import { askReady } from "../taskbar/search/understand";
import { cardMs, cardText, emptySelectionAction, joinLines, linesOf, MAX_CHARS, plan, providerPrompt, runSelection, sourceOf, targetOf, type PendingSelection, type Via } from "./logic";

/*
 * Translate the selection: the shortcut (shell.rs) reads the text selected in the app in front —
 * UI Automation first, a simulated copy only as the fallback (clipboard.rs) — and the same engines
 * as the tool translate it, the answer on a card in the closed notch (SelectionNotice.tsx) that
 * scrolls through it once and goes. Long answers are capped on the card. There is no other
 * trigger: no keyboard hook watches for a double
 * Ctrl+C, and the shortcut itself is unset until the user sets one.
 */

export interface SelectionCard {
  id: number;
  state: "busy" | "done" | "error";
  source: string;
  /** The translation (done) or the message (error), capped for the card. */
  text: string;
  /** The whole translation (done) or message (error), for copying; the card only scrolls its capped share. */
  full?: string;
  truncated: boolean;
  /** Which engine translated it (done), so the expanded tool can name it under the whole text. */
  via?: Via;
  /** How long the card stays, when it goes by itself: its bottom line warns over the last stretch. */
  ms?: number;
}

export const selectionCard = createStore<SelectionCard | null>(null);
/**
 * The card was expanded into the tool while the tool itself is off: the notch keeps Translate among its
 * visible tools until the panel closes (Notch.tsx), like a scheduled action keeps Overview. Expanding
 * must not switch the tool on for good — the shortcut and the panel are separate choices.
 */
export const selectionPanel = createStore(false);
/**
 * What expanding the card puts into the tool (logic.ts PendingSelection): edited there in memory only,
 * never written over the tool's saved draft, and dropped when the panel closes (Notch.tsx).
 */
export const pendingSelection = createStore<PendingSelection | null>(null);

let nextId = 1;
let timer: number | undefined;
/** The outcome card's remaining life and when it started counting: the clock runs only while
 * the card is actually on show — not behind a higher notice, not while presenting, not under
 * the pointer — so a result cannot expire unseen. */
let cardLeft = 0;
let cardSince = 0;
/** The tail a scrolling card gets once its scroll ends under the pointer: long enough to finish the last line, then it goes even though the pointer is still on it. */
export const SELECTION_TAIL_MS = 4000;
/**
 * The card's scroll has finished (NoticeCard.tsx reports it) and the tail above is counting. Hovering
 * holds the clock while the scroll runs on under the pointer — holding the scroll too left a long
 * translation stopped mid-sentence — so without the tail a card hovered early would wait out its
 * whole remaining life after the scroll was already done and read.
 */
let scrollDone = false;
let tailArmed = false;
/** The bottom line's fraction when the tail began (NoticeCard.tsx reports it): a card shown again mid-tail resumes the line from there, not from full. */
let tailFraction: number | null = null;
/** Shown time counting the hover stretches the clock holds through: the scroll runs during them, so its progress (and a resume after cover) is measured in this, not in the clock's elapsed. */
let scrollShownBase = 0;
let scrollSince = 0;
/** Pauses with an owner each (the pointer on the card's button, one per card actions). */
const cardPauses = new Set<string>();
/**
 * Who reports the card on show: the notice layer on the top edge, the column on a side edge, each under
 * its own name. The clock is held while nobody does — a card that arrives while the panel is open, a
 * higher notice covers it, or presenting hides it must not count down before anyone has seen it — and one
 * owner leaving (its exit still playing while the other edge's layer mounts) must not hold a card the
 * other already shows.
 */
const cardShownBy = new Set<string>();
const cardHeld = () => cardShownBy.size === 0 || (cardPauses.size > 0 && !tailArmed);

function armCardTimer(id: number) {
  window.clearTimeout(timer);
  if (cardHeld() || cardLeft <= 0) return;
  cardSince = Date.now();
  timer = window.setTimeout(() => {
    selectionCard.set((c) => (c?.id === id ? null : c));
  }, cardLeft);
}

/** Start the tail: the scroll is done and the pointer is on the card, so what is left is the tail, however much of the card's life the hover held back. */
function armTail() {
  const card = selectionCard.get();
  if (tailArmed || !card?.ms) return;
  tailArmed = true;
  cardLeft = SELECTION_TAIL_MS;
  window.clearTimeout(timer);
  armCardTimer(card.id);
}

/** The card's scroll reached its end (NoticeCard.tsx): under the pointer the tail starts, otherwise the card's own clock is already nearly out and nothing changes. Answers whether the tail stands, so the card's line enters it even if the pointer leaves in the same moment. */
export function selectionCardScrollDone(): boolean {
  if (!scrollDone) {
    scrollDone = true;
    if ([...cardPauses].some((reason) => reason.startsWith("hover:"))) armTail();
  }
  return tailArmed;
}

/**
 * Hold the card's clock, or let it run: "hidden:<owner>" reports whether that owner shows the card, any
 * other reason is a pause of its own. Only the change between held and running acts, so a call that
 * changes nothing does nothing: an unmount cleanup for a hover that never paused must not restart the
 * clock at its full life, and a second hold must not deduct the shown time twice.
 */
export function pauseSelectionCard(reason: string, paused: boolean) {
  const held = cardHeld();
  if (reason.startsWith("hidden:")) {
    const wasShown = cardShownBy.size > 0;
    if (paused) cardShownBy.delete(reason);
    else cardShownBy.add(reason);
    // The scroll's shown time runs whenever the card is on show, hover or not.
    if (!wasShown && cardShownBy.size > 0) scrollSince = Date.now();
    else if (wasShown && cardShownBy.size === 0 && scrollSince) {
      scrollShownBase += Date.now() - scrollSince;
      scrollSince = 0;
    }
  } else if (paused) cardPauses.add(reason);
  else cardPauses.delete(reason);
  // The pointer arriving after the scroll already ended gets the tail, not a hold without end.
  if (paused && reason.startsWith("hover:") && scrollDone) {
    armTail();
    return;
  }
  if (held === cardHeld()) return;
  if (cardHeld()) {
    if (cardLeft > 0) cardLeft = Math.max(0, cardLeft - (Date.now() - cardSince));
    window.clearTimeout(timer);
  } else {
    // The pointer leaving a scrolling card before its scroll ends: the scroll ran on while the
    // clock held, so what is left is measured from the scroll's progress, not from where the
    // clock stopped — otherwise the card would sit out the whole hover again after being read.
    // A short card (no scroll, the glance minimum) keeps its held remainder as before.
    const card = selectionCard.get();
    if (card?.ms && card.ms > SELECTION_TAIL_MS && !scrollDone && ![...cardPauses].some((r) => r.startsWith("hover:"))) {
      cardLeft = Math.max(1000, Math.min(cardLeft, card.ms - selectionCardScrollMs()));
    }
    if (card) armCardTimer(card.id);
  }
}

/**
 * How long the outcome card has actually been on show, its held stretches left out: the scrolling text
 * and the bottom line resume from here when the card comes back from behind a higher notice, instead
 * of starting over while the clock keeps only what is left (NoticeCard.tsx).
 */
export function selectionCardShownMs(): number {
  const card = selectionCard.get();
  if (!card?.ms) return 0;
  const left = cardHeld() ? cardLeft : Math.max(0, cardLeft - (Date.now() - cardSince));
  return Math.min(card.ms, Math.max(0, card.ms - left));
}

/**
 * How long the card has been on show counting hover stretches: the scroll's progress, for resuming
 * it after cover. The clock's elapsed (above) leaves hover out, as the clock itself does.
 */
export function selectionCardScrollMs(): number {
  const card = selectionCard.get();
  if (!card?.ms) return 0;
  return Math.min(card.ms + SELECTION_TAIL_MS, scrollShownBase + (scrollSince ? Date.now() - scrollSince : 0));
}

/**
 * How much of the tail has counted down, or null while no tail stands. The clock's owner answers, so a
 * card remounted mid-tail (covered and shown again, an edge switch) resumes the line where the tail
 * actually is instead of starting its four seconds over; hovering and leaving never move this, as the
 * tail's clock ignores the pointer, and being covered holds it like the rest of the card's life.
 */
export function selectionCardTailElapsedMs(): number | null {
  if (!tailArmed) return null;
  const left = cardHeld() ? cardLeft : Math.max(0, cardLeft - (Date.now() - cardSince));
  return Math.min(SELECTION_TAIL_MS, Math.max(0, SELECTION_TAIL_MS - left));
}

/** The bottom line's fraction when the tail began, as the card reported it; null when the tail began with no card on show to report it. */
export function selectionCardTailFraction(): number | null {
  return tailFraction;
}

/** The card reports its line's fraction as its tail begins, once: a later report is a remount, not a new tail. */
export function selectionCardTailStart(fraction: number) {
  if (tailArmed && tailFraction === null) tailFraction = Math.min(1, Math.max(0, fraction));
}

/** The one selection translation running: a newer one takes its place and aborts it. */
let running: { id: number; stop: AbortController } | null = null;

function show(card: SelectionCard, ms?: number) {
  window.clearTimeout(timer);
  // The pauses stand: they say where this card arrives (covered, presenting, under the open panel, the
  // pointer on its button), and the busy card becoming its answer changes none of that. Clearing them here
  // let the answer expire unseen, and nothing re-paused it — the layer's effect runs on the notice kind,
  // which a busy card turning done does not change. A pause whose owner goes away lifts itself: the layer
  // and column report the card on show again, a hover ends with its actions unmounting.
  cardLeft = ms ?? 0;
  scrollDone = false;
  tailArmed = false;
  tailFraction = null;
  scrollShownBase = 0;
  scrollSince = cardShownBy.size > 0 ? Date.now() : 0;
  selectionCard.set({ ...card, ms });
  if (ms) armCardTimer(card.id);
}

/**
 * Start a selection translation, aborting the one before it. The busy card goes up at once; the
 * notch only draws it while closed.
 */
function beginTranslateRun(source: string): { id: number; stop: AbortController } {
  running?.stop.abort();
  const id = nextId++;
  const stop = new AbortController();
  running = { id, stop };
  show({ id, state: "busy", source, text: t("Wird übersetzt …"), truncated: false });
  return { id, stop };
}

/** Take the card down if it is still this run's. */
function clearTranslateCard(id: number) {
  if (selectionCard.get()?.id !== id) return;
  window.clearTimeout(timer);
  cardLeft = 0;
  scrollDone = false;
  tailArmed = false;
  tailFraction = null;
  selectionCard.set(null);
}

/** An outcome card: the answer capped to the card's share and timed to its scroll, the failure capped wider, so more of it can be read. */
function outcomeCard(id: number, source: string, state: "done" | "error", text: string, via?: Via) {
  const s = settings.get().translate;
  if (state === "done") {
    const capped = cardText(text, s.cardMax);
    show({ id, state, source, text: capped.text, full: text, truncated: capped.truncated, via }, cardMs(capped.text, s.cardSpeed));
  } else {
    // A provider's error can echo the input or carry a whole endpoint answer: the card shows
    // a capped share of it.
    const capped = cardText(text, 320);
    show({ id, state, source, text: capped.text, full: text, truncated: capped.truncated }, cardMs(capped.text, s.cardSpeed));
  }
}

/** The busy card becomes the answer; a card no longer this run's, or no longer busy, stays. */
function finishTranslateCard(id: number, text: string, via: Via) {
  const card = selectionCard.get();
  if (card?.id !== id || card.state !== "busy") return;
  outcomeCard(id, card.source, "done", text, via);
}

/** The busy card becomes the failure; a card no longer this run's, or no longer busy, stays. */
function failTranslateCard(id: number, text: string) {
  const card = selectionCard.get();
  if (card?.id !== id || card.state !== "busy") return;
  outcomeCard(id, card.source, "error", text);
}

/**
 * The card's close button. Only a busy card cancels its run: closing a done or error card must
 * not abort a newer run behind it.
 */
export function dismissSelection() {
  const card = selectionCard.get();
  window.clearTimeout(timer);
  // The pauses stand, as in show(): they describe the notch (panel open, presenting), not this card, and
  // clearing them let the next card count down unseen behind the panel this one was dismissed under.
  cardLeft = 0;
  scrollDone = false;
  tailArmed = false;
  tailFraction = null;
  if (card?.state === "busy" && running?.id === card.id) {
    running.stop.abort();
    running = null;
  }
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
  let kind: Via | null = null;
  try {
    const [askKey, deeplKey] = await Promise.all([
      secrets.has(`ai.${ask.provider}`).catch(() => false),
      secrets.has("translate.deepl").catch(() => false),
    ]);
    // Cancelled or superseded while the keys were checked: the text goes nowhere.
    if (stop.signal.aborted) return;
    const config = { ...ask.configs[ask.provider], effort: "off" as const };
    const useProvider = s.translate.provider && askReady(ask.provider, config, askKey);
    const useDeepl = s.translate.deepl && isNative && deeplKey;
    const to = targetOf("", s.translate.target, lang());
    const from = sourceOf("auto", source);
    const p = plan(source, from, to, offlineStatus.get(), useProvider, useDeepl);
    if (p.kind === "too-long") return fail(t("Zu lang: höchstens {max} Zeichen", { max: MAX_CHARS }));
    if (p.kind === "same") return fail(t("Der Text ist schon auf {lang}", { lang: new Intl.DisplayNames([lang()], { type: "language" }).of(to) ?? to }));
    if (p.kind === "pick") return fail(t("Sprache nicht erkannt, bitte oben wählen"));
    // The tool starts switched off, and the shortcut works without it: pointing into it then is a dead end,
    // so a card that sends the user there first says where it is switched on. The provider switches are in
    // the settings either way.
    if (p.kind === "download")
      return fail(
        translateToolOn()
          ? t("Kein Übersetzer bereit: im Werkzeug „Übersetzen“ ein Modell laden oder einen Anbieter einschalten")
          : t("Kein Übersetzer bereit: in den Einstellungen unter „Übersetzen“ einen Anbieter einschalten oder das Werkzeug einschalten und ein Modell laden"),
      );
    // The entry already turned an empty selection away; this only narrows the plan to its engines.
    if (p.kind === "empty") return clearTranslateCard(id);
    kind = p.kind;
    const work = async (signal: AbortSignal): Promise<string> => {
      if (p.kind === "local") {
        const { lines, at } = linesOf(source);
        // The signal reaches the local engine too: cancelled before the task is queued in its worker, it
        // is never queued at all, instead of blocking the next local translation behind a dead one.
        return joinLines(source, at, await translateOffline(p.pairs, lines, signal));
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

/** Whether the Translate tool is in the tool bar: it starts switched off, and the shortcut works without it. */
function translateToolOn(): boolean {
  return settings.get().tools.some((tool) => tool.id === "translate" && tool.enabled);
}

/**
 * Why a press read nothing, and what to do instead. Where the way on is pasting into the tool, a switched-off
 * tool is named with where it is switched on, or the note points at a tool that is not there.
 */
function emptyNote(password: boolean, error: string | undefined): string {
  const tool = translateToolOn();
  if (password)
    return tool
      ? t("Passwortfelder werden nicht gelesen. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
      : t("Passwortfelder werden nicht gelesen. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
  if (error === "unconfirmed")
    return tool
      ? t("Nicht gelesen: ob das ein Passwortfeld ist, ließ sich nicht sicher feststellen. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
      : t("Nicht gelesen: ob das ein Passwortfeld ist, ließ sich nicht sicher feststellen. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
  if (error === "terminal")
    return tool
      ? t("Im Terminal wird nicht kopiert, damit Strg+C nichts abbricht. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
      : t("Im Terminal wird nicht kopiert, damit Strg+C nichts abbricht. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
  if (error === "clipboard")
    return t("Die Zwischenablage enthält ein Bild oder Dateien; Kopieren würde sie überschreiben, also wurde nicht kopiert. Zum Übersetzen die Auswahl selbst kopieren und das Kürzel erneut drücken");
  return t("Nichts markiert. Zum Übersetzen Text markieren und das Kürzel erneut drücken");
}

/** The shortcut's text: "" when nothing was selected, with why nothing was read. Started once in the notch window (main.tsx). */
let started = false;
export function startTranslateSelection() {
  if (started) return;
  started = true;
  // A hidden notch stays hidden for this, as it does for a notice that waits for an answer: the press
  // is dropped, not queued behind the hide with its clock held, so unhiding later shows no stale card.
  // Judged by the window's actual visibility (windowHidden), not the screen rule alone: a hide rule
  // with the panel opened over it is visible and answers. The one standing exception is the notch
  // switched off with its alerts wanted (alertsRevealNow), where the card comes out as an alert like
  // the others — but not under a hide rule, where the row never renders it and it would queue stale.
  // Rust has already read the selection by the time this runs; dropping it here keeps the text from
  // going to an engine nobody will see answer.
  let windowHidden = false;
  let screenHidden = false;
  windowShell.onHidden((hidden) => (windowHidden = hidden));
  windowShell.onScreen((behavior) => (screenHidden = behavior === "hide"));
  void windowShell.screen().then((behavior) => (screenHidden = behavior === "hide"));
  windowShell.onTranslateSelection((text, password, error) => {
    if (windowHidden && (screenHidden || !alertsRevealNow())) return;
    // Defence in depth: a password refusal never carries text onward, whatever arrived with it.
    const source = password ? "" : text.trim();
    if (!source) {
      const action = emptySelectionAction(selectionCard.get()?.state ?? null, password || !!error);
      if (action === "ignore") return;
      if (action === "supersede" && running) {
        running.stop.abort();
        running = null;
      }
      const id = nextId++;
      const note = emptyNote(password, error);
      // Timed to its scroll like an answer: the note is longer than the card, and a flat few seconds
      // closed it before its second half had been read.
      return show({ id, state: "error", source: "", text: note, truncated: false }, cardMs(note, settings.get().translate.cardSpeed));
    }
    const { id, stop } = beginTranslateRun(source);
    void translate(id, source, stop);
  });
}
