import { createStore } from "../../lib/store";
import { t } from "../../i18n";
import type { PendingSelection, Via } from "./cardLimits";

export { CARD_MAXES, CARD_SPEEDS, pendingFromCard, selectionPanelClears, type PendingSelection, type Via } from "./cardLimits";

/*
 * The selection card's state and clock, apart from the translation itself
 * (selection.ts): the notch draws the card from this alone, so the capture and
 * provider code in selection.ts loads only on the first press of the shortcut
 * (selectionStart.ts, which main.tsx imports, loads it then). The card constants
 * live in cardLimits.ts, which the settings store reads at startup.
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
 * must not switch the tool on for good: the shortcut and the panel are separate choices.
 */
export const selectionPanel = createStore(false);
/**
 * What expanding the card puts into the tool (PendingSelection above): edited there in memory only,
 * never written over the tool's saved draft, and dropped when the panel closes (Notch.tsx).
 */
export const pendingSelection = createStore<PendingSelection | null>(null);

let timer: number | undefined;
/** The outcome card's remaining life and when it started counting: the clock runs only while
 * the card is actually on show (not behind a higher notice, not while presenting, not under
 * the pointer), so a result cannot expire unseen. */
let cardLeft = 0;
let cardSince = 0;
/** The tail a scrolling card gets once its scroll ends under the pointer: long enough to finish the last line, then it goes even though the pointer is still on it. */
export const SELECTION_TAIL_MS = 4000;
/**
 * The card's scroll has finished (NoticeCard.tsx reports it) and the tail above is counting. Hovering
 * holds the clock while the scroll runs on under the pointer (holding the scroll too left a long
 * translation stopped mid-sentence), so without the tail a card hovered early would wait out its
 * whole remaining life after the scroll was already done and read.
 */
let scrollDone = false;
let tailArmed = false;
/** Card mounts whose marquee is actually running (top edge, overflow, no reduced motion). */
const cardScrollOwners = new Set<string>();
const scrollOwner = (card: SelectionCard) => `${card.id}:${card.state}`;
export function selectionCardScrollRuns(id: number, state: SelectionCard["state"], running: boolean) {
  const owner = `${id}:${state}`;
  if (running) cardScrollOwners.add(owner);
  else cardScrollOwners.delete(owner);
}
/** The bottom line's fraction when the tail began (NoticeCard.tsx reports it): a card shown again mid-tail resumes the line from there, not from full. */
let tailFraction: number | null = null;
/** Shown time counting the hover stretches the clock holds through: the scroll runs during them, so its progress (and a resume after cover) is measured in this, not in the clock's elapsed. */
let scrollShownBase = 0;
let scrollSince = 0;
/** Pauses with an owner each (the pointer on the card's button, one per card actions). */
const cardPauses = new Set<string>();
/**
 * Who reports the card on show: the notice layer on the top edge, the column on a side edge, each under
 * its own name. The clock is held while nobody does: a card that arrives while the panel is open, a
 * higher notice covers it, or presenting hides it must not count down before anyone has seen it, and one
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
    // clock stopped; otherwise the card would sit out the whole hover again after being read.
    // A short card (no scroll, the glance minimum) keeps its held remainder as before.
    const card = selectionCard.get();
    if (card?.ms && card.ms > SELECTION_TAIL_MS && !scrollDone && cardScrollOwners.has(scrollOwner(card)) && ![...cardPauses].some((r) => r.startsWith("hover:"))) {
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

export function showSelectionCard(card: SelectionCard, ms?: number) {
  window.clearTimeout(timer);
  // The pauses stand: they say where this card arrives (covered, presenting, under the open panel, the
  // pointer on its button), and the busy card becoming its answer changes none of that. Clearing them here
  // let the answer expire unseen, and nothing re-paused it: the layer's effect runs on the notice kind,
  // which a busy card turning done does not change. A pause whose owner goes away lifts itself: the layer
  // and column report the card on show again, a hover ends with its actions unmounting.
  cardLeft = ms ?? 0;
  scrollDone = false;
  tailArmed = false;
  tailFraction = null;
  cardScrollOwners.clear();
  scrollShownBase = 0;
  scrollSince = cardShownBy.size > 0 ? Date.now() : 0;
  selectionCard.set({ ...card, ms });
  if (ms) armCardTimer(card.id);
}

/**
 * The drawn card's measured life, correcting the estimate it was shown with (SelectionNotice.tsx
 * reports the marquee's own text width and column): the remaining time moves by the difference,
 * so time already shown counts once. A card in its tail keeps the tail; a card since replaced,
 * or a busy card with no life of its own, is left alone.
 */
export function correctSelectionCardMs(id: number, state: SelectionCard["state"], ms: number) {
  const card = selectionCard.get();
  if (!card || card.id !== id || card.state !== state || !card.ms || card.ms === ms || tailArmed) return;
  const shown = selectionCardShownMs();
  cardLeft = Math.max(1000, ms - shown);
  selectionCard.set({ ...card, ms });
  armCardTimer(id);
}

/** Take the card down if it is still this run's. */
export function clearSelectionCard(id: number) {
  if (selectionCard.get()?.id !== id) return;
  window.clearTimeout(timer);
  cardLeft = 0;
  scrollDone = false;
  tailArmed = false;
  tailFraction = null;
  cardScrollOwners.clear();
  selectionCard.set(null);
}

/** Cancels the run behind a busy card; selection.ts registers it when a run starts. */
let cancelRun: (() => void) | null = null;
export function setSelectionRunCancel(cancel: (() => void) | null) {
  cancelRun = cancel;
}

/**
 * The card's close button. Only a busy card cancels its run: closing a done or error card must
 * not abort a newer run behind it.
 */
export function dismissSelection(id?: number) {
  const card = selectionCard.get();
  // A close press meant for a card since replaced must not take the newer card down.
  if (id !== undefined && card?.id !== id) return;
  window.clearTimeout(timer);
  // The pauses stand, as in show(): they describe the notch (panel open, presenting), not this card, and
  // clearing them let the next card count down unseen behind the panel this one was dismissed under.
  cardLeft = 0;
  scrollDone = false;
  tailArmed = false;
  tailFraction = null;
  cardScrollOwners.clear();
  if (card?.state === "busy") {
    cancelRun?.();
    // Expanded into the panel and then dismissed behind it (presenting starting): the pending
    // state settles as cancelled instead of showing "translating" for a run that will not land.
    const pending = pendingSelection.get();
    if (pending?.id === card.id && !pending.text && !pending.error && !pending.stale)
      pendingSelection.set({ ...pending, error: t("Abgebrochen"), stale: false });
  }
  selectionCard.set(null);
}
