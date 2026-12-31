import { invoke } from "@tauri-apps/api/core";
import { lang, t, tBackend } from "../../i18n";
import { isNative } from "../../platform/native";
import { alertsRevealNow } from "../../notch/revealer";
import { secrets, windowShell } from "../../platform/services";
import { settings } from "../../settings/store";
import { providerInfo, streamChat } from "../ask/providers";
import { offlineStatus, translateOffline } from "../now-playing/offlineEngine";
import { askReady } from "../taskbar/search/understand";
import { cardMs, cardText, emptyNoteKind, emptySelectionAction, joinLines, linesOf, MAX_CHARS, plan, providerPrompt, runSelection, sourceOf, targetOf } from "./logic";
import { CAPTION_FONT, measureText } from "../../notch/row/measure";
import { CARD_TEXT_MAX } from "./cardLimits";
import { clearSelectionCard, dismissSelection, pendingFromCard, pendingSelection, selectionCard, setSelectionRunCancel, showSelectionCard, type SelectionCard, type Via } from "./card";
import { presentingNow, privacy, snoozed } from "../privacy/store";
import { recording } from "../capture/store";

/*
 * Translate the selection: the shortcut (shell.rs) reads the text selected in the app in front,
 * UI Automation first, a simulated copy only as the fallback (selection.rs), and the same engines
 * as the tool translate it, the answer on a card in the closed notch (SelectionNotice.tsx) that
 * scrolls through it once and goes. Long answers are capped on the card. There is no other
 * trigger: no keyboard hook watches for a double
 * Ctrl+C, and the shortcut itself is unset until the user sets one.
 */



let nextId = 1;
/** The one selection translation running: a newer one takes its place and aborts it. */
let running: { id: number; stop: AbortController } | null = null;


/** If the open panel is still waiting untouched on a superseded run, move it to the replacement card so it does not spin forever. */
function followPending(oldId: number | undefined, next: SelectionCard) {
  if (oldId === undefined) return;
  const pending = pendingSelection.get();
  if (pending?.id === oldId && !pending.text && !pending.stale && !pending.error)
    pendingSelection.set(pendingFromCard(next));
}

/**
 * Start a selection translation, aborting the one before it. The busy card goes up at once; the
 * notch only draws it while closed.
 */
function beginTranslateRun(source: string): { id: number; stop: AbortController } {
  const prevId = running?.id;
  running?.stop.abort();
  const id = nextId++;
  const stop = new AbortController();
  running = { id, stop };
  setSelectionRunCancel(() => {
    if (running?.id === id) {
      running.stop.abort();
      running = null;
    }
  });
  const card: SelectionCard = { id, state: "busy", source, text: t("Wird übersetzt …"), truncated: false };
  followPending(prevId, card);
  showSelectionCard(card);
  return { id, stop };
}


/**
 * The card's life from its measured text width in the widest column; once drawn, the actual
 * column corrects it to the marquee's own numbers (SelectionNotice.tsx), so a narrow row or
 * wide-lettered text is not cut off mid-scroll.
 */
function timedMs(text: string): number {
  return cardMs(text, settings.get().translate.cardSpeed, { textW: measureText(text, CAPTION_FONT), column: CARD_TEXT_MAX });
}

/** An outcome card: the answer capped to the card's share and timed to its scroll, the failure capped wider, so more of it can be read. */
function outcomeCard(id: number, source: string, state: "done" | "error", text: string, via?: Via) {
  if (state === "done") {
    const capped = cardText(text, settings.get().translate.cardMax);
    showSelectionCard({ id, state, source, text: capped.text, full: text, truncated: capped.truncated, via }, timedMs(capped.text));
  } else {
    // A provider's error can echo the input or carry a whole endpoint answer: the card shows
    // a capped share of it.
    const capped = cardText(text, 320);
    showSelectionCard({ id, state, source, text: capped.text, full: text, truncated: capped.truncated }, timedMs(capped.text));
  }
}

/** The busy card becomes the answer; a card no longer this run's, or no longer busy, stays. */
function finishTranslateCard(id: number, text: string, via: Via) {
  const card = selectionCard.get();
  if (card?.id !== id || card.state !== "busy") return;
  // Expanded into the panel while busy: the answer lands there too (unless the source
  // was edited meanwhile), and the hidden card is cleared so closing the panel does not
  // pop up a result the user already saw or moved past.
  const pending = pendingSelection.get();
  if (pending?.id === id) {
    if (pending.source === card.source && !pending.text && !pending.stale && !pending.error)
      pendingSelection.set({ ...pending, text, via, stale: false });
    clearSelectionCard(id);
    return;
  }
  outcomeCard(id, card.source, "done", text, via);
}

