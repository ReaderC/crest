import { useReducedMotion } from "motion/react";
import { settings } from "../settings/store";
import { stillWanted } from "./stillRule";

/**
 * The system's reduced motion for what moves on its own, unless Keep animations is on (Settings, display.keepMotion): many turn
 * Windows' animations off for speed and still want the equalizer and the scrolling texts (#118).
 */
export function useStill(): boolean {
  return stillWanted(!!useReducedMotion(), settings.use((s) => s.display.keepMotion));
}
