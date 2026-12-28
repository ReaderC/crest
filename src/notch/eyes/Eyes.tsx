import { useEffect, useRef, useState } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useSpring, type MotionValue } from "motion/react";
import { crossfade, springs } from "../../design/motion";
import { useStill } from "../../design/still";
import { isLinux, notchPointer } from "../../platform/native";
import { windowShell } from "../../platform/services";
import { BLINK, EYE, EYES_WIDTH, POLL_MS, blinkDelay, gaze, pollsPointer } from "./gaze";

/** A soft glow in the eye's own colour: a small shadow on two small pills, drawn once (only transform and opacity move). */
const GLOW = "0 0 5px 0 color-mix(in srgb, currentColor 75%, transparent), 0 0 1px 0 currentColor";

/**
 * Two glowing eyes in the closed row (#91): they blink every few seconds and their pupils look towards the pointer, wherever it is
 * on the desktop. Mounted only while the row shows with the option on (CompactRow); of that time the pointer is read every POLL_MS
 * only while they can follow it (gaze.ts pollsPointer), and not at all otherwise. With motion standing still (design/still.ts) they
 * look straight ahead and do not blink, as the equalizer stands still; on Linux, where the pointer cannot be read, they only blink.
 * `paused`: faded out under a notice. `white`: in the closed notch's text colour (parts.ts eyesWhite), so near white on the black
 * notch and dark where a light theme colours it.
 */
export function Eyes({ paused, white }: { paused: boolean; white: boolean }) {
  const still = useStill();
  const [hidden, setHidden] = useState(false);
  useEffect(() => windowShell.onHidden(setHidden), []);
  const ref = useRef<HTMLDivElement>(null);
  const x = useSpring(0, springs.glide), y = useSpring(0, springs.glide);
  const lid = useMotionValue(1);
  const polls = pollsPointer({ still, covered: paused, hidden, readable: !isLinux });
  const blinks = !still && !paused && !hidden;

  useEffect(() => {
    if (!polls) {
      // Standing still they look ahead at once; otherwise they glide back.
      if (still) { x.jump(0); y.jump(0); } else { x.set(0); y.set(0); }
      return;
    }
    let live = true, id = 0;
    // One read at a time, the next POLL_MS after the last answer.
    const read = async () => {
      const p = await notchPointer();
      const r = ref.current?.getBoundingClientRect();
      if (!live) return;
      if (r) {
        const g = gaze(p, { x: r.x + r.width / 2, y: r.y + r.height / 2 });
        x.set(g.x);
        y.set(g.y);
      }
      id = window.setTimeout(read, POLL_MS);
    };
    void read();
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [polls, still, x, y]);

  useEffect(() => {
    if (!blinks) return lid.jump(1);
    let id = 0;
    const next = () => {
      id = window.setTimeout(() => {
        animate(lid, [1, 0.1, 1], { duration: BLINK.ms / 1000, ease: "easeInOut" });
        next();
      }, blinkDelay(Math.random()));
    };
    next();
    return () => window.clearTimeout(id);
  }, [blinks, lid]);

  const ink = white ? "text-label" : "text-accent";
  return (
    <div ref={ref} aria-hidden className="relative" style={{ width: EYES_WIDTH, height: EYE.h }}>
      <AnimatePresence initial={false}>
        <motion.div key={ink} className={`absolute inset-0 flex ${ink}`} style={{ gap: EYE.gap }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={crossfade}>
          <Eye lid={lid} x={x} y={y} />
          <Eye lid={lid} x={x} y={y} />
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function Eye({ lid, x, y }: { lid: MotionValue<number>; x: MotionValue<number>; y: MotionValue<number> }) {
  return (
    <motion.span className="relative block overflow-hidden rounded-full bg-current" style={{ width: EYE.w, height: EYE.h, scaleY: lid, boxShadow: GLOW }}>
      <motion.span
        className="absolute rounded-full bg-black/70"
        style={{ width: EYE.pupil, height: EYE.pupil, left: (EYE.w - EYE.pupil) / 2, top: (EYE.h - EYE.pupil) / 2, x, y }}
      />
    </motion.span>
  );
}
