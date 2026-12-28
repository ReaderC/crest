import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowsLeftRight, Check, Copy, Trash, X } from "../../ui/iconset";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { createStore } from "../../lib/store";
import { isMac, isNative } from "../../platform/native";
import { settings, updateSettings } from "../../settings/store";
import { Button, Select } from "../../ui/controls";
import { BusyDots } from "../../ui/BusyDots";
import { lang, locale, t, tBackend } from "../../i18n";
import { downloadPairs, offlineStatus, translateOffline } from "../now-playing/offlineEngine";
import { providerInfo, streamChat } from "../ask/providers";
import { askReady } from "../taskbar/search/understand";
import { showOwnCopyNotice } from "../status/store";
import { secrets } from "../../platform/services";
import { notchOpen } from "../../notch/useNotchState";
import { LANGS, MAX_CHARS, joinLines, linesOf, panelCardAction, panelCardOnHide, plan, providerPrompt, runSelection, sourceOf, targetOf } from "./logic";
import { beginTranslateRun, cancelTranslateRun, clearTranslateCard, failTranslateCard, finishTranslateCard, liveSelection, ocrEngine, ocrSource, onTranslateRunSuperseded, pendingSelection, selectionCard, showTranslateCard } from "./selection";

/*
 * The local engine is Bergamot as WebAssembly in the page's worker, with the files from src-tauri/src/translate.rs, which is
 * built on every platform: it translates on Windows x64, Windows ARM64 and macOS alike. Only the browser preview has none.
 */

interface Draft {
  text: string;
  /** "auto" or a language code. */
  from: string;
  /** "" follows Settings > Tools > Translate. */
  to: string;
}
/** The languages are saved as they change; the text is not — a selection expanded from its card
 * must not land in localStorage and outlive the card. It lives in memory only. */
const draft = createStore<Draft>(
  { text: "", from: "auto", to: "" },
  {
    persist: "translate",
    persistWrite: (d) => ({ ...d, text: "" }),
    persistRead: (saved, current) => ({ ...saved, text: current.text }),
  },
);
draft.set((d) => ({
  text: typeof d?.text === "string" ? d.text : "",
  from: d?.from === "auto" || LANGS.includes(d?.from) ? d.from : "auto",
  to: LANGS.includes(d?.to) ? d.to : "",
}));

/** The last translation and what it was made from, so reopening the tool does not translate the same text again. */
const result = createStore<{ key: string; text: string; via: "local" | "provider" | "deepl" | null }>({ key: "", text: "", via: null });

/*
 * A translation outlives the panel: closing the notch or switching tools unmounts this view, and the run, its
 * busy state and its failure live here instead, so it finishes in the background (its card is selection.ts's)
 * and reopening the tool finds the answer — or the whole error — waiting.
 */
const busyState = createStore(false);
const errorState = createStore<string | null>(null);
/** The tool's current run, by its card-slot id (selection.ts): a late answer from a superseded run is dropped. */
let currentRun: { id: number; manual: boolean; key: string } | null = null;
/** Whether the tool is on screen, so a hand-started translation knows if its end needs a card (logic.ts). */
let panelVisible = false;
/**
 * The last hand-started outcome that ended in plain sight, so the card was taken down as read. If the panel
 * goes within a moment of it (logic.ts panelCardOnHide), it was not read after all — the pointer was already
 * leaving — and the card goes up as the panel goes.
 */
let lastOutcome: { id: number; source: string; state: "done" | "error"; text: string; at: number } | null = null;

function panelGone() {
  panelVisible = false;
  const outcome = lastOutcome;
  lastOutcome = null;
  if (!outcome || !panelCardOnHide(Date.now() - outcome.at)) return;
  const card = selectionCard.get();
  if (card && card.id >= outcome.id) return;
  showTranslateCard(outcome.id, outcome.source, outcome.state, outcome.text);
}

// Superseded by a newer translation (the shortcut's, say): the tool is no longer busy, even though the old
// engine — DeepL or the local worker, neither takes a signal — may answer late. Its answer is dropped by
// the stale check in translate(); the busy state must not wait for it.
onTranslateRunSuperseded((id) => {
  if (currentRun?.id !== id) return;
  currentRun = null;
  busyState.set(false);
});

/** A pause after the last keystroke before the local models translate on their own. */
const AUTO_MS = 600;

const nameOf = (code: string) => {
  const name = new Intl.DisplayNames([lang()], { type: "language" }).of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase(locale()) + name.slice(1);
};

