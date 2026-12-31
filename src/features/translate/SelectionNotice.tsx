import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowsOutSimple, CheckCircle, Copy, Translate, WarningCircle, X } from "../../ui/iconset";
import { BusyDots } from "../../ui/BusyDots";
import { NOTICE_BUTTON, NoticeButton, useNoticeHover } from "../../notch/row/NoticeButton";
import { noticeCard } from "../../notch/row/NoticeCard";
import { t } from "../../i18n";
import { settings } from "../../settings/store";
import { openOn } from "../../notch/nav";
import { SELECTION_TAIL_MS, dismissSelection, pauseSelectionCard, pendingSelection, selectionCard, selectionCardScrollDone, selectionCardScrollMs, selectionCardScrollRuns, selectionCardShownMs, selectionCardTailElapsedMs, selectionCardTailFraction, selectionCardTailStart, selectionPanel, correctSelectionCardMs, type SelectionCard } from "./card";
import { pendingFromCard } from "./card";
import { cardMsFor } from "./cardLimits";
import { showOwnCopyNotice } from "../status/store";

/**
 * A selection translation in the closed notch: the source as the title, the translation scrolling
 * through once under it (selection.ts times the card to that lap, then it goes). Copy takes the
 * whole translation, not the card's capped share, and says so in the closed notch; expand (or
 * clicking the card) opens the tool. The error card copies and opens the same way, so a failure
 * can be read whole and handed to whoever fixes it. The busy card opens too (the panel shows
 * its source at once and the answer lands there), but copies nothing yet; its close button
 * cancels the translation instead.
 */
export function selectionNotice(card: SelectionCard, max: number) {
  const busy = card.state === "busy";
  const buttons = busy ? 2 : 3;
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
      // Back from behind a higher notice, the scroll and the bottom line resume where they left off.
      elapsedMs: selectionCardShownMs(),
      scrollElapsedMs: selectionCardScrollMs(),
      // The whole card under the pointer holds its clock, not only its buttons, while the scroll
      // runs on to its end; then the tail counts down and the card goes (selection.ts).
      onHover: (hovered, id) => pauseSelectionCard(`hover:${id}`, hovered),
      hoverScrolls: true,
      onScrollRuns: (running) => selectionCardScrollRuns(card.id, card.state, running),
      onScrollDone: selectionCardScrollDone,
      tailMs: SELECTION_TAIL_MS,
      // The tail stands in selection.ts, not in the card's mount: shown again mid-tail, the line
      // resumes from the tail's own elapsed time and starting fraction.
      tailElapsedMs: selectionCardTailElapsedMs(),
      tailFraction: selectionCardTailFraction(),
      onTailStart: selectionCardTailStart,
      // Timed to the marquee's own numbers once drawn: the measured text width in the actual
      // column, which on a narrow row is well under the widest column the estimate assumed.
      onLayout: busy ? undefined : (textW, column) => correctSelectionCardMs(card.id, card.state, cardMsFor(textW, column, settings.get().translate.cardSpeed)),
      onOpen: () => openSelection(card),
      actionsWidth: buttons * NOTICE_BUTTON + (buttons - 1) * 6,
      actions: (
        <span className="flex items-center gap-1.5">
          {!busy && <CopyButton card={card} />}
          <ExpandButton
              // An error card opens on the whole failure, not a translation: its label says no more than that.
              label={card.state === "done" && card.truncated ? t("Ganze Übersetzung im Werkzeug öffnen") : t("Im Werkzeug öffnen")}
              onClick={() => openSelection(card)}
          />
          <NoticeButton label={t("Schließen")} onClick={() => dismissSelection(card.id)}>
            <X size={12} weight="bold" />
          </NoticeButton>
        </span>
      ),
    },
    max,
  );
}

/**
 * Copy the whole translation (or the whole failure). Copied, the card goes, so the closed notch can
 * show the "Text copied" alert: it ranks below the card, which would otherwise cover it until it
 * expires. A card since replaced by a newer translation stays, and no alert is queued behind it to
 * surface stale once it goes. A copy that fails keeps the card (the text is still only there)
 * and says so on the button itself, where the alert would be covered by the card it belongs to.
 */
