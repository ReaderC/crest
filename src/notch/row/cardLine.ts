// The bottom line of a card whose scroll runs on under the pointer (NoticeCard.tsx), as segments of
// one monotonic fraction. A segment starts at the fraction the line already shows and counts it down
// over its warning stretch; hovering freezes the segment where it stands, leaving resumes it over
// what is left, and the tail after the scroll is a segment of its own starting from that same
// fraction. Nothing here ever raises the fraction: a line that had already shrunk into its warning
// stretch when the pointer arrived does not jump back to full when the tail begins, and hovering or
// leaving during the tail changes no segment at all.

/** One stretch of the line: `fraction` shown at its start, gone after `durationMs`, shrinking over its last `warningMs`. */
export interface CardLineSegment {
  fraction: number;
  durationMs: number;
  warningMs: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));

/** The fraction shown `elapsedMs` into a segment: held whole until the warning stretch, then down to nothing at its end. */
export function cardLineFraction(segment: CardLineSegment, elapsedMs: number): number {
  const fraction = clamp01(segment.fraction);
  if (!Number.isFinite(segment.durationMs)) return fraction; // frozen under the pointer
  const remaining = segment.durationMs - Math.max(0, elapsedMs);
  if (remaining <= 0) return 0;
  const warning = Math.min(segment.warningMs, segment.durationMs);
  return warning > 0 ? fraction * clamp01(remaining / warning) : fraction;
}

/** The fraction a card's line starts from at a mount: whole until the warning stretch of its life, then what is left of it. */
export function cardLineStartFraction(lifetimeMs: number, clockElapsedMs: number, warningMs = 2000): number {
  if (lifetimeMs <= 0) return 0;
  return clamp01((lifetimeMs - Math.max(0, clockElapsedMs)) / Math.min(warningMs, lifetimeMs));
}

/** The pointer arrives: the line stands at the fraction it shows, however long the scroll runs on under it. */
export function freezeCardLine(segment: CardLineSegment, elapsedMs: number): CardLineSegment {
  return { fraction: cardLineFraction(segment, elapsedMs), durationMs: Number.POSITIVE_INFINITY, warningMs: Number.POSITIVE_INFINITY };
}

/** The pointer leaves before the scroll ends: the same fraction counts down over what is left until the card goes. */
export function resumeCardLine(segment: CardLineSegment, elapsedMs: number, remainingMs: number, warningMs = 2000): CardLineSegment {
  return { fraction: cardLineFraction(segment, elapsedMs), durationMs: Math.max(0, remainingMs), warningMs };
}

/**
 * The scroll ends under the pointer: the tail counts the frozen fraction down over its whole length.
 * Once this segment stands, hovering and leaving do not replace it — the caller keeps it until the
 * card goes, so the line only ever moves one way through the tail.
 */
export function tailCardLine(segment: CardLineSegment, elapsedMs: number, tailMs: number): CardLineSegment {
  return { fraction: cardLineFraction(segment, elapsedMs), durationMs: Math.max(0, tailMs), warningMs: Math.max(0, tailMs) };
}
