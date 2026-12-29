import { useEffect, type ReactNode } from "react";
import { ArrowsOutSimple, CheckCircle, Copy, Crop, Translate, WarningCircle, X } from "../../ui/iconset";
import { BusyDots } from "../../ui/BusyDots";
import { NOTICE_BUTTON, NoticeButton, useNoticeHover } from "../../notch/row/NoticeButton";
import { noticeCard } from "../../notch/row/NoticeCard";
import { openOn } from "../../notch/nav";
import { t } from "../../i18n";
import { settings } from "../../settings/store";
import { dismissOcrCard, ocrPanel, pauseOcrCard, type OcrCard } from "./store";
import { showOwnCopyNotice } from "../status/store";
import { sendOcrToTranslate } from "../translate/incoming";

/**
 * Recognised text in the closed notch: the tool's name as the title, the text scrolling
 * through once under it (store.ts times the card to that lap, then it goes). Clicking the
 * card (or expand) opens the tool with the whole text for editing; copy takes the whole
 * text, not the card's capped share, and says so in the notch (the card goes first: the
 * "Text copied" alert ranks below it and would expire unseen behind it, failure included); Translate hands the whole
 * text to the Translate tool (memory only, its draft untouched) and opens it there. The error card opens and
 * copies the same way. Only the busy card does not open: there is nothing whole to show
 * yet, and its close button cancels the read instead.
 */
export function ocrNotice(card: OcrCard, max: number) {
  const openable = card.state !== "busy";
  const buttons = card.state === "done" ? 4 : openable ? 3 : 1;
  return noticeCard(
    {
      key: `ocr:${card.id}:${card.state}`,
      icon: <Crop size={16} weight="fill" />,
      // Required by the card spec but never drawn: the colour below replaces it.
      hue: "teal",
      // The theme's accent, not a fixed hue: the card follows the chosen theme (closed-notch ink sets --accent).
      color: "var(--accent)",
      title: t("Texterkennung"),
      // The busy text's own ellipsis gives way to the card's animated dots (NoticeCard.tsx), so a long wait
      // still reads as working rather than stuck.
      text: card.state === "busy" ? card.text.replace(/\s*…$/, "") : card.text,
      busy: card.state === "busy",
      speed: settings.get().ocr.cardSpeed,
      lifetimeMs: card.ms,
      onOpen: openable ? openOcr : undefined,
      actionsWidth: buttons * NOTICE_BUTTON + (buttons - 1) * 6,
      actions: (
        <CardActions>
          {openable && (
            <NoticeButton label={t("Kopieren")} onClick={() => void navigator.clipboard.writeText(card.full ?? card.text).then(() => { dismissOcrCard(card.id); showOwnCopyNotice(); }, () => { dismissOcrCard(card.id); showOwnCopyNotice(false); })}>
              <Copy size={12} weight="bold" />
            </NoticeButton>
          )}
          {card.state === "done" && (
            <ExpandButton label={t("Übersetzen")} onClick={() => { dismissOcrCard(); sendOcrToTranslate(card.full ?? card.text, card.engine); openOn("translate"); }}>
              <Translate size={12} weight="bold" />
            </ExpandButton>
          )}
          {openable && <ExpandButton label={card.truncated ? t("Ganzer Text im Werkzeug öffnen") : t("Im Werkzeug öffnen")} onClick={openOcr} />}
          <NoticeButton label={t("Schließen")} onClick={() => dismissOcrCard()}>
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
  useEffect(() => () => pauseOcrCard("hover", false), []);
  return (
    <span
      className="flex items-center gap-1.5"
      onPointerEnter={() => pauseOcrCard("hover", true)}
      onPointerLeave={() => pauseOcrCard("hover", false)}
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
function ExpandButton({ label, onClick, children }: { label: string; onClick: () => void; children?: ReactNode }) {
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
      {children ?? <ArrowsOutSimple size={12} weight="bold" />}
    </button>
  );
}

/** Open the tool on the card's whole text, which already waits there (the tool may be off — the shortcut stands alone — so keep it visible for this open). */
function openOcr() {
  dismissOcrCard();
  ocrPanel.set(true);
  openOn("ocr");
}

/**
 * The same read on a side edge, where the column has no room for the card's text: the state as an
 * icon — recognising with its animated dots, done, failed — and a click that opens the tool with the whole
 * text, as the card's does. The busy icon cancels instead, like the busy card's close button.
 */
export function ocrColumn(card: OcrCard): { w: number; h: number; draw: () => ReactNode } {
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
        onPointerEnter={() => pauseOcrCard("hover", true)}
        onPointerLeave={() => pauseOcrCard("hover", false)}
        onClick={(e) => {
          if (busy) {
            e.stopPropagation();
            dismissOcrCard();
          } else {
            openOcr();
          }
        }}
      >
        {busy ? <Crop size={17} weight="fill" /> : card.state === "done" ? <CheckCircle size={17} weight="fill" /> : <WarningCircle size={17} weight="fill" />}
        {busy && <BusyDots />}
      </button>
    ),
  };
}