function CopyButton({ card }: { card: SelectionCard }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed) return;
    const timer = window.setTimeout(() => setFailed(false), 1600);
    return () => window.clearTimeout(timer);
  }, [failed]);
  const copy = () => {
    // Already replaced: copying the old card's text would leave the clipboard holding an
    // answer the user no longer sees, mistaken for the new card's.
    if (selectionCard.get()?.id !== card.id) return;
    void navigator.clipboard.writeText(card.full ?? card.text).then(
      () => {
        // Replaced while the copy was in flight: the clipboard holds this card's text, and
        // the copied notice still says so, without taking the newer card down.
        if (selectionCard.get()?.id === card.id) dismissSelection(card.id);
        showOwnCopyNotice(true);
      },
      () => {
        if (selectionCard.get()?.id === card.id) setFailed(true);
        else showOwnCopyNotice(false);
      },
    );
  };
  return (
    <NoticeButton label={failed ? t("Kopieren fehlgeschlagen") : t("Kopieren")} onClick={copy}>
      {failed ? <X size={12} weight="bold" className="text-red" /> : <Copy size={12} weight="bold" />}
    </NoticeButton>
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

/**
 * Open the tool on the card's whole text, held in memory there (pendingSelection) so the saved draft
 * behind it is untouched, and take the card down. The tool may be off (the shortcut stands alone),
 * so it stays among the visible tools for this open only (selectionPanel, Notch.tsx); both go when
 * the panel closes. Set before openOn, so the panel's first render already shows the tool.
 */
function openSelection(card: SelectionCard) {
  // A click meant for a card since replaced, or since turned from busy to its answer, must
  // not expand the stale text over the newer card or cancel its run.
  const current = selectionCard.get();
  if (!current || current.id !== card.id || current.state !== card.state) return;
  pendingSelection.set(pendingFromCard({ ...card, state: card.state }));
  selectionPanel.set(true);
  // A busy card stays: dismissing it would cancel the run whose answer the panel is
  // waiting for. It is hidden behind the open panel and lands in the pending state;
  // closing the panel first leaves the run going and its answer comes back as a card.
  if (card.state !== "busy") dismissSelection(card.id);
  openOn("translate");
}

/**
 * The same translation on a side edge, where the column has no room for the card's text: the state as an
 * icon (translating with its animated dots, done, failed). A click opens the tool, as the card
 * does, busy icon included; cancelling is the card's close button, not a click here. Unlike the
 * passive text notices that stay off the column, this one is an answer the user is waiting for,
 * so its state must show there too.
 */
export function selectionColumn(card: SelectionCard): { w: number; h: number; draw: () => ReactNode } {
  return { w: 17, h: card.state === "busy" ? 24 : 20, draw: () => <SelectionColumnButton card={card} /> };
}

/**
 * The side icon itself. The pointer on it holds the card's clock, as on the top edge's card: the
 * tooltip is the text here, and it must not go while it is being read or reached for. There is no
 * scroll on this edge, so the hold is the short card's kind, without a tail, but it is capped:
 * a pointer parked on the icon must not hold the card, and the notices behind it, without end.
 */
const COLUMN_HOLD_MAX_MS = 30_000;
function SelectionColumnButton({ card }: { card: SelectionCard }) {
  const busy = card.state === "busy";
  const label = card.text;
  const root = useRef<HTMLButtonElement>(null);
  const id = useId();
  const holdTimer = useRef<number | undefined>(undefined);
  const hold = (on: boolean) => {
    window.clearTimeout(holdTimer.current);
    pauseSelectionCard(`hover:${id}`, on);
    if (on) holdTimer.current = window.setTimeout(() => pauseSelectionCard(`hover:${id}`, false), COLUMN_HOLD_MAX_MS);
  };
  useEffect(() => {
    // A remount under a pointer that never moved gets no enter; unmounting under it sends no leave.
    if (root.current?.matches(":hover")) hold(true);
    return () => {
      window.clearTimeout(holdTimer.current);
      pauseSelectionCard(`hover:${id}`, false);
    };
    // hold reads only the mount's id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return (
    <button
      ref={root}
      aria-label={label}
      title={label}
      className="pointer-events-auto flex flex-col items-center justify-center"
      style={{ gap: 4, color: card.state === "error" ? "var(--color-red)" : card.state === "done" ? "var(--color-green)" : "var(--accent)" }}
      onPointerEnter={() => hold(true)}
      onPointerLeave={() => hold(false)}
      onClick={() => openSelection(card)}
    >
      {busy ? <Translate size={17} weight="fill" /> : card.state === "done" ? <CheckCircle size={17} weight="fill" /> : <WarningCircle size={17} weight="fill" />}
      {busy && <BusyDots />}
    </button>
  );
}
