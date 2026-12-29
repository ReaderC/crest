import { createStore } from "../../lib/store";
import { t } from "../../i18n";
import { capture, windowShell } from "../../platform/services";
import { settings } from "../../settings/store";
import { notchOpen } from "../../notch/useNotchState";
import { cardMs, cardText } from "../translate/logic";
import { ocrErrorId, type OcrEngine } from "./logic";

/*
 * Standalone text recognition: a screen region picked by hand (the tool's button, or its own
 * shortcut, unbound until recorded) read by the engine set in Settings > Tools > Text
 * recognition — Windows' OCR with its language packs, or the enhanced component. The text is
 * this tool's own: it is edited here, copied from here or from its card in the closed notch,
 * and goes to a translation engine only when the user presses Translate on its card or in
 * the tool, which hands it to the Translate tool without touching that tool's draft. Memory only,
 * never persisted, like the Translate tool's text.
 */

export interface OcrState {
  /** The recognised text, as edited in the tool. */
  text: string;
  /** Which engine read it (null before the first read, and after clearing). */
  engine: OcrEngine | null;
  /** Why the last read brought no text, whole; the card shows a capped share. */
  error: string | null;
  /** A region is being picked or read. */
  busy: boolean;
}

export const ocrState = createStore<OcrState>({ text: "", engine: null, error: null, busy: false });

export interface OcrCard {
  id: number;
  state: "busy" | "done" | "error";
  /** The recognised text (done) or the message (error), capped for the card. */
  text: string;
  /** The whole text (done) or message (error), for copying. */
  full?: string;
  truncated: boolean;
  /** Which engine read it, named in the Translate tool when sent there. */
  engine?: OcrEngine;
  /** How long the card stays, when it goes by itself: its bottom line warns over the last stretch. */
  ms?: number;
  /** When the card went up: with a translation card up too, the newer of the two shows (NoticeLayer). */
  at: number;
}

export const ocrCard = createStore<OcrCard | null>(null);
/**
 * The card was expanded into the tool while the tool itself is off: the notch keeps Text
 * recognition among its visible tools until it closes (Notch.tsx), as it does Translate for a
 * selection card. Expanding must not switch the tool on for good.
 */
export const ocrPanel = createStore(false);

let nextId = 1;
let timer: number | undefined;
/** The card's remaining life and when it started counting: the clock runs only while the card
 * is actually on show — not behind a higher notice, not while presenting, not under the
 * pointer — so a result cannot expire unseen. The same rules as the translation card's. */
let cardLeft = 0;
let cardSince = 0;
const cardPauses = new Set<string>();

function armCardTimer(id: number) {
  window.clearTimeout(timer);
  if (cardPauses.size > 0 || cardLeft <= 0) return;
  cardSince = Date.now();
  timer = window.setTimeout(() => {
    // The card going takes nothing with it: the text stays in the tool for editing.
    ocrCard.set((c) => (c?.id === id ? null : c));
  }, cardLeft);
}

/** Hold the card's clock (a higher notice over it, presenting, the pointer on it), or let it run. */
export function pauseOcrCard(reason: string, paused: boolean) {
  const card = ocrCard.get();
  if (paused) {
    if (cardPauses.size === 0 && cardLeft > 0) cardLeft = Math.max(0, cardLeft - (Date.now() - cardSince));
    cardPauses.add(reason);
    window.clearTimeout(timer);
  } else {
    cardPauses.delete(reason);
    if (card && cardPauses.size === 0) armCardTimer(card.id);
  }
}

function show(card: Omit<OcrCard, "ms" | "at">, ms?: number) {
  window.clearTimeout(timer);
  // A pause left over from the card before (its actions unmounted under the pointer, so no
  // leave ever came) must not hold this card's clock for good; the layer re-pauses at once
  // if it is still covered.
  cardPauses.clear();
  cardLeft = ms ?? 0;
  ocrCard.set({ ...card, ms, at: Date.now() });
  if (ms) armCardTimer(card.id);
}

/** The busy card while a region is read; a watchdog, so a read whose answer never comes cannot leave it up for good. */
function showBusy(): number {
  const id = nextId++;
  show({ id, state: "busy", text: t("Text wird erkannt …"), truncated: false }, 20000);
  return id;
}

/** An outcome card: the text capped and timed as a translation's is (the same card settings), the failure whole enough to read and copy. */
function showOutcome(state: "done" | "error", text: string, engine?: OcrEngine) {
  const s = settings.get().translate;
  const capped = cardText(text, state === "done" ? s.cardMax : 320);
  show({ id: nextId++, state, text: capped.text, full: text, truncated: capped.truncated, engine }, cardMs(capped.text, s.cardSpeed));
}

