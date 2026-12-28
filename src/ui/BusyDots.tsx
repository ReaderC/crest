import { motion } from "motion/react";
import { useStill } from "../design/still";

/**
 * The ellipsis after a "working" label, its dots taking turns to brighten: a translation waiting on a slow
 * provider can sit for a minute, and a still "…" reads as stuck. The row keeps its width either way, so
 * nothing beside it moves. Still (reduced motion) keeps three quiet dots.
 */
export function BusyDots() {
  const still = useStill();
  return (
    <span aria-hidden className="inline-flex items-center gap-[2px]">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="h-[3px] w-[3px] rounded-full bg-current"
          initial={{ opacity: 0.25 }}
          animate={still ? { opacity: 0.6 } : { opacity: [0.25, 1, 0.25] }}
          transition={still ? { duration: 0 } : { repeat: Infinity, duration: 1.2, delay: i * 0.18, ease: "easeInOut" }}
        />
      ))}
    </span>
  );
}