/*
 *   Translate                                         [⧉] [🗑]
 *   [ Detect (Italian) ▾ ]  ⇄  [ English ▾ ]
 *   ┌──────────────────────────┐ ┌──────────────────────────┐
 *   │ Ciao, come stai?         │ │ Hello, how are you?      │
 *   └──────────────────────────┘ └──────────────────────────┘
 *   status                                  16 / 5000  [Translate]
 */
let ocrStarted = 0;

export function TranslateView() {
  const { text: draftText, from: pickedFrom, to: pickedTo } = draft.use();
  const s = settings.use();
  const status = offlineStatus.use();
  const done = result.use();
  const panelBusy = busyState.use();
  const errorStateValue = errorState.use();
  // A selection (or OCR region) translating right now: the tool mirrors it live — its source in the
  // source field, the tool busy, Translate waiting — instead of showing the stale draft until the
  // result lands. pendingSelection bridges the frame between the run ending and the effect below
  // adopting it into the draft, so the fields never flash back to the old text.
  const live = liveSelection.use();
  const ocr = ocrEngine.use();
  const pending = pendingSelection.use();
  // Recognised text sent from the Text recognition tool: the source for now, beside the
  // draft rather than in it, so clearing it brings the draft back untouched.
  const ocrSrc = ocrSource.use();
  const text = live?.source ?? pending?.source ?? ocrSrc?.text ?? draftText;
  const busy = panelBusy || !!live;
  const error = live ? null : pending ? (pending.error ?? null) : errorStateValue;
  const [loading, setLoading] = useState<"busy" | "failed" | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const [askOn, setAskOn] = useState(false);
  const [deeplOn, setDeeplOn] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const ask = s.ask;
  useEffect(() => {
    let live = true;
    void secrets.has(`ai.${ask.provider}`).catch(() => false).then((key) => live && setAskOn(askReady(ask.provider, { ...ask.configs[ask.provider], ...(settings.get().translate.model ? { model: settings.get().translate.model } : {}) }, key)));
    void secrets.has("translate.deepl").catch(() => false).then((key) => live && setDeeplOn(isNative && key));
    return () => {
      live = false;
    };
  }, [ask, s.translate.deepl, s.translate.model]);

  // Expanded from the selection's card: its source and whole translation, without translating again;
  // a failed selection brings its whole error instead.
  useEffect(() => {
    if (!pending) return;
    pendingSelection.set(null);
    draft.set((d) => ({ ...d, text: pending.source, from: "auto" }));
    const to = targetOf(draft.get().to, settings.get().translate.target, lang());
    const from = sourceOf("auto", pending.source);
    result.set({ key: `${from ?? "auto"}|${to}|${pending.source}`, text: pending.text, via: pending.via ?? null });
    errorState.set(pending.error ?? null);
  }, [pending]);

  useEffect(() => {
    // On screen while the notch is open, not merely while mounted: the view outlives the closing animation,
    // and a failure landing in it was taken down as read while the panel was already going.
    panelVisible = notchOpen.get();
    const off = notchOpen.subscribe(() => {
      if (notchOpen.get()) panelVisible = true;
      else if (panelVisible) panelGone();
    });
    // A hand-started translation that ended away from the panel left its card up; staying in the tool is
    // reading it, so the card does not come back when the notch closes again. A glance — the pointer crossing
    // the notch opens it for a moment — leaves the card to return. A busy card stays: it is the progress.
    const card = selectionCard.get();
    const read = card?.origin === "panel" && card.state !== "busy" ? window.setTimeout(() => clearTranslateCard(card.id), 2000) : undefined;
    area.current?.focus({ preventScroll: true });
    // Leaving the panel does not cancel a translation: it finishes behind the closed notch, on its card.
    return () => {
      off();
      window.clearTimeout(read);
      if (panelVisible) panelGone();
    };
  }, []);

  const to = targetOf(pickedTo, s.translate.target, lang());
  // The selection's language is detected, whatever the tool last picked by hand.
  const fromPicked = live || pending ? "auto" : ocrSrc ? ocrSrc.from : pickedFrom;
  const from = sourceOf(fromPicked, text);
  const useDeepl = s.translate.deepl && deeplOn;
  const useProvider = s.translate.provider && askOn;
  const p = plan(text, from, to, status, useProvider, useDeepl);
  const key = `${from ?? "auto"}|${to}|${text}`;

  // `manual`: the button or Ctrl+Enter, as opposed to the local models translating on their own. Only a
  // hand-started translation puts its busy card on the closed notch (selection.ts) and cards its end there
  // when the panel is gone by then (logic.ts panelCardAction).
  const translate = async (manual: boolean) => {
    // The selection's run owns the slot; the tool starting its own would supersede it.
    if (liveSelection.get()) return;
    if (busyState.get() && p.kind !== "local") return;
    if (p.kind !== "local" && p.kind !== "provider" && p.kind !== "deepl") return;
    if (p.kind === "deepl" && done.via === "deepl" && done.key === key && done.text) return;
    const { id, stop } = beginTranslateRun(text, "panel", manual);
    currentRun = { id, manual, key };
    lastOutcome = null;
    busyState.set(true);
    errorState.set(null);
    // DeepL and the local worker take no AbortSignal, so a cancelled or superseded run can still answer late:
    // its answer is dropped here instead of overwriting the newer state or carding itself.
    const stale = () => stop.signal.aborted || currentRun?.id !== id;
    const finish = (out: string) => {
      // An empty answer is a failure, not a blank translation. German, like a backend error: tBackend below.
      if (!out.trim()) throw new Error("Übersetzung fehlgeschlagen");
      result.set({ key, text: out, via: p.kind });
      const action = panelCardAction(manual, panelVisible);
      if (action === "show") finishTranslateCard(id, out, p.kind);
      else if (action === "clear") {
        lastOutcome = { id, source: text, state: "done", text: out, at: Date.now() };
        clearTranslateCard(id);
      }
    };
    try {
      // The same 60-second deadline the selection's card has (selection.ts), through the same
      // runner, so the two paths cannot drift apart on it again.
      const work = async (signal: AbortSignal): Promise<string> => {
        if (p.kind === "local") {
          const { lines, at } = linesOf(text);
          return joinLines(text, at, await translateOffline(p.pairs, lines));
        }
        if (p.kind === "deepl") return invoke<string>("translate_deepl", { text, from: p.from, to });
        let reply = "";
        result.set({ key, text: "", via: "provider" });
        const config = { ...ask.configs[ask.provider], ...(s.translate.model ? { model: s.translate.model } : {}), effort: "off" as const };
        await streamChat(ask.provider, config, [{ role: "user", content: text }], (d) => {
          if (stale()) return;
          reply += d;
          result.set({ key, text: reply, via: "provider" });
        }, signal, providerPrompt(p.from, to));
        return reply;
      };
      const run = await runSelection(work, stop, 60_000);
      if (run.kind === "cancelled" || stale()) return;
      if (run.kind === "timeout") throw new Error(t("Zeitüberschreitung: keine Antwort nach 60 Sekunden"));
      if (run.kind === "error") throw run.error;
      finish(run.text);
    } catch (e) {
      if (stale()) return;
      const msg = e instanceof Error ? e.message : String(e);
      const shown =
        msg === "no-key"
          ? t("Kein API-Schlüssel für {p}, in den Einstellungen eintragen.", { p: p.kind === "deepl" ? "DeepL" : t(providerInfo[ask.provider].label) })
          : p.kind === "local"
            ? t("Übersetzung fehlgeschlagen")
            : tBackend(msg);
      errorState.set(shown);
      const action = panelCardAction(manual, panelVisible);
      if (action === "show") failTranslateCard(id, shown);
      else if (action === "clear") {
        lastOutcome = { id, source: text, state: "error", text: shown, at: Date.now() };
        clearTranslateCard(id);
      }
    } finally {
      // A superseded run settling late must not clear the newer run's busy state; one the shortcut took the
      // slot from is still the tool's current run, so its settling is what ends the tool's busy state.
      if (currentRun?.id === id) {
        currentRun = null;
        busyState.set(false);
      }
    }
  };

  // The local models translate by themselves a moment after typing stops; a provider only on Ctrl+Enter or the button.
  // Sent from Text recognition: translate it here at once, once an engine is ready to
  // (the provider's key check lands after the first render); a plan that cannot run
  // leaves its note under the fields instead.
  useEffect(() => {
    if (!ocrSrc || ocrStarted === ocrSrc.id || live) return;
    if (p.kind !== "local" && p.kind !== "provider" && p.kind !== "deepl") return;
    ocrStarted = ocrSrc.id;
    result.set({ key: "", text: "", via: null });
    errorState.set(null);
    void translate(true);
  }, [ocrSrc, p.kind, live]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (live || p.kind !== "local" || done.key === key) return;
    const timer = window.setTimeout(() => {
      // Reopening the tool while a hand-started translation of this same text is still running must not let
      // the automatic one take its slot and its card; a changed text still supersedes it, as typing did.
      if (result.get().key === key) return;
      if (busyState.get() && currentRun?.manual && currentRun.key === key) return;
      void translate(false);
    }, AUTO_MS);
    return () => window.clearTimeout(timer);
  }, [key, p.kind, live]); // eslint-disable-line react-hooks/exhaustive-deps

  // The local models replace the last translation in a moment, so it stays while typing; any other text has none yet.
  // A running selection has no translation yet — the old one must not stand under its source.
  const shown = live ? "" : pending ? pending.text : done.key === key || busy || p.kind === "local" ? done.text : "";

  const download = (pairs: [string, string][]) => {
    setLoading("busy");
    downloadPairs(pairs).then(() => setLoading(null), () => setLoading("failed"));
  };

  const swap = () => {
    if (!from) return;
    if (ocrSrc) {
      ocrSource.set({ ...ocrSrc, text: shown || ocrSrc.text, from: to });
      draft.set((d) => ({ ...d, to: from }));
    } else draft.set((d) => ({ text: shown || d.text, from: to, to: from }));
    area.current?.focus();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown);
      setCopied("ok");
      showOwnCopyNotice();
    } catch {
      setCopied("failed");
    }
    window.setTimeout(() => setCopied(null), 1600);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Escape leaves the field first, so it does not also close the notch.
    if (e.key === "Escape") {
      e.stopPropagation();
      return e.currentTarget.blur();
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (e.repeat || busy) return;
      void translate(true);
    }
  };

  // Clearing goes through the field's own editing, so Ctrl+Z brings the text back; setting the state alone would
  // bypass the undo stack. It clears the translation with the text: one reset, in the header like the copy button.
  const clear = () => {
    // Clearing while the selection translates cancels that run too: the fields it mirrors go with it.
    const liveRun = liveSelection.get();
    if (liveRun) cancelTranslateRun(liveRun.id);
    // Cancels the tool's run and takes its card down; a run the shortcut already superseded is not this one's
    // to cancel, and its card is not this one's to clear (selection.ts cancelTranslateRun).
    if (currentRun) cancelTranslateRun(currentRun.id);
    const card = selectionCard.get();
    if (card?.origin === "panel") clearTranslateCard(card.id);
    lastOutcome = null;
    result.set({ key: "", text: "", via: null });
    errorState.set(null);
    // Clearing sent-in recognised text drops only it; the draft behind it was never touched.
    if (ocrSrc && !live) {
      ocrSource.set(null);
      ocrEngine.set(null);
      area.current?.focus();
      return;
    }
    const el = area.current;
    let deleted = false;
    if (el && text) {
      el.focus();
      el.select();
      deleted = document.execCommand("delete");
    }
    if (!deleted) draft.set((d) => ({ ...d, text: "" }));
    el?.focus();
  };

  const note = (() => {
    if (error) return null; // The whole error stands in its own block below the fields.
    if (busy)
      return (
        <span className="flex items-center gap-1">
          {t("Wird übersetzt …").replace(/\s*…$/, "")}
          <BusyDots />
        </span>
      );
    switch (p.kind) {
      case "too-long":
        return <span className="text-orange">{t("Zu lang: höchstens {max} Zeichen", { max: MAX_CHARS.toLocaleString(locale()) })}</span>;
      case "same":
        return <span>{t("Der Text ist schon auf {lang}", { lang: nameOf(to) })}</span>;
      case "pick":
        return <span>{t("Sprache nicht erkannt, bitte oben wählen")}</span>;
      case "download":
        return (
          <>
            <span className="truncate">
              {loading === "busy"
                ? t("Wird geladen …")
                : loading === "failed"
                  ? t("Download fehlgeschlagen, später noch einmal versuchen")
                  : p.missing > 1
                    ? t("Modelle fehlen, Download von 80 bis 140 MB")
                    : t("Modell fehlt, Download von 40 bis 70 MB")}
            </span>
            {isNative && (
              <Button disabled={loading === "busy"} onClick={() => download(p.pairs)}>
                {t("Laden")}
              </Button>
            )}
            {askOn && (
              <Button disabled={loading === "busy"} onClick={() => updateSettings((cur) => ({ translate: { ...cur.translate, provider: true } }))}>
                {t("Mit {p} übersetzen", { p: t(providerInfo[ask.provider].label) })}
              </Button>
            )}
          </>
        );
      default:
        return (pending ? pending.via : done.via) === "deepl" && shown
          ? <span className="truncate">{t("Übersetzt von {p}", { p: "DeepL" })}</span>
          : (pending ? pending.via : done.via) === "provider" && shown
            ? <span className="truncate">{t("Übersetzt von {p}", { p: t(providerInfo[ask.provider].label) })}</span>
            : null;
    }
  })();

  const field = "h-full w-full resize-none rounded-[12px] bg-fill-1 px-3 py-2 text-body text-label outline-none [scrollbar-width:thin] placeholder:text-label-4";

  return (
    <div className="flex h-full flex-col gap-2 px-4 pt-1 pb-2">
      <HeaderActions>
        <HeaderButton label={copied === "ok" ? t("Kopiert") : copied === "failed" ? t("Kopieren fehlgeschlagen") : t("Kopieren")} disabled={!shown} onClick={() => void copy()}>
          {copied === "ok" ? <Check size={14} weight="bold" /> : copied === "failed" ? <X size={14} weight="bold" className="text-red" /> : <Copy size={14} weight="bold" />}
        </HeaderButton>
        <HeaderButton label={t("Leeren")} disabled={!text && !shown} onClick={clear}>
          <Trash size={14} weight="bold" />
        </HeaderButton>
      </HeaderActions>

      <div className="flex items-center gap-2">
        <Select
          width="w-48"
          value={fromPicked}
          disabled={!!live}
          options={[
            { value: "auto", label: fromPicked === "auto" && from ? t("Erkannt: {lang}", { lang: nameOf(from) }) : t("Sprache erkennen") },
            ...LANGS.map((code) => ({ value: code, label: nameOf(code) })),
          ]}
          onChange={(v) => (ocrSrc ? ocrSource.set({ ...ocrSrc, from: v }) : draft.set((d) => ({ ...d, from: v })))}
        />
        <HeaderButton label={t("Sprachen tauschen")} disabled={!!live || !from || from === to} onClick={swap}>
          <ArrowsLeftRight size={14} weight="bold" />
        </HeaderButton>
        <Select width="w-48" value={to} disabled={!!live} options={LANGS.map((code) => ({ value: code, label: nameOf(code) }))} onChange={(v) => draft.set((d) => ({ ...d, to: v }))} />
      </div>

      <div className="flex min-h-0 flex-1 gap-2">
        <div className="min-w-0 flex-1">
          <textarea
            ref={area}
            dir="auto"
            value={text}
            readOnly={!!live}
            aria-busy={busy}
            onChange={(e) => {
              errorState.set(null);
              lastOutcome = null;
              if (ocrSrc) ocrSource.set({ ...ocrSrc, text: e.target.value });
              else draft.set((d) => ({ ...d, text: e.target.value }));
            }}
            onKeyDown={onKeyDown}
            spellCheck={false}
            aria-label={t("Text zum Übersetzen")}
            placeholder={t("Text eingeben oder einfügen")}
            className={field}
          />
        </div>
        <div className="min-w-0 flex-1">
          <textarea readOnly dir="auto" value={shown} aria-label={t("Übersetzung")} placeholder={t("Übersetzung")} className={`${field} text-label-2`} />
        </div>
      </div>

      {error && (
        <div className="max-h-24 shrink-0 overflow-auto rounded-[12px] bg-fill-1 px-3 py-2 text-caption whitespace-pre-wrap break-all text-red select-text [scrollbar-width:thin]">{error}</div>
      )}

      <div className="flex h-7 items-center gap-2 text-caption text-label-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {note}
          {ocr && (
            <span className={`truncate ${ocr === "fallback" ? "text-orange" : ""}`} title={ocr === "fallback" ? t("Erweiterte Texterkennung nicht verfügbar; Windows OCR hat gelesen. In den Einstellungen auf Windows OCR umstellen, um diesen Hinweis auszuschalten") : undefined}>
              {ocr === "enhanced" ? t("Erweiterte Texterkennung") : ocr === "windows" ? "Windows OCR" : t("Erweiterte Texterkennung nicht verfügbar; Windows OCR hat gelesen. In den Einstellungen auf Windows OCR umstellen, um diesen Hinweis auszuschalten")}
            </span>
          )}
        </div>
        <span className={`tabular-nums ${text.length > MAX_CHARS ? "text-orange" : ""}`}>
          {text.length.toLocaleString(locale())} / {MAX_CHARS.toLocaleString(locale())}
        </span>
        <Button primary disabled={busy || (p.kind !== "local" && p.kind !== "provider" && p.kind !== "deepl")} onClick={() => void translate(true)}>
          <span title={`${isMac ? "Cmd" : t("Strg")} + Enter`}>{t("Übersetzen")}</span>
        </Button>
      </div>
    </div>
  );
}
