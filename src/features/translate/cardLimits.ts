/*
 * The selection card's constants and pending-state shape, apart from both the
 * card's clock (card.ts) and the translation itself (selection.ts): the settings
 * store and the tool's logic read these at startup, and neither may pull the
 * engines in with them.
 */

/** The card's marquee speeds in px/s (Settings): slow, the row's own, fast. */
export const CARD_SPEEDS = [16, 24, 40] as const;
/** How much of a translation the card scrolls through (Settings), in characters. */
export const CARD_MAXES = [80, 160, 320] as const;

/** Which engine made a translation, for the tool's bottom line. */
export type Via = "local" | "provider" | "deepl";

export interface PendingSelection {
  /** The card it came from: a result landing after another card was expanded is not this one's. */
  id: number;
  source: string;
  /** The whole translation; empty while there is none for the source beside it. */
  text: string;
  /** The whole failure, when the card was an error card or translating again failed. */
  error?: string;
  via: Via | null;
  from: string;
  to: string;
  stale: boolean;
}

/** A card expanded into the tool, as the pending selection beside it (logic.ts edits it there). */
export function pendingFromCard(card: { id: number; state: "busy" | "done" | "error"; source: string; text: string; full?: string; via?: Via }): PendingSelection {
  const whole = card.full ?? card.text;
  // Expanded while still translating: the source is there, the answer lands in this
  // pending state when the run finishes (selection.ts), and stale stays false so the
  // tool does not translate it a second time meanwhile.
  if (card.state === "busy") return { id: card.id, source: card.source, text: "", via: null, from: "auto", to: "", stale: false };
  return card.state === "error"
    ? { id: card.id, source: card.source, text: "", error: whole, via: null, from: "auto", to: "", stale: false }
    : { id: card.id, source: card.source, text: whole, via: card.via ?? null, from: "auto", to: "", stale: false };
}

/** The expanded card's tool stays for this open only: the panel closing clears it (Notch.tsx). */
export function selectionPanelClears(status: string): boolean {
  return status !== "open";
}

