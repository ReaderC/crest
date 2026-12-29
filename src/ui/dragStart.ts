/** Movement in px before a press on a card becomes a drag. */
const DRAG_START = 6;

/** Whether a press at `from` has become a drag: the left button is still down and the pointer moved far enough. */
export function dragStarts(from: { x: number; y: number }, e: { clientX: number; clientY: number; buttons: number }): boolean {
  return (e.buttons & 1) === 1 && Math.hypot(e.clientX - from.x, e.clientY - from.y) >= DRAG_START;
}
