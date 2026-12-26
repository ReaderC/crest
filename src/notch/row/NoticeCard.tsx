import { useState, type MouseEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { HUE_PALETTE } from "../../features/themes/themes";
import type { Hue } from "../../features/themes/hues";
import { CAPTION_FONT, ROW_FONT, measureText } from "./measure";
import { BusyDots } from "../../ui/BusyDots";
import { Marquee } from "./Marquee";
import { hoverOpens } from "./noticeOpen";

/*
 * A notice as a card in the closed notch: its icon in a circle tinted with the notice's colour, a title,
 * a line of text and buttons on the right, and (unless `plain`) a line of the same colour along the bottom edge.
 * The notch grows to CARD_H while one shows (NoticeLayer reports the height, Notch.tsx takes it).
 */

/** Designed height of a card, like the row's 30 (drawn at the notch's content scale). */
export const CARD_H = 46;
/** The icon's box; an app's own icon (NoticePop, AskNotice) has the same size. */
export const ICON_BOX = 28;
const GAP = 10, PAD = 6, TEXT_MAX = 300, TEXT_MIN = 120;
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
  /** No colour line along the bottom edge: an app's notice, whose icon already says where it comes from (issue #31). */
  plain?: boolean;
  /** The card goes by itself after this long: the bottom line shrinks away over its last two seconds, warning of the close. */
  lifetimeMs?: number;
}

/** The light shade of a hue: the card always sits on the black notch. */
export function tintOf(hue: Hue): string {
  return HUE_PALETTE[hue][0];
}

/** The scrolling line: it stops under the pointer, and a text to be read has its whole text as a tooltip. */
function CardText({ text, textWidth, width, read, speed, busy }: { text: string; textWidth: number; width: number; read: boolean; speed?: number; busy?: boolean }) {
  const [hovered, setHovered] = useState(false);
  return (
    <span className="flex h-[15px] items-center text-label-2" title={read ? text : undefined} onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
      {/* Busy, the text's box shrinks to the text itself when it fits, so the dots sit right after it instead of
          at the far edge of a column the title stretched; a text too wide still gets the whole room to scroll in. */}
      <Marquee text={text} textWidth={textWidth} width={busy ? Math.min(textWidth, width - DOTS_W) : width} paused={hovered} once={!read} speed={speed} className="text-caption font-medium text-label-2" />
      {busy && (
        <span className="flex shrink-0 ps-[3px]" style={{ width: DOTS_W }}>
          <BusyDots />
        </span>
      )}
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
    body: (
      <span className="relative flex h-full w-full items-center" style={{ gap: GAP, paddingInline: PAD }}>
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
          <span className="flex min-w-0 flex-col justify-center" style={{ width: column }}>
            <span dir="auto" className="truncate text-footnote font-semibold text-label">{spec.title}</span>
            {spec.text && <CardText text={spec.text} textWidth={textW} width={column} read={!!spec.read} speed={spec.speed} busy={spec.busy} />}
          </span>
        </button>
        {spec.actions && <span className="flex shrink-0 items-center gap-1.5">{spec.actions}</span>}
        {/* The notice's colour along the bottom edge, drawn out from the middle as the card arrives. A card with a
            lifetime (lifetimeMs) draws it back in over the last two seconds, so the close is seen coming and the
            card can still be clicked open for the whole text. */}
        {!spec.plain && (spec.lifetimeMs && spec.lifetimeMs >= 4000 ? (
          <motion.span
            aria-hidden
            className="pointer-events-none absolute bottom-[3px] h-[2px] rounded-full"
            style={{ left: PAD + 8, right: PAD + 8, background: tint, transformOrigin: "50% 50%" }}
            initial={{ opacity: 0, transform: "scaleX(0)" }}
            animate={{ opacity: [0, 0.85, 0.85, 0.25], transform: ["scaleX(0)", "scaleX(1)", "scaleX(1)", "scaleX(0)"] }}
            transition={{ duration: spec.lifetimeMs / 1000, times: [0, 0.62 / (spec.lifetimeMs / 1000), (spec.lifetimeMs - 2000) / spec.lifetimeMs, 1], ease: "linear" }}
          />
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
    ),
  };
}
