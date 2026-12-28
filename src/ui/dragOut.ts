import { useRef, type PointerEvent } from "react";
import { draggingOut } from "../platform/drop";
import { dragStarts } from "./dragStart";

export interface DragHandlers {
  onPointerDown: (e: PointerEvent) => void;
  onPointerMove: (e: PointerEvent) => void;
  onPointerUp: () => void;
}

/**
 * Dragging a card out into another app (Shelf, Clipboard): press, move a few px with the button held, then Windows takes over
 * until the drop. `start` begins the drag of the card pressed, or returns null when it has nothing to give.
 */
export function useDragOut<K>(start: (key: K) => Promise<void> | null) {
  const press = useRef<{ x: number; y: number; key: K } | null>(null);
  const swallow = useRef(false);
  const settle = useRef<number | undefined>(undefined);
  return {
    /** Pointer handlers for the card `key`. */
    handlers: (key: K): DragHandlers => ({
      onPointerDown: (e: PointerEvent) => {
        swallow.current = false;
        press.current = e.button === 0 ? { x: e.clientX, y: e.clientY, key } : null;
      },
      onPointerMove: (e: PointerEvent) => {
        const p = press.current;
        if (!p || !dragStarts(p, e)) return;
        press.current = null;
        const drag = start(p.key);
        if (!drag) return;
        swallow.current = true;
        draggingOut.set(true);
        // The last drag's end must not end this one.
        window.clearTimeout(settle.current);
        void drag.finally(() => {
          // The drop back on the notch reaches the page a moment after the drag ends. The click may never come: Windows took the release.
          settle.current = window.setTimeout(() => {
            draggingOut.set(false);
            swallow.current = false;
          }, 500);
        });
      },
      onPointerUp: () => {
        press.current = null;
      },
    }),
    /** True once for the click that ends a drag, which must not act on the card. */
    swallowClick: () => {
      const was = swallow.current;
      swallow.current = false;
      return was;
    },
  };
}
