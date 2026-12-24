// Where a dragged task is and how fast the project list scrolls under it. Pure.

/** A task dragged onto the projects, by its id, the pointer in client px, and the project it would land in (null = none). */
export interface TaskDrag { id: string; x: number; y: number; over: string | null }

/** Within this many px of the project list's top or bottom edge a drag scrolls it. */
const EDGE = 24;
/** The fastest scroll, right at the edge, in px per second. */
const SPEED = 360;

/** The project list's scroll in px per second with the pointer at `y`: negative up, faster towards the edge, 0 away from it and outside the list. */
export function edgeSpeed(y: number, top: number, bottom: number): number {
  if (y < top || y > bottom) return 0;
  // A list shorter than both zones keeps a half for each.
  const edge = Math.min(EDGE, (bottom - top) / 2);
  if (y < top + edge) return -SPEED * (1 - (y - top) / edge);
  if (y > bottom - edge) return SPEED * (1 - (bottom - y) / edge);
  return 0;
}
