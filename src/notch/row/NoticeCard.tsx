import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { HUE_PALETTE } from "../../features/themes/themes";
import type { Hue } from "../../features/themes/hues";
import { CAPTION_FONT, ROW_FONT, measureText } from "./measure";
import { BusyDots } from "../../ui/BusyDots";
import { Marquee } from "./Marquee";
import { hoverOpens } from "./noticeOpen";
import { useStill } from "../../design/still";
import { CARD_TEXT_MAX } from "../../features/translate/cardLimits";
import { cardLineFraction, cardLineStartFraction, freezeCardLine, resumeCardLine, tailCardLine, type CardLineSegment } from "./cardLine";

/*
 * A notice as a card in the closed notch: its icon in a circle tinted with the notice's colour, a title,
 * a line of text and buttons on the right, and (unless `plain`) a line of the same colour along the bottom edge.
 * The notch grows to CARD_H while one shows (NoticeLayer reports the height, Notch.tsx takes it).
 */

/** Designed height of a card, like the row's 30 (drawn at the notch's content scale). */
export const CARD_H = 46;
/** The icon's box; an app's own icon (NoticePop, AskNotice) has the same size. */
export const ICON_BOX = 28;
const GAP = 10, PAD = 6, TEXT_MAX = CARD_TEXT_MAX, TEXT_MIN = 120;
/** The busy dots and the gap before them, reserved in the text line so the card holds still while they move. */
const DOTS_W = 16;
/**
 * The shape's margin around a card, which has PAD of its own: the notch only clears its bottom corners (radius 10, geometry.ts),
 * the capsule centres the icon in its round end. Both far narrower than the row's insets.
 */
export const CARD_INSET = { notch: 4, capsule: (CARD_H - ICON_BOX) / 2 - PAD } as const;

export interface CardSpec {
  key: string;
  /** Drawn in the tinted circle; `image` takes the place of the circle (an app icon, a screenshot). */
  icon?: ReactNode;
  image?: ReactNode;
  /** Width of `image`, when it is not the icon circle's. */
  imageWidth?: number;
  hue: Hue;
  /** A colour of its own instead of the hue's (a brand's, for its app). */
  color?: string;
  title: string;
  text?: string;
  /** Work still running: animated dots after the text (the text itself carries no ellipsis then). */
  busy?: boolean;
  /** Scrolls three laps instead of one: text that has to be read before a button is pressed. */
  read?: boolean;
  /** Marquee speed in px/s for the text line (the default is cycles.ts MARQUEE). */
  speed?: number;
  actions?: ReactNode;
  actionsWidth?: number;
  /** A click on the icon or the text. Not stopped, so the notch also opens, unless the handler stops it (it opens an app instead). */
  onOpen?: (e: MouseEvent) => void;
  /** What a hover that opens the notch over the card does (noticeOpen.ts): the page a click opens, never an app. */
  hoverOpen?: () => void;
  /**
   * The pointer is on the whole card, buttons included, under this mount's own id: a card that turns
   * into its answer remounts under a pointer that never moved (the new mount asks whether it is
   * already hovered), and the old mount leaving must not lift the hold the new one just took. The
   * scrolling text rests under the pointer unless hoverScrolls; this is for a clock of the card's own.
   */
  onHover?: (hovered: boolean, id: string) => void;
  /**
   * The pointer holds the card's clock but not its scroll (the selection card): a long text stopped
   * mid-sentence under the pointer cannot be read to its end, and the finished scroll stays at its
   * end. When the scroll finishes under the pointer, `onScrollDone` starts the card's tail
   * (`tailMs`, its bottom line counting the fraction it already shows down over it), after which
   * the card goes even with the pointer still on it. A text that fits has no scroll: hovering
   * holds clock and line as before. Other cards leave this unset and rest whole.
   */
  hoverScrolls?: boolean;
  /** Reports whether this mount's marquee is actually running, for the clock owner to know. */
  onScrollRuns?: (running: boolean) => void;
  /** The scroll reached its end; answers whether the tail now stands, for the line to enter it. */
  onScrollDone?: () => boolean | void;
  /** The tail after the scroll ends under the pointer, for the bottom line; the clock's owner times the same. */
  tailMs?: number;
  /**
   * How much of that tail had already counted down when this mount arrived, from the clock's owner,
   * or null while no tail stands: the tail is the owner's state, not this mount's, so a card shown
   * again mid-tail resumes its line instead of starting the tail over.
   */
  tailElapsedMs?: number | null;
  /** The line's fraction when the tail began, as reported then; a mid-tail mount counts down from it. */
  tailFraction?: number | null;
  /** The tail begins on this mount: the line's fraction then, for the owner to keep across mounts. */
  onTailStart?: (fraction: number) => void;
  /** Shown time counting hover stretches, where the scroll's progress is measured (elapsedMs leaves them out with the clock). */
  scrollElapsedMs?: number;
  /** No colour line along the bottom edge: an app's notice, whose icon already says where it comes from (issue #31). */
  plain?: boolean;
  /** The card goes by itself after this long: the bottom line shrinks away over its last two seconds, warning of the close. */
  lifetimeMs?: number;
  /**
   * How much of that life was already shown when this mount arrived: a card covered by a higher
   * notice and shown again resumes its scroll and its bottom line from there, in step with the
   * time it has left, instead of starting both over. Read once, at mount.
   */
  elapsedMs?: number;
  /** The measured text width and the column it scrolls in, reported once drawn and whenever they change: a card timed to its scroll (the selection card) corrects its life to the same numbers the marquee runs on. */
  onLayout?: (textW: number, column: number) => void;
}

