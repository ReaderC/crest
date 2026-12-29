// The standalone text recognition tool, the pure part: which engine read a region, the
// message for a read that brought no text back, and the card's cap and timing.

export type OcrEngine = "enhanced" | "windows" | "fallback";

/**
 * Why a region read brought no text, as a dictionary id for t(). The language-pack note belongs
 * to Windows' OCR alone: an enhanced empty read, or a fallback to Windows, says so instead of
 * blaming a pack that was never asked.
 */
export function ocrErrorId(error: string, engine?: OcrEngine): string {
  if (error === "no-text")
    return engine === "enhanced"
      ? "Kein Text im Bereich erkannt"
      : engine === "fallback"
        ? "Kein Text im Bereich erkannt. Die erweiterte Texterkennung ist nicht verfügbar; Windows OCR hat ebenfalls keinen Text erkannt"
        : "Kein Text im Bereich erkannt. Windows liest nur Sprachen mit installiertem OCR-Sprachpaket";
  if (error === "no-ocr") return "Windows hat keine Texterkennung für deine Sprachen";
  // The enhanced engine was on but unusable and Windows has no pack either: both are named.
  if (error === "no-ocr-fallback")
    return "Die erweiterte Texterkennung ist nicht verfügbar, und Windows hat keine Texterkennung für deine Sprachen";
  return "Texterkennung fehlgeschlagen";
}

/** The card's share of the text: at most `max` characters, cut at a word where one is near, with an ellipsis. */
export function cardText(text: string, max: number): { text: string; truncated: boolean } {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return { text: flat, truncated: false };
  // Cut by code point, so a surrogate pair (an emoji, a rare character) is never halved.
  const cut = [...flat].slice(0, max).join("");
  const space = cut.lastIndexOf(" ");
  return { text: `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`, truncated: true };
}

/**
 * How long the card stays: one marquee lap of the text (cycles.ts: 1.5 s rest, the set speed, 1.5 s rest) at an
 * estimated caption width, at least a glance and at most 90 s — a refusal or a long read must not close
 * mid-scroll. Wide characters take about twice a Latin one's room at caption size; counting them
 * alike closed the card mid-scroll. The card's room is at most 300 px (NoticeCard TEXT_MAX).
 */
export function cardMs(text: string, speed = 24): number {
  const width = [...text].reduce((sum, ch) => sum + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 11 : 5.5), 0);
  const overflow = Math.max(0, width - 300);
  return Math.round(Math.min(90_000, Math.max(4000, 3000 + (overflow / speed) * 1000)));
}

/** The card's marquee speeds in px/s (Settings): slow, the row's own, fast. */
export const CARD_SPEEDS = [16, 24, 40] as const;
/** How much of the text the card scrolls through (Settings), in characters. */
export const CARD_MAXES = [80, 160, 320] as const;
