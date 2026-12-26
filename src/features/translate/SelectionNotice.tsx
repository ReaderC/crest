import { ArrowsOutSimple, Copy, Translate, X } from "../../ui/iconset";
import { NOTICE_BUTTON, NoticeButton } from "../../notch/row/NoticeButton";
import { noticeCard } from "../../notch/row/NoticeCard";
import { openOn } from "../../notch/nav";
import { t } from "../../i18n";
import { dismissSelection, pendingSelection, type SelectionCard } from "./selection";

/**
 * The selection's translation in the closed notch: the source as the title, the translation scrolling through
 * once under it (selection.ts times the card to that lap, then it goes). Clicking the card (or expand) opens
 * the tool with the whole text; copy takes the whole translation, not the card's capped share. The busy and
 * error cards do not open: there is nothing whole to show yet.
 */
export function selectionNotice(card: SelectionCard, max: number) {
  const done = card.state === "done";
  const buttons = done ? 3 : 1;
  const open = () => {
    dismissSelection();
    openOn("translate");
  };
  return noticeCard(
    {
      key: `translate:${card.id}:${card.state}`,
      icon: <Translate size={16} weight="fill" />,
      hue: "cyan",
      title: card.source.replace(/\s+/g, " ").trim() || t("Übersetzen"),
      text: card.text,
      onOpen: done ? open : undefined,
      actionsWidth: buttons * NOTICE_BUTTON + (buttons - 1) * 6,
      actions: (
        <>
          {done && (
            <NoticeButton label={t("Kopieren")} onClick={() => void navigator.clipboard.writeText(pendingSelection.get()?.text ?? card.text).catch(() => {})}>
              <Copy size={12} weight="bold" />
            </NoticeButton>
          )}
          {done && (
            <NoticeButton label={card.truncated ? t("Ganze Übersetzung im Werkzeug öffnen") : t("Im Werkzeug öffnen")} onClick={open}>
              <ArrowsOutSimple size={12} weight="bold" />
            </NoticeButton>
          )}
          <NoticeButton label={t("Schließen")} onClick={dismissSelection}>
            <X size={12} weight="bold" />
          </NoticeButton>
        </>
      ),
    },
    max,
  );
}