/** The light shade of a hue: the card always sits on the black notch. */
export function tintOf(hue: Hue): string {
  return HUE_PALETTE[hue][0];
}

/** The scrolling line: it stops while the pointer is on the text itself (unless the card's scroll runs on under it, hoverScrolls), and a text to be read, or one that stays at its end, has its whole text as a tooltip, so a truncated line under reduced motion can still be read whole. */
function CardText({ text, textWidth, width, read, speed, busy, paused, stay, elapsedMs, onHover }: { text: string; textWidth: number; width: number; read: boolean; speed?: number; busy?: boolean; paused: boolean; stay?: boolean; elapsedMs?: number; onHover: (hovered: boolean) => void }) {
  return (
    <span
      className="flex h-[15px] items-center text-label-2"
      title={read || stay ? text : undefined}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
    >
      {/* Busy, the text's box shrinks to the text itself when it fits, so the dots sit right after it instead of
          at the far edge of a column the title stretched; a text too wide still gets the whole room to scroll in. */}
      <Marquee text={text} textWidth={textWidth} width={busy ? Math.min(textWidth, width - DOTS_W) : width} paused={paused} once={!read} stay={stay} speed={speed} startAt={(elapsedMs ?? 0) / 1000} className="text-caption font-medium text-label-2" />
      {busy && (
        <span className="flex shrink-0 ps-[3px]" style={{ width: DOTS_W }}>
          <BusyDots />
        </span>
      )}
    </span>
  );
}

/**
 * The bottom line of a card with a lifetime: drawn out from the middle as the card arrives, held
 * while the pointer holds its clock, and drawn back in over the last
 * two seconds, so the close is seen coming and the card can still be clicked open for the whole
 * text. It counts shown time itself, from `elapsedMs` at mount, so a card shown again after a
 * higher notice covered it warns at the same moment its clock runs out.
 */
function LifetimeLine({ ms, elapsedMs, tint, paused }: { ms: number; elapsedMs: number; tint: string; paused: boolean }) {
  const [shown, setShown] = useState(elapsedMs);
  const base = useRef(elapsedMs);
  const arriving = shown < 620, leaving = shown >= ms - 2000;
  useEffect(() => {
    if (paused) return;
    const since = performance.now();
    const start = base.current;
    let frame = 0;
    let timer = 0;
    // Only the arriving and leaving stretches move; between them the line stands, so it sleeps
    // until the leaving stretch instead of redrawing a still line every frame.
    if (start < 620 || start >= ms - 2000) {
      const tick = () => {
        setShown(Math.min(ms, start + performance.now() - since));
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    } else {
      timer = window.setTimeout(() => setShown(ms - 2000), ms - 2000 - start);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      base.current = Math.min(ms, start + performance.now() - since);
    };
  }, [paused, ms, arriving, leaving]);
  const enter = Math.min(1, shown / 620);
  const leave = shown <= ms - 2000 ? 1 : Math.max(0, (ms - shown) / 2000);
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute bottom-[3px] h-[2px] rounded-full"
      style={{ left: PAD + 8, right: PAD + 8, background: tint, transformOrigin: "50% 50%", transform: `scaleX(${enter * leave})`, opacity: leave < 1 ? 0.25 + 0.6 * leave : 0.85 * enter }}
    />
  );
}

