import { createStore } from "../../lib/store";
import type { OcrEngine } from "../ocr/logic";

/*
 * Text handed to the Translate tool by the text recognition tool: shown in place of the
 * draft, edited and translated there, and never written into it — clearing it brings the
 * draft back as it was. Memory only, like the recognised text itself; closing the panel
 * drops it. The source language starts at "auto" and the target at the Settings choice —
 * not the draft's own picks — and changing them here changes only this text's.
 */
export interface Incoming {
  text: string;
  from: string;
  to: string;
  /** Which OCR engine read it, named under the text; null once the text is the user's own edit of a swap. */
  engine: OcrEngine | null;
  /**
   * One hand-over, counted: pressing Translate on the card or in the tool is the Translate
   * action itself, so the panel translates this text once as it arrives (TranslateView);
   * the count keeps a second hand-over of the same text translating again, and edits after
   * it follow the usual rules (a provider only on Translate or Ctrl+Enter).
   */
  run: number;
}

export const incoming = createStore<Incoming | null>(null);

/**
 * The Translate tool was opened on recognised text while the tool itself is off: the notch
 * keeps Translate among its visible tools until it closes (Notch.tsx), as it does Text
 * recognition for its card. Opening it must not switch the tool on for good.
 */
export const translatePanel = createStore(false);

let runs = 0;
/** The hand-over already translated, kept here and not in the view: the view unmounts
 * when the notch closes, and reopening Translate must not translate the text again. */
let claimed = 0;

/** True once per hand-over, for the view that translates it on arrival. */
export function claimIncomingRun(run: number): boolean {
  if (claimed === run) return false;
  claimed = run;
  return true;
}

export function sendOcrToTranslate(text: string, engine?: OcrEngine | null) {
  incoming.set({ text, from: "auto", to: "", engine: engine ?? null, run: ++runs });
  translatePanel.set(true);
}
