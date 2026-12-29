import { useEffect, type ReactNode } from "react";
import { ArrowsOutSimple, CheckCircle, Copy, Translate, WarningCircle, X } from "../../ui/iconset";
import { BusyDots } from "../../ui/BusyDots";
import { NOTICE_BUTTON, NoticeButton, useNoticeHover } from "../../notch/row/NoticeButton";
import { noticeCard } from "../../notch/row/NoticeCard";
import { openOn } from "../../notch/nav";
import { t } from "../../i18n";
import { settings } from "../../settings/store";
import { dismissSelection, pauseSelectionCard, selectionPanel, type SelectionCard } from "./selection";
import { showOwnCopyNotice } from "../status/store";

/**
 * A translation in the closed notch — the selection's, or one started by hand in the tool and left running:
 * the source as the title, the translation scrolling through once under it (selection.ts times the card to
 * that lap, then it goes). Clicking the card (or expand) opens the tool with the whole text; copy takes the
 * whole translation, not the card's capped share, and the card goes so the "Text copied" alert (which ranks
 * below it and would expire unseen behind it, failure included) can show. The error card opens and copies the same way, so a failure
 * can be read whole and handed to whoever fixes it. Only the busy card does not open: there is nothing whole
 * to show yet, and its close button cancels the translation instead.
 */
export function selectionNotice(card: SelectionCard, max: number) {
  const done = card.state === "done";
  const openable = card.state !== "busy";
  const buttons = openable ? 3 : 1;
  const open = openSelection;
  return noticeCard(
    {
      key: `translate:${card.id}:${card.state}`,
      icon: <Translate size={16} weight="fill" />,
      // Required by the card spec but never drawn: the colour below replaces it.
      hue: "cyan",
      // The theme's accent, not a fixed hue: the card follows the chosen theme (closed-notch ink sets --accent).
      color: "var(--accent)",
      title: card.source.replace(/\s+/g, " ").trim() || t("Übersetzen"),
      // The busy text's own ellipsis gives way to the card's animated dots (NoticeCard.tsx), so a long wait
      // still reads as working rather than stuck.
      text: (card.state === "busy" ? card.text.replace(/\s*…$/, "") : card.text) + (card.note && card.state !== "busy" ? ` (${card.note})` : ""),
      busy: card.state === "busy",
      speed: settings.get().translate.cardSpeed,
      lifetimeMs: card.ms,
      onOpen: openable ? open : undefined,
      actionsWidth: buttons * NOTICE_BUTTON + (buttons - 1) * 6,
      actions: (
        <CardActions>
          {openable && (
            <NoticeButton label={t("Kopieren")} onClick={() => void navigator.clipboard.writeText(done ? (card.full ?? card.text) : card.text).then(() => { dismissSelection(false, card.id); showOwnCopyNotice(); }, () => { dismissSelection(false, card.id); showOwnCopyNotice(false); })}>
              <Copy size={12} weight="bold" />
            </NoticeButton>
          )}
          {openable && <ExpandButton label={card.truncated ? t("Ganze Übersetzung im Werkzeug öffnen") : t("Im Werkzeug öffnen")} onClick={open} />}
          <NoticeButton label={t("Schließen")} onClick={() => dismissSelection()}>
            <X size={12} weight="bold" />
          </NoticeButton>
        </CardActions>
      ),
    },
    max,
  );
}

/** The card's buttons: the card's clock rests while the pointer is on them, and the rest ends on unmount too — a card closed or covered under the pointer sends no leave, and the pause must not outlive it. */
function CardActions({ children }: { children: ReactNode }) {
  useEffect(() => () => pauseSelectionCard("hover", false), []);
  return (
    <span
      className="flex items-center gap-1.5"
      onPointerEnter={() => pauseSelectionCard("hover", true)}
      onPointerLeave={() => pauseSelectionCard("hover", false)}
    >
      {children}
    </span>
  );
}

/**
 * The expand button: unlike a NoticeButton it must not stop the click, as the notch opens on the click bubbling
 * up to it (nav.openOn only names the tool). Hovering it still holds the hover-open back, so the panel does not
 * open on another tool under the pointer before the click lands.
 */
function ExpandButton({ label, onClick }: { label: string; onClick: () => void }) {
  const hover = useNoticeHover();
  return (
    <button
      aria-label={label}
      title={label}
      className="pressable pointer-events-auto flex shrink-0 items-center justify-center rounded-full bg-fill-2 text-label hover:bg-fill-3"
      style={{ width: NOTICE_BUTTON, height: NOTICE_BUTTON }}
      onPointerEnter={hover.onPointerEnter}
      onPointerLeave={hover.onPointerLeave}
      onClick={onClick}
    >
      <ArrowsOutSimple size={12} weight="bold" />
    </button>
  );
}

/** Open the tool on the card's whole text (the tool may be off — the shortcut stands alone — so keep it visible for this open). */
function openSelection() {
  dismissSelection(true);
  selectionPanel.set(true);
  openOn("translate");
}

/**
 * The same translation on a side edge, where the column has no room for the card's text: the state as an
 * icon — translating with its animated dots, done, failed — and a click that opens the tool with the whole
 * text, as the card's does. The busy icon cancels instead, like the busy card's close button: there is
 * nothing whole to show yet. Unlike the passive text notices that stay off the column, this one is an
 * answer the user is waiting for, so its state must show there too.
 */
export function selectionColumn(card: SelectionCard): { w: number; h: number; draw: () => ReactNode } {
  const busy = card.state === "busy";
  const label = busy ? card.text : card.state === "done" ? t("Im Werkzeug öffnen") : card.text;
  return {
    w: 17,
    h: busy ? 24 : 20,
    draw: () => (
      <button
        aria-label={label}
        title={label}
        className="pointer-events-auto flex flex-col items-center justify-center"
        style={{ gap: 4, color: card.state === "error" ? "var(--color-red)" : card.state === "done" ? "var(--color-green)" : "var(--accent)" }}
        onClick={(e) => {
          if (busy) {
            e.stopPropagation();
            dismissSelection();
          } else {
            openSelection();
          }
        }}
      >
        {busy ? <Translate size={17} weight="fill" /> : card.state === "done" ? <CheckCircle size={17} weight="fill" /> : <WarningCircle size={17} weight="fill" />}
        {busy && <BusyDots />}
      </button>
    ),
  };
}
