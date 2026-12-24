import { useEffect, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createStore } from "../../lib/store";
import { holdOpen } from "../../notch/useNotchState";
import { viewZoom } from "../../notch/viewZoom";
import { dragThreshold } from "../taskbar/panelModel";
import { startPress } from "../taskbar/window/press";
import { edgeSpeed, type TaskDrag } from "./drag";
import type { Task } from "./model";
import { todoActions, todos } from "./store";

/** The task dragged now, null while none is. */
export const taskDrag = createStore<TaskDrag | null>(null);

/** The project row under the pointer that would take the task: any but its own. */
function projectAt(taskId: string, x: number, y: number): string | null {
  const id = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-project]")?.dataset.project;
  const task = todos.get().tasks.find((t) => t.id === taskId);
  return id && task && id !== task.projectId ? id : null;
}

/**
 * A press on a task's row, not on its buttons or fields: past dragThreshold it drags the task, with the panel held open meanwhile.
 * Let go on another project and the task moves there; anywhere else, or with Esc, nothing changes.
 */
export function dragTask(id: string, e: ReactPointerEvent<HTMLElement>) {
  if (e.button !== 0 || (e.target as Element).closest("button, input")) return;
  const { pointerId, pointerType } = e;
  let held = false;
  // Both are taken on the way down and added before the press's own, which end the drag. Esc then leaves the panel open.
  const onKey = (k: KeyboardEvent) => {
    if (held && k.key === "Escape") k.stopPropagation();
  };
  // The release alone drops: a cancelled press or a lost capture ends the drag too, without one.
  const onUp = (m: PointerEvent) => {
    const to = held && m.pointerId === pointerId ? projectAt(id, m.clientX, m.clientY) : null;
    if (to) todoActions.move(id, to);
  };
  addEventListener("keydown", onKey, true);
  addEventListener("pointerup", onUp, true);
  startPress(e, {
    threshold: dragThreshold(pointerType),
    onDrag: (x, y) => {
      if (!held) {
        held = true;
        holdOpen(true);
      }
      taskDrag.set({ id, x, y, over: projectAt(id, x, y) });
    },
    onEnd: () => {
      removeEventListener("keydown", onKey, true);
      removeEventListener("pointerup", onUp, true);
      if (!held) return;
      holdOpen(false);
      taskDrag.set(null);
    },
  });
}

/** While a task is dragged near the top or bottom edge of the project list, the list scrolls, and the project under the pointer follows. */
export function useDragScroll(list: RefObject<HTMLElement | null>, dragging: boolean) {
  useEffect(() => {
    if (!dragging) return;
    let frame = 0;
    let last = performance.now();
    // scrollTop drops fractions of a px, which a slow scroll is made of.
    let rest = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const d = taskDrag.get(), el = list.current;
      const dt = Math.min(now - last, 50) / 1000;
      last = now;
      if (!d || !el) return;
      const r = el.getBoundingClientRect();
      const speed = d.x >= r.left && d.x <= r.right ? edgeSpeed(d.y, r.top, r.bottom) : 0;
      if (!speed) {
        rest = 0;
        return;
      }
      rest += speed * dt;
      const step = Math.trunc(rest), before = el.scrollTop;
      rest -= step;
      el.scrollTop = before + step;
      if (el.scrollTop === before) return;
      const over = projectAt(d.id, d.x, d.y);
      if (over !== d.over) taskDrag.set({ ...d, over });
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [list, dragging]);
}

/** The dragged task's text beside the pointer, over both lists, whose scrolling would clip it. Inside the panel, which the shape clips. */
export function TaskGhost({ root, tasks }: { root: RefObject<HTMLDivElement | null>; tasks: Task[] }) {
  const drag = taskDrag.use();
  const at = drag && root.current?.getBoundingClientRect();
  const task = drag && tasks.find((t) => t.id === drag.id);
  if (!drag || !at || !task) return null;
  // Over the browser's CSS zoom (1 in the app), as the tool bar's dragged icon.
  const z = viewZoom();
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
      <span
        dir="auto"
        className="absolute top-0 left-0 max-w-[180px] truncate rounded-[8px] bg-elevated px-2.5 py-1 text-footnote text-label shadow-[0_6px_18px_rgb(0_0_0/0.45)] material:shadow-level4"
        style={{ transform: `translate(${(drag.x - at.left) / z + 10}px, ${(drag.y - at.top) / z + 8}px)` }}
      >
        {task.text}
      </span>
    </div>
  );
}
