import { AnimatePresence, motion } from "motion/react";
import { springs } from "../../design/motion";
import { t } from "../../i18n";
import { settings } from "../../settings/store";
import { useDiscord } from "../discord/store";
import { privacy } from "./store";

/** Dot size and the space between two dots. */
const DOT = 6, DOT_GAP = 5;
export const dotsWidth = (n: number) => (n > 0 ? n * DOT + (n - 1) * DOT_GAP : 0);

/** The dots on now: red = screen recorded or streamed, green = mic or camera in use (call, Discord). Empty while the setting is off. */
export function usePrivacyDots(): ("red" | "green")[] {
  const enabled = settings.use((s) => s.privacyDots);
  const p = privacy.use();
  const heard = useDiscord((s) => !!s.call && !s.call.mute);
  const talk = p.mic || p.camera || heard;
  return enabled ? [p.screen && ("red" as const), talk && ("green" as const)].filter((d): d is "red" | "green" => !!d) : [];
}

/** Dots like on iPhone, in a row. While you talk in a Discord call, the green dot glows. */
export function Dots({ dots }: { dots: ("red" | "green")[] }) {
  const speaking = useDiscord((s) => s.call?.speaking === true);
  return (
    <div className="pointer-events-none flex items-center" style={{ gap: DOT_GAP }}>
      <AnimatePresence>
        {dots.map((color) => (
          <motion.span
            key={color}
            className="privacy-dot shrink-0 rounded-full"
            role="status"
            aria-label={color === "red" ? t("Bildschirm wird aufgenommen") : t("Mikrofon oder Kamera aktiv")}
            data-pulse={color === "green" && speaking ? true : undefined}
            style={{ width: DOT, height: DOT, backgroundColor: `var(--color-${color})`, ["--dot" as string]: `var(--color-${color})` }}
            initial={{ opacity: 0, transform: "scale(0.9)" }}
            animate={{ opacity: 1, transform: "scale(1)" }}
            exit={{ opacity: 0, transform: "scale(0.9)" }}
            transition={springs.snappy}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}

/** The open notch: the dots a bit right of the imagined camera in the middle, clear of the header's title and buttons. Closed, the row shows them at its end.
 *  `centered`: in the middle of the shape (the dimmed column on a side edge is too narrow for the offset).
 *  `beside`: their centre, in px right of the shape's middle, where a notice card covers the row's own dots. */
export function PrivacyDots({ centered = false, beside }: { centered?: boolean; beside?: number }) {
  const dots = usePrivacyDots();
  return (
    <div
      className={`pointer-events-none absolute flex items-center ${centered ? "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" : beside !== undefined ? "top-0 left-1/2 h-[30px] -translate-x-1/2" : "top-0 left-1/2 ml-[24px] h-[30px]"}`}
      style={beside !== undefined && !centered ? { marginLeft: beside } : undefined}
    >
      <Dots dots={dots} />
    </div>
  );
}