/** The busy card becomes the failure; a card no longer this run's, or no longer busy, stays. */
function failTranslateCard(id: number, text: string) {
  const card = selectionCard.get();
  if (card?.id !== id || card.state !== "busy") return;
  const pending = pendingSelection.get();
  if (pending?.id === id) {
    if (pending.source === card.source && !pending.text && !pending.stale && !pending.error)
      pendingSelection.set({ ...pending, error: text, stale: false });
    clearSelectionCard(id);
    return;
  }
  outcomeCard(id, card.source, "error", text);
}


async function translate(id: number, source: string, stop: AbortController) {
  const s = settings.get();
  const ask = s.ask;
  // Every failure ends the busy card with an error card, wherever it is thrown; only a cancel (the card
  // dismissed, a newer translation) or a card that is no longer this one stays quiet.
  const fail = (text: string) => {
    if (selectionCard.get()?.id !== id) return;
    failTranslateCard(id, text);
  };
  let kind: Via | null = null;
  // One deadline for the whole run, key checks included: a hung key lookup must end on the
  // timeout card like a hung engine, not spin the busy card without end. The capture before
  // this is the shortcut's own and is not counted.
  const startedAt = Date.now();
  const leftMs = () => Math.max(0, 60_000 - (Date.now() - startedAt));
  try {
    const keyRun = await runSelection(
      () =>
        Promise.all([
          secrets.has(`ai.${ask.provider}`).catch(() => false),
          secrets.has("translate.deepl").catch(() => false),
        ]),
      stop,
      leftMs(),
    );
    if (keyRun.kind === "cancelled") return;
    if (keyRun.kind === "timeout") return fail(t("Zeitüberschreitung: keine Antwort nach 60 Sekunden"));
    if (keyRun.kind === "error") throw keyRun.error;
    const [askKey, deeplKey] = keyRun.text;
    // Cancelled or superseded while the keys were checked: the text goes nowhere.
    if (stop.signal.aborted) return;
    const config = { ...ask.configs[ask.provider], effort: "off" as const };
    const useProvider = s.translate.provider && askReady(ask.provider, config, askKey);
    const useDeepl = s.translate.deepl && isNative && deeplKey;
    const to = targetOf("", s.translate.target, lang());
    const from = sourceOf("auto", source);
    const p = plan(source, from, to, offlineStatus.get(), useProvider, useDeepl);
    if (p.kind === "too-long") return fail(t("Zu lang: höchstens {max} Zeichen", { max: MAX_CHARS }));
    if (p.kind === "same") return fail(t("Der Text ist schon auf {lang}", { lang: new Intl.DisplayNames([lang()], { type: "language" }).of(to) ?? to }));
    if (p.kind === "pick") return fail(t("Sprache nicht erkannt, bitte oben wählen"));
    // The tool starts switched off, and the shortcut works without it: pointing into it then is a dead end,
    // so a card that sends the user there first says where it is switched on. The provider switches are in
    // the settings either way.
    if (p.kind === "download")
      return fail(
        translateToolOn()
          ? t("Kein Übersetzer bereit: im Werkzeug „Übersetzen“ ein Modell laden oder einen Anbieter einschalten")
          : t("Kein Übersetzer bereit: in den Einstellungen unter „Übersetzen“ einen Anbieter einschalten oder das Werkzeug einschalten und ein Modell laden"),
      );
    // The entry already turned an empty selection away; this only narrows the plan to its engines.
    if (p.kind === "empty") return clearSelectionCard(id);
    kind = p.kind;
    const work = async (signal: AbortSignal): Promise<string> => {
      if (p.kind === "local") {
        const { lines, at } = linesOf(source);
        // The worker takes no signal (offlineEngine.ts as upstream has it): a cancelled
        // run's answer is dropped by runSelection, the task itself runs out in the queue.
        return joinLines(source, at, await translateOffline(p.pairs, lines));
      }
      if (p.kind === "deepl") return invoke<string>("translate_deepl", { text: source, from: p.from, to });
      let out = "";
      await streamChat(ask.provider, config, [{ role: "user", content: source }], (d) => (out += d), signal, providerPrompt(p.from, to));
      return out;
    };
    // The busy card has no timer of its own, and the engines' own limits are long (the provider reads for
    // 180 s, DeepL 30 s, the local worker none of its own): a selection gives up a minute after it
    // started, key checks counted, and says so.
    const run = await runSelection(work, stop, leftMs());
    if (run.kind === "cancelled" || selectionCard.get()?.id !== id) return;
    if (run.kind === "timeout") return fail(t("Zeitüberschreitung: keine Antwort nach 60 Sekunden"));
    if (run.kind === "error") throw run.error;
    if (!run.text.trim()) return fail(t("Übersetzung fehlgeschlagen"));
    finishTranslateCard(id, run.text, p.kind);
  } catch (e) {
    if (stop.signal.aborted || selectionCard.get()?.id !== id) return;
    const msg = e instanceof Error ? e.message : String(e);
    fail(msg === "no-key" ? t("Kein API-Schlüssel für {p}, in den Einstellungen eintragen.", { p: kind === "deepl" ? "DeepL" : t(providerInfo[ask.provider].label) }) : kind === "local" ? t("Übersetzung fehlgeschlagen") : tBackend(msg));
  }
}