/**
 * The bottom line of a card whose scroll runs on under the pointer, as cardLine.ts segments: hovering
 * freezes the fraction it shows, leaving resumes it over what is left, and the tail counts that same
 * fraction down, never a fresh line growing back to full, which is what reusing LifetimeLine for the
 * tail did (its arriving stretch replayed, over a text that had also jumped back to its start).
 * Hovering or leaving during the tail replaces no segment. A mount that arrives mid-tail starts from
 * the owner's tail elapsed time and starting fraction, so being covered and shown again resets
 * nothing either.
 */
function ScrollLifetimeLine({ tint, lifetimeMs, clockElapsedMs, scrollElapsedMs, hovered, scrollDone, tailActive, tailMs, tailElapsedMs, tailFraction, onTailStart }: {
  tint: string;
  lifetimeMs: number;
  clockElapsedMs: number;
  scrollElapsedMs: number;
  hovered: boolean;
  scrollDone: boolean;
  tailActive: boolean;
  tailMs: number;
  tailElapsedMs: number | null;
  tailFraction: number | null;
  onTailStart?: (fraction: number) => void;
}) {
  const mountAt = useRef(Date.now());
  const [segment, setSegment] = useState<CardLineSegment & { startedAt: number }>(() => {
    if (tailElapsedMs !== null) {
      const remaining = Math.max(0, tailMs - tailElapsedMs);
      const fraction = (tailFraction ?? 1) * (tailMs > 0 ? remaining / tailMs : 0);
      return { fraction, durationMs: remaining, warningMs: remaining, startedAt: mountAt.current };
    }
    return {
      fraction: cardLineStartFraction(lifetimeMs, clockElapsedMs),
      // The line counts the card's clock, whose elapsed leaves hover out; the scroll's elapsed
      // (hover included) is only the marquee's progress. Mixing them after a hover and a cover
      // ran the line out a hover's length before the card went.
      durationMs: Math.max(0, lifetimeMs - clockElapsedMs),
      warningMs: 2000,
      startedAt: mountAt.current,
    };
  });
  const segmentRef = useRef(segment);
  segmentRef.current = segment;
  const enterAt = (now: number) => (tailElapsedMs !== null ? 1 : Math.min(1, (scrollElapsedMs + now - mountAt.current) / 620));
  const [fraction, setFraction] = useState(() => cardLineFraction(segment, 0) * enterAt(mountAt.current));
  const prevHovered = useRef(false);
  // The remaining clock mirrored from card.ts: advancing only while the pointer is off the card,
  // and on unhover before the scroll ends capped against the scroll's elapsed (which includes hover)
  // so the bottom line expires at the same moment as the card timer.
  const clockLeft = useRef(Math.max(0, lifetimeMs - clockElapsedMs));
  const clockSince = useRef(mountAt.current);
  const prevTail = useRef(tailActive);
  const onTailStartRef = useRef(onTailStart);
  onTailStartRef.current = onTailStart;
  // The transitions, and only those: into the tail, onto the card, off it. During the tail neither
  // hover nor leave touches the segment, so the line walks the rest of the tail one way.
  useEffect(() => {
    const now = Date.now();
    const current = segmentRef.current;
    const elapsed = now - current.startedAt;
    if (tailActive && !prevTail.current) {
      const next = tailCardLine(current, elapsed, tailMs);
      onTailStartRef.current?.(next.fraction);
      setSegment({ ...next, startedAt: now });
    } else if (!tailActive && hovered !== prevHovered.current) {
      if (!prevHovered.current) clockLeft.current = Math.max(0, clockLeft.current - (now - clockSince.current));
      clockSince.current = now;
      if (hovered) {
        setSegment({ ...freezeCardLine(current, elapsed), startedAt: now });
      } else if (!scrollDone) {
        // Mirror card.ts: only cap the remaining life by the scroll's progress when the card
        // exceeds the tail length, so a 4000 ms scrolling card stays in lockstep with cardLeft.
        if (lifetimeMs > tailMs) {
          const scrollElapsedNow = scrollElapsedMs + (now - mountAt.current);
          clockLeft.current = Math.max(1000, Math.min(clockLeft.current, lifetimeMs - scrollElapsedNow));
        }
        setSegment({ ...resumeCardLine(current, elapsed, clockLeft.current), startedAt: now });
      }
    }
    prevTail.current = tailActive;
    prevHovered.current = hovered;
  }, [hovered, tailActive, scrollDone, lifetimeMs, scrollElapsedMs, tailMs]);
  useEffect(() => {
    let frame = 0;
    let timer = 0;
    const update = () => {
      const now = Date.now();
      setFraction(cardLineFraction(segment, now - segment.startedAt) * enterAt(now));
    };
    update();
    if (!Number.isFinite(segment.durationMs)) {
      // Frozen under the pointer: only the arriving stretch still moves.
      if (enterAt(Date.now()) < 1) {
        const tick = () => {
          update();
          if (enterAt(Date.now()) < 1) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      }
    } else {
      const remaining = segment.durationMs - (Date.now() - segment.startedAt);
      const warning = Math.min(segment.warningMs, segment.durationMs);
      if (remaining > 0) {
        const tick = () => {
          update();
          if (Date.now() - segment.startedAt < segment.durationMs) frame = requestAnimationFrame(tick);
          else setFraction(0);
        };
        // Sleep until the warning stretch (or the arriving one ends) instead of redrawing a still line.
        const sleep = enterAt(Date.now()) < 1 ? 0 : remaining - warning;
        if (sleep > 0) timer = window.setTimeout(() => { frame = requestAnimationFrame(tick); }, sleep);
        else frame = requestAnimationFrame(tick);
      }
    }
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
    // enterAt reads only mount-time values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segment]);
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute bottom-[3px] h-[2px] rounded-full"
      style={{ left: PAD + 8, right: PAD + 8, background: tint, transformOrigin: "50% 50%", transform: `scaleX(${fraction})`, opacity: fraction < 1 ? 0.25 + 0.6 * fraction : 0.85 }}
    />
  );
}

function CardBody({ spec, column, textW, tint }: { spec: CardSpec; column: number; textW: number; tint: string }) {
  const [hovered, setHovered] = useState(false);
  const [textHovered, setTextHovered] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const id = useId();
  const onHover = useRef(spec.onHover);
  onHover.current = spec.onHover;
  const onScrollDone = useRef(spec.onScrollDone);
  onScrollDone.current = spec.onScrollDone;
  const onScrollRuns = useRef(spec.onScrollRuns);
  onScrollRuns.current = spec.onScrollRuns;
  const onLayout = useRef(spec.onLayout);
  onLayout.current = spec.onLayout;
  useEffect(() => {
    onLayout.current?.(textW, column);
  }, [textW, column]);
  const still = useStill();
  // The scroll runs on under the pointer only where the card asks for it and there is a scroll to
  // run: a text that fits, or reduced motion, holds clock and line under the pointer as before.
  const scrolling = !!spec.hoverScrolls && !!spec.text && textW > column + 0.5 && !still;
  useEffect(() => {
    onScrollRuns.current?.(scrolling);
    return () => onScrollRuns.current?.(false);
  }, [scrolling]);
  const scrollElapsedAtMount = useRef(spec.scrollElapsedMs ?? spec.elapsedMs ?? 0);
  // One marquee lap (cycles.ts: 1.5 s rest, the overflow at the card's speed, 1.5 s rest).
  const periodMs = 3000 + ((textW - column) / (spec.speed ?? 24)) * 1000;
  // A mount that arrives after the scroll already ended (covered while it finished, or mid-tail)
  // starts done, with the text at its end, instead of replaying the lap or its closing stretch.
  const [scrollDone, setScrollDone] = useState(() => spec.tailElapsedMs != null || (scrolling && scrollElapsedAtMount.current >= periodMs));
  // The tail stands once it begins, on this mount or an earlier one (the owner's tailElapsedMs);
  // leaving and returning does not restart it, as the clock's tail does not.
  const [tailActive, setTailActive] = useState(() => spec.tailElapsedMs != null);
  useEffect(() => {
    if (!scrolling || !spec.lifetimeMs || spec.tailElapsedMs != null) return;
    const timer = window.setTimeout(() => {
      setScrollDone(true);
      if (onScrollDone.current?.()) setTailActive(true);
    }, Math.max(0, periodMs - scrollElapsedAtMount.current));
    return () => window.clearTimeout(timer);
  }, [scrolling, spec.lifetimeMs, spec.tailElapsedMs, periodMs]);
  // The tail begins when the scroll ends under the pointer, or when the pointer arrives after it ended.
  useEffect(() => {
    if (scrollDone && hovered) setTailActive(true);
  }, [scrollDone, hovered]);
  useEffect(() => {
    // A remount under a pointer that never moved gets no enter; a card closed or covered under the
    // pointer sends no leave, so the hold ends on unmount too and must not outlive the card.
    if (root.current?.matches(":hover")) {
      setHovered(true);
      onHover.current?.(true, id);
    }
    return () => onHover.current?.(false, id);
  }, [id]);
  const hover = (on: boolean) => {
    setHovered(on);
    spec.onHover?.(on, id);
  };
  return (
    <span
      ref={root}
      // A card with a clock of its own takes the pointer over its whole area, gaps included, so the
      // hold does not flicker between its buttons; the click still bubbles to the notch.
      className={`relative flex h-full w-full items-center ${spec.onHover ? "pointer-events-auto" : ""}`}
      style={{ gap: GAP, paddingInline: PAD }}
      onPointerEnter={() => hover(true)}
      onPointerLeave={() => hover(false)}
    >
      <button
        className="pointer-events-auto flex h-full min-w-0 items-center text-start"
        style={{ gap: GAP }}
        onClick={spec.onOpen}
        tabIndex={spec.onOpen ? 0 : -1}
        data-notice-open={spec.hoverOpen ? "" : undefined}
        ref={(el) => void (el && spec.hoverOpen && hoverOpens.set(el, spec.hoverOpen))}
      >
        {spec.image ?? (
          <span className="flex shrink-0 items-center justify-center rounded-full" style={{ width: ICON_BOX, height: ICON_BOX, color: tint, background: `color-mix(in srgb, ${tint} 20%, transparent)` }}>
            {spec.icon}
          </span>
        )}
        <span
          className="flex min-w-0 flex-col justify-center"
          style={{ width: column }}
        >
          <span dir="auto" className="truncate text-footnote font-semibold text-label">{spec.title}</span>
          {spec.text && <CardText text={spec.text} textWidth={textW} width={column} read={!!spec.read} speed={spec.speed} busy={spec.busy} paused={spec.hoverScrolls ? false : textHovered} stay={!!spec.hoverScrolls} elapsedMs={spec.scrollElapsedMs ?? spec.elapsedMs} onHover={setTextHovered} />}
        </span>
      </button>
      {spec.actions && <span className="flex shrink-0 items-center gap-1.5">{spec.actions}</span>}
      {/* The notice's colour along the bottom edge. */}
      {!spec.plain && (spec.lifetimeMs && spec.lifetimeMs >= 4000 ? (
        scrolling ? (
          <ScrollLifetimeLine
            key={spec.lifetimeMs}
            tint={tint}
            lifetimeMs={spec.lifetimeMs}
            clockElapsedMs={spec.elapsedMs ?? 0}
            scrollElapsedMs={scrollElapsedAtMount.current}
            hovered={hovered}
            scrollDone={scrollDone}
            tailActive={tailActive}
            tailMs={spec.tailMs ?? 4000}
            tailElapsedMs={spec.tailElapsedMs ?? null}
            tailFraction={spec.tailFraction ?? null}
            onTailStart={spec.onTailStart}
          />
        ) : (
          <LifetimeLine key={spec.lifetimeMs} ms={spec.lifetimeMs} elapsedMs={spec.elapsedMs ?? 0} tint={tint} paused={spec.onHover ? hovered : textHovered} />
        )
      ) : (
        <motion.span
          aria-hidden
          className="pointer-events-none absolute bottom-[3px] h-[2px] rounded-full"
          style={{ left: PAD + 8, right: PAD + 8, background: tint, transformOrigin: "50% 50%" }}
          initial={{ opacity: 0, transform: "scaleX(0)" }}
          animate={{ opacity: 0.85, transform: "scaleX(1)" }}
          transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1], delay: 0.12 }}
        />
      ))}
    </span>
  );
}

export function noticeCard(spec: CardSpec, max: number): { width: number; height: number; key: string; body: ReactNode } {
  const lead = spec.image ? (spec.imageWidth ?? ICON_BOX) : ICON_BOX;
  const actions = spec.actions ? GAP + (spec.actionsWidth ?? 0) : 0;
  // The title is semibold, wider than the row's medium.
  const titleW = measureText(spec.title, ROW_FONT.replace(/^500/, "600")), textW = spec.text ? measureText(spec.text, CAPTION_FONT) : 0;
  const room = Math.max(TEXT_MIN, Math.min(TEXT_MAX, max - 2 * PAD - lead - GAP - actions));
  const column = Math.min(room, Math.max(titleW, textW + (spec.busy ? DOTS_W : 0)));
  const tint = spec.color ?? tintOf(spec.hue);
  return {
    width: 2 * PAD + lead + GAP + column + actions,
    height: CARD_H,
    key: spec.key,
    body: <CardBody spec={spec} column={column} textW={textW} tint={tint} />,
  };
}
