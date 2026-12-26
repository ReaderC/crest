import { ArrowsOutSimple, Copy, Translate, X } from "../../ui/iconset";
import { NOTICE_BUTTON, NoticeButton, useNoticeHover } from "../../notch/row/NoticeButton";
import { noticeCard } from "../../notch/row/NoticeCard";
import { openOn } from "../../notch/nav";
import { t } from "../../i18n";
import { settings } from "../../settings/store";
import { dismissSelection, selectionPanel, type SelectionCard } from "./selection";

/**
 * A translation in the closed notch — the selection's, or one started by hand in the tool and left running:
 * the source as the title, the translation scrolling through once under it (selection.ts times the card to
 * that lap, then it goes). Clicking the card (or expand) opens the tool with the whole text; copy takes the
 * whole translation, not the card's capped share. The error card opens and copies the same way, so a failure
 * can be read whole and handed to whoever fixes it. Only the busy card does not open: there is nothing whole
 * to show yet, and its close button cancels the translation instead.
 */
export function selectionNotice(card: SelectionCard, max: number) {
  const done = card.state === "done";
  const openable = card.state !== "busy";
  const buttons = openable ? 3 : 1;
  const open = () => {
    dismissSelection(true);
    // The tool may be off (the shortcut stands alone): keep it visible for this open (selection.ts).
    selectionPanel.set(true);
    openOn("translate");
  };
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
      text: card.state === "busy" ? card.text.replace(/\s*…$/, "") : card.text,
      busy: card.state === "busy",
      speed: settings.get().translate.cardSpeed,
      lifetimeMs: card.ms,
      onOpen: openable ? open : undefined,
      actionsWidth: buttons * NOTICE_BUTTON + (buttons - 1) * 6,
      actions: (
        <>
          {openable && (
            <NoticeButton label={t("Kopieren")} onClick={() => void navigator.clipboard.writeText(done ? (card.full ?? card.text) : card.text).catch(() => {})}>
              <Copy size={12} weight="bold" />
            </NoticeButton>
          )}
          {openable && <ExpandButton label={card.truncated ? t("Ganze Übersetzung im Werkzeug öffnen") : t("Im Werkzeug öffnen")} onClick={open} />}
          <NoticeButton label={t("Schließen")} onClick={() => dismissSelection()}>
            <X size={12} weight="bold" />
          </NoticeButton>
        </>
      ),
    },
    max,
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