function clearCard(id?: number) {
  if (id !== undefined && ocrCard.get()?.id !== id) return;
  window.clearTimeout(timer);
  cardPauses.clear();
  cardLeft = 0;
  ocrCard.set(null);
}

/** The current read, by generation: closing its card or clearing the tool drops its answer when it lands. */
let generation = 0;

/**
 * The card's close button, and opening the tool from it. Closing the recognising card cancels
 * the read: its answer must not bring a card back, or replace the text in the tool.
 */
export function dismissOcrCard(id?: number) {
  const card = ocrCard.get();
  // A copy finishing late takes down only its own card, never a newer one that replaced it.
  if (id !== undefined && card?.id !== id) return;
  if (card?.state === "busy") {
    generation++;
    ocrState.set((s) => ({ ...s, busy: false }));
    void capture.ocrCancel().catch(() => {});
  }
  clearCard();
}

/** Editing the text in the tool; the last read's failure goes with the first change. */
export function setOcrText(text: string) {
  ocrState.set((s) => ({ ...s, text, error: null }));
}

/** Clear the tool: the text, the failure, and a read still running. */
export function clearOcr() {
  if (ocrState.get().busy) {
    generation++;
    void capture.ocrCancel().catch(() => {});
  }
  clearCard();
  ocrState.set({ text: "", engine: null, error: null, busy: false });
}

/** A read that brought text, or none: into the tool, and onto a card unless the tool is already in front of the user. */
function settle(text: string, error: string | undefined, engine: OcrEngine | undefined, card: boolean) {
  if (text.trim()) {
    ocrState.set({ text, engine: engine ?? null, error: null, busy: false });
    if (card) showOutcome("done", text, engine);
    else clearCard();
    return;
  }
  const note = t(ocrErrorId(error ?? "no-text", engine));
  ocrState.set((s) => ({ ...s, engine: engine ?? s.engine, error: note, busy: false }));
  if (card) showOutcome("error", note, engine);
  else clearCard();
}

/**
 * The tool's button: pick a region and read it. The busy card goes up at once (the notch only
 * draws it while closed, so the open tool sees its own busy state instead); a result that
 * lands in plain sight needs no card, one that lands after the panel closed does.
 */
export async function pickOcrRegion() {
  if (ocrState.get().busy) return;
  const mine = ++generation;
  ocrState.set((s) => ({ ...s, error: null, busy: true }));
  const busyCard = showBusy();
  try {
    const read = await capture.ocrRegion();
    if (mine !== generation) return;
    if (!read) {
      // The pick was cancelled: nothing was read, the text in the tool stays as it was.
      ocrState.set((s) => ({ ...s, busy: false }));
      clearCard(busyCard);
      return;
    }
    settle(read.text, read.text.trim() ? undefined : "no-text", read.engine, !notchOpen.get());
  } catch (e) {
    if (mine !== generation) return;
    settle("", typeof e === "string" ? e : "failed", undefined, !notchOpen.get());
  }
}

/** The shortcut's read, and the enhanced-engine switch Rust reads. Started once in the notch window (main.tsx). */
let started = false;
export function startOcr() {
  if (started) return;
  started = true;
  // The enhanced OCR switch lives in the settings (the field predates this tool and stays
  // where it is, so saved settings keep working); Rust reads it from here, now and on change.
  // A failed sync is retried on the next settings change, not remembered as done.
  let lastEnhanced: string | null = null;
  const syncEnhanced = () => {
    const { ocrEnhanced: on, ocrModel: model } = settings.get().translate;
    const key = `${on}:${model}`;
    if (key === lastEnhanced) return;
    lastEnhanced = key;
    Promise.resolve(capture.ppocrSetEnabled(on, model)).catch(() => {
      if (lastEnhanced === key) lastEnhanced = null;
    });
  };
  syncEnhanced();
  settings.subscribe(syncEnhanced);
  windowShell.onOcrReading(() => {
    if (ocrCard.get()?.state === "busy") return;
    generation++;
    ocrState.set((s) => ({ ...s, error: null, busy: true }));
    showBusy();
  });
  windowShell.onOcrResult((text, error, engine) => {
    // A read the user cancelled by closing its card is dropped in Rust (capture/mod.rs); an
    // answer already on its way when the card closed is dropped here instead of bringing it back.
    if (!ocrState.get().busy && ocrCard.get()?.state !== "busy") return;
    settle(text, error, engine, true);
  });
}