/** Whether the Translate tool is in the tool bar: it starts switched off, and the shortcut works without it. */
function translateToolOn(): boolean {
  return settings.get().tools.some((tool) => tool.id === "translate" && tool.enabled);
}

/**
 * Why a press read nothing, and what to do instead. Where the way on is pasting into the tool, a switched-off
 * tool is named with where it is switched on, or the note points at a tool that is not there.
 */
function emptyNote(password: boolean, error: string | undefined): string {
  const tool = translateToolOn();
  switch (emptyNoteKind(password, error)) {
    case "password":
      return tool
        ? t("Passwortfelder werden nicht gelesen. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
        : t("Passwortfelder werden nicht gelesen. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
    case "private":
      return tool
        ? t("Nicht gelesen: Die App hat darum gebeten, diesen Text nicht aufzuzeichnen. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
        : t("Nicht gelesen: Die App hat darum gebeten, diesen Text nicht aufzuzeichnen. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
    case "clipboard-private":
      return t("Nicht kopiert: die Zwischenablage enthält bereits einen als nicht aufzuzeichnen markierten Text, und ihn wiederherzustellen könnte ein zeitgesteuertes Löschen der ursprünglichen App aufheben. Zum Übersetzen etwas anderes kopieren und das Kürzel erneut drücken");
    case "unconfirmed":
      return tool
        ? t("Nicht gelesen: ob das ein Passwortfeld ist, ließ sich nicht sicher feststellen. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
        : t("Nicht gelesen: ob das ein Passwortfeld ist, ließ sich nicht sicher feststellen. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
    case "terminal":
      return tool
        ? t("Im Terminal wird nicht kopiert, damit Strg+C nichts abbricht. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
        : t("Im Terminal wird nicht kopiert, damit Strg+C nichts abbricht. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
    case "clipboard-other":
      return t("Nicht kopiert: der Inhalt der Zwischenablage würde überschrieben und ließe sich nicht wiederherstellen. Zum Übersetzen die Auswahl selbst kopieren und das Kürzel erneut drücken");
    case "clipboard":
      return t("Die Zwischenablage enthält ein Bild oder Dateien; Kopieren würde sie überschreiben, also wurde nicht kopiert. Zum Übersetzen die Auswahl selbst kopieren und das Kürzel erneut drücken");
    case "foreground":
      return t("Nicht gelesen: das Fenster im Vordergrund hat gewechselt, oder Windows hat das Kopieren blockiert. Zum Übersetzen Text markieren und das Kürzel erneut drücken");
    case "vault":
      return t("Nicht kopiert: die Zwischenablage enthält ein Geheimnis mit zeitgesteuertem Löschen (Tresor oder Einmalcode), und es wiederherzustellen würde das Löschen aufheben. Zum Übersetzen warten, bis es gelöscht ist, und das Kürzel erneut drücken");
    case "clipboard-busy":
      return t("Nicht kopiert: die Zwischenablage ist gerade belegt oder nicht lesbar. Zum Übersetzen einen Moment warten und das Kürzel erneut drücken");
    case "imprecise":
      return tool
        ? t("Nicht gelesen: die Auswahl ließ sich nicht genau lesen, und Kopieren war hier nicht möglich. Zum Übersetzen selbst kopieren und im Werkzeug einfügen")
        : t("Nicht gelesen: die Auswahl ließ sich nicht genau lesen, und Kopieren war hier nicht möglich. Zum Übersetzen selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
    case "failed":
      return tool
        ? t("Nicht gelesen: etwas ist schiefgegangen. Zum Übersetzen das Kürzel erneut drücken oder selbst kopieren und im Werkzeug einfügen")
        : t("Nicht gelesen: etwas ist schiefgegangen. Zum Übersetzen das Kürzel erneut drücken oder selbst kopieren, in den Einstellungen das Werkzeug „Übersetzen“ einschalten und dort einfügen");
    case "nothing":
      return t("Nichts markiert. Zum Übersetzen Text markieren und das Kürzel erneut drücken");
  }
}

/** The shortcut's text: "" when nothing was selected, with why nothing was read. Started once in the notch window, on the first press (selectionStart.ts loads this file then and hands the press over). */
let started = false;
let pressHandler: ((text: string, password: boolean, error?: string) => void) | null = null;
/** A press handed over by selectionStart.ts, whose listener stays registered for good. */
export function pressTranslateSelection(text: string, password: boolean, error?: string) {
  pressHandler?.(text, password, error);
}
export function startTranslateSelection(first: { press: [string, boolean, string?]; at: number }[] = [], initialHidden = false) {
  if (started) return;
  started = true;
  // A hidden notch stays hidden for this, as it does for a notice that waits for an answer: the press
  // is dropped, not queued behind the hide with its clock held, so unhiding later shows no stale card.
  // Judged by the window's actual visibility (windowHidden), not the screen rule alone: a hide rule
  // with the panel opened over it is visible and answers. The one standing exception is the notch
  // switched off with its alerts wanted (alertsRevealNow), where the card comes out as an alert like
  // the others, but not under a hide rule, where the row never renders it and it would queue stale.
  // Rust has already decided before reading (shell.rs); this also waits for the initial screen rule
  // so queued first presses are not judged against a default "normal".
  let windowHidden = initialHidden;
  let screenHidden = false;
  let screenReady = false;
  const waiting: { press: [string, boolean, string?]; at: number }[] = [...first];
  const drain = () => {
    while (waiting.length) {
      const { press, at } = waiting.shift()!;
      // A press that waited too long for the screen rule is stale: replaying it would flash
      // a refusal, or translate a selection, from a moment the user has moved past.
      if (Date.now() - at > 5000) continue;
      handlePress(...press);
    }
  };
  const onScreen = (behavior: string) => {
    screenHidden = behavior === "hide";
    if (!screenReady) {
      screenReady = true;
      drain();
    }
  };
  windowShell.onHidden((hidden) => (windowHidden = hidden));
  // Presenting starting takes any card down with it, busy run included: a card held back
  // behind a recording and shown when it ends is a stale answer nobody asked to keep.
  const dropWhilePresenting = () => {
    if (presentingNow() || recording.get().phase !== "idle") dismissSelection();
  };
  privacy.subscribe(dropWhilePresenting);
  snoozed.subscribe(dropWhilePresenting);
  settings.subscribe(dropWhilePresenting);
  recording.subscribe(dropWhilePresenting);
  windowShell.onScreen(onScreen);
  // The screen rule never answering must not queue presses without end: after five seconds
  // it counts as hidden, as a failed answer does, and the stale queue drains away above.
  window.setTimeout(() => {
    if (!screenReady) onScreen("hide");
  }, 5000);
  void windowShell.screen().then(
    (behavior) => {
      if (!screenReady) onScreen(behavior);
    },
    () => {
      if (!screenReady) onScreen("hide");
    },
  );
  const handlePress = (text: string, password: boolean, error?: string) => {
    if (windowHidden && (screenHidden || !alertsRevealNow())) return;
    // Rust stops the shortcut while presenting, before reading; a capture that raced the
    // auto-detection (the poll and the hotkey sync lag the recording's start) lands here
    // instead, and is dropped rather than translated behind the recording and shown after it.
    if (presentingNow() || recording.get().phase !== "idle") return;
    // Defence in depth: a password refusal never carries text onward, whatever arrived with it.
    const source = password ? "" : text.trim();
    if (!source) {
      const action = emptySelectionAction(selectionCard.get()?.state ?? null, password || !!error);
      if (action === "ignore") return;
      if (action === "supersede" && running) {
        const prevId = running.id;
        running.stop.abort();
        running = null;
        const id = nextId++;
        const note = emptyNote(password, error);
        const card: SelectionCard = { id, state: "error", source: "", text: note, truncated: false };
        followPending(prevId, card);
        return showSelectionCard(card, timedMs(note));
      }
      const id = nextId++;
      const note = emptyNote(password, error);
      // Timed to its scroll like an answer: the note is longer than the card, and a flat few seconds
      // closed it before its second half had been read.
      return showSelectionCard({ id, state: "error", source: "", text: note, truncated: false }, timedMs(note));
    }
    const { id, stop } = beginTranslateRun(source);
    void translate(id, source, stop);
  };
  const onPress = (text: string, password: boolean, error?: string) => {
    if (!screenReady) {
      waiting.push({ press: [text, password, error], at: Date.now() });
      return;
    }
    handlePress(text, password, error);
  };
  pressHandler = onPress;
}
