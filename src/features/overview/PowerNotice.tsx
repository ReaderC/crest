import { NOTICE_BUTTON, NOTICE_BUTTON_PAD, NoticeButton } from "../../notch/row/NoticeButton";
import { noticeCard } from "../../notch/row/NoticeCard";
import { measureText } from "../../notch/row/measure";
import { openOn } from "../../notch/nav";
import { t } from "../../i18n";
import { settings } from "../../settings/store";
import { useSecondTick } from "../timer/store";
import { keycaps } from "../window/hotkeys";
import { keyText } from "../window/keyText";
import { hotkeyStatus } from "../window/store";
import { failure, powerButtonInfo } from "./powerButtonInfo";
import { powerTimerFraction, type PowerTimer, type PowerWarning } from "./powerTimer";
import { cancelPowerTimer, powerWarning, type PowerRefusal } from "./store";

/** Width of the closed row's ring part (#159). */
export const POWER_RING = 16;
const STROKE = 1.75, ICON = 9;

/**
 * The scheduled action's icon in a ring that empties as the time runs out: orange, red in the last minute.
 * Ticks once a second on its own, so only the ring redraws.
 */
export function PowerTimerRing({ timer }: { timer: PowerTimer }) {
  useSecondTick(true, timer.endsAt % 1000);
  const now = Date.now();
  const info = powerButtonInfo(timer.action);
  const I = info.icon;
  const r = POWER_RING / 2 - STROKE / 2, c = 2 * Math.PI * r;
  const f = powerTimerFraction(timer, now);
  const color = timer.endsAt - now <= 60_000 ? "var(--color-red)" : "var(--color-orange)";
  return (
    <span className="relative flex shrink-0 items-center justify-center" style={{ width: POWER_RING, height: POWER_RING, color }} aria-label={t("Planen: {action}", { action: info.label })}>
      <svg width={POWER_RING} height={POWER_RING} viewBox={`0 0 ${POWER_RING} ${POWER_RING}`} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={POWER_RING / 2} cy={POWER_RING / 2} r={r} fill="none" stroke="var(--color-fill-3)" strokeWidth={STROKE} />
        <circle
          cx={POWER_RING / 2}
          cy={POWER_RING / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={`${c * f} ${c}`}
        />
      </svg>
      <I size={ICON} weight="bold" />
    </span>
  );
}

/** The warning to show now, published by the power timer's 1 s interval in store.ts (no long timeout that drifts across sleep). */
export function usePowerWarning(): PowerWarning | null {
  return powerWarning.use();
}

/**
 * A scheduled power action about to run, as a card in the closed notch: at each mark (5 min, 2 min, 1 min, 30 s) for a few
 * seconds, then for the last 10 s a countdown that stays until it runs. Cancel stops it in one click; a `hidden` notch, out only for the
 * card, lets every click through to the app under it (display.rs `display_alert`), so there it names the shortcut that opens Crest.
 */
export function powerNotice(timer: PowerTimer, w: PowerWarning, max: number, hidden: boolean) {
  const info = powerButtonInfo(timer.action);
  const I = info.icon;
  const cancel = t("Abbrechen");
  const when = w.seconds >= 60 ? t("in {m} Min.", { m: Math.round(w.seconds / 60) }) : t("in {n} Sek.", { n: w.seconds });
  const pill = Math.min(110, measureText(cancel)) + 2 * NOTICE_BUTTON_PAD;
  // Not one another app holds: it would not open Crest.
  const keys = hidden && hotkeyStatus.get().open === "active" ? keycaps(settings.get().behavior.hotkeys.open).map(keyText).join("+") : "";
  return noticeCard(
    {
      // The countdown keeps one key, so its seconds change in place; each mark is a card of its own.
      key: w.final ? `power:${timer.endsAt}:final` : `power:${timer.endsAt}:${w.seconds}`,
      icon: <I size={16} weight="fill" />,
      hue: w.final ? "red" : "orange",
      title: w.final ? info.label : `${info.label} · ${when}`,
      // The keys as an isolate: they stand left to right within an Arabic sentence and would swap its two halves.
      text: keys ? t("Zum Abbrechen mit {keys} öffnen", { keys: "\u2066" + keys + "\u2069" }) : t("Geplante Aktion"),
      onOpen: () => openOn("overview"),
      actionsWidth: (w.final ? NOTICE_BUTTON : 0) + (w.final && !hidden ? 6 : 0) + (hidden ? 0 : pill),
      actions: (w.final || !hidden) && (
        <>
          {w.final && (
            <span
              key={w.seconds}
              className="tabular flex shrink-0 items-center justify-center rounded-full text-footnote font-semibold text-red"
              style={{ width: NOTICE_BUTTON, height: NOTICE_BUTTON, background: "color-mix(in srgb, var(--color-red) 18%, transparent)" }}
              aria-live="assertive"
            >
              {w.seconds}
            </span>
          )}
          {!hidden && (
            <NoticeButton wide label={cancel} onClick={cancelPowerTimer}>
              <span className="truncate text-footnote font-medium" style={{ maxWidth: 110 }}>{cancel}</span>
            </NoticeButton>
          )}
        </>
      ),
    },
    max,
  );
}

/** A power action the system refused: the PC is still on, and nobody may have been there to see why. A click opens Overview. */
export function powerRefusedNotice({ action, error }: PowerRefusal, max: number) {
  const { icon: I, label } = powerButtonInfo(action);
  return noticeCard({ key: "power:refused", icon: <I size={16} weight="fill" />, hue: "red", title: label, text: failure(error), onOpen: () => openOn("overview") }, max);
}
