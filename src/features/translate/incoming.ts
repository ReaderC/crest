import { createStore } from "../../lib/store";
import type { OcrEngine } from "../ocr/logic";

/*
 * Text handed to the Translate tool by the text recognition tool: shown in place of the
 * draft, edited and translated there, and never written into it — clearing it brings the
 * draft back as it was. Memory only, like the recognised text itself; a restart drops it.
 * The languages start at the draft's own choices (from "auto", to Settings), and changing
 * them here changes only this text's.
 */
export interface Incoming {
  text: string;
  from: string;
  to: string;
  /** Which OCR engine read it, named under the text; null once the text is the user's own edit of a swap. */
  engine: OcrEngine | null;
}

export const incoming = createStore<Incoming | null>(null);

/**
 * The Translate tool was opened on recognised text while the tool itself is off: the notch
 * keeps Translate among its visible tools until it closes (Notch.tsx), as it does Text
 * recognition for its card. Opening it must not switch the tool on for good.
 */
export const translatePanel = createStore(false);

export function sendOcrToTranslate(text: string, engine?: OcrEngine | null) {
  incoming.set({ text, from: "auto", to: "", engine: engine ?? null });
  translatePanel.set(true);
}
