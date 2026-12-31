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
/** The widest text column the card gives its scrolling line (NoticeCard.tsx room cap). */
export const CARD_TEXT_MAX = 300;

/**
 * How long the card stays for a measured text width in its actual column: one marquee lap
 * (1.5 s rest, the overflow past the column at the set speed, 1.5 s rest), at least a glance,
 * at most 90 s. The same numbers the marquee itself runs on (NoticeCard.tsx measures the text
 * and lays out the column), so a narrow column or a wide-lettered text is not cut off mid-scroll;
 * only the slowest speed with the longest text, or a wide-character error at its wider cap, is
 * cut short by the cap, so the card never holds the row for minutes. A hovered card can stay
 * longer in all (card.ts holds the clock, then gives a four-second tail).
 */
export function cardMsFor(textW: number, column: number, speed = 24): number {
  const overflow = Math.max(0, textW - column);
  return Math.round(Math.min(90_000, Math.max(4000, 3000 + (overflow / speed) * 1000)));
}

/**
 * The card's life before it is laid out, from an estimated caption width in the widest column:
 * wide characters take about twice a Latin one's room at caption size. Once the card is drawn,
 * its measured width and actual column correct this (SelectionNotice.tsx, card.ts), so the
 * estimate only stands where the card never reaches the top edge, as on a side edge.
 */
export function cardMs(text: string, speed = 24, layout?: { textW: number; column: number }): number {
  if (layout) return cardMsFor(layout.textW, layout.column, speed);
  const width = [...text].reduce((sum, ch) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 11 : 5.5), 0);
  return cardMsFor(width, CARD_TEXT_MAX, speed);
}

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

