// The standalone text recognition tool, the pure part: which engine read a region, and the
// message for a read that brought no text back. The card's cap and timing are the translation
// card's (translate/logic.ts cardText/cardMs), so both cards read alike in the closed notch.

export type OcrEngine = "enhanced" | "windows" | "fallback";

/**
 * Why a region read brought no text, as a dictionary id for t(). The language-pack note belongs
 * to Windows' OCR alone: an enhanced empty read, or a fallback to Windows, says so instead of
 * blaming a pack that was never asked. The same wording as the OCR translate shortcut's
 * (translate/selection.ts), so the two paths cannot drift apart in what they tell the user.
 */
export function ocrErrorId(error: string, engine?: OcrEngine): string {
  if (error === "no-text")
    return engine === "enhanced"
      ? "Kein Text im Bereich erkannt"
      : engine === "fallback"
        ? "Kein Text im Bereich erkannt. Die erweiterte Texterkennung ist nicht verfügbar; Windows OCR hat gelesen"
        : "Kein Text im Bereich erkannt. Windows liest nur Sprachen mit installiertem OCR-Sprachpaket";
  if (error === "no-ocr") return "Windows hat keine Texterkennung für deine Sprachen";
  return "Texterkennung fehlgeschlagen";
}
