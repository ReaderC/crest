import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowsLeftRight, Check, Copy, Trash, X } from "../../ui/iconset";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { createStore } from "../../lib/store";
import { isMac, isNative } from "../../platform/native";
import { settings, updateSettings } from "../../settings/store";
import { Button, Select } from "../../ui/controls";
import { lang, locale, t, tBackend } from "../../i18n";
import { downloadPairs, offlineStatus, translateOffline } from "../now-playing/offlineEngine";
import { providerInfo, streamChat } from "../ask/providers";
import { askReady } from "../taskbar/search/understand";
import { secrets } from "../../platform/services";
import { LANGS, MAX_CHARS, joinLines, linesOf, plan, providerPrompt, sourceOf, targetOf } from "./logic";
import { claimIncomingRun, incoming } from "./incoming";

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
/** The text and the languages, saved as they change (localStorage, nothing leaves the PC). */
const draft = createStore<Draft>({ text: "", from: "auto", to: "" }, { persist: "translate" });
draft.set((d) => ({
  text: typeof d?.text === "string" ? d.text : "",
  from: d?.from === "auto" || LANGS.includes(d?.from) ? d.from : "auto",
  to: LANGS.includes(d?.to) ? d.to : "",
}));

/** The last translation and what it was made from, so reopening the tool does not translate the same text again. */
const result = createStore<{ key: string; text: string; via: "local" | "provider" | "deepl" | null }>({ key: "", text: "", via: null });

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
export function TranslateView() {
  const saved = draft.use();
  // Recognised text handed over by the text recognition tool (incoming.ts) shows in place
  // of the draft and is edited and translated as its own; the draft underneath is untouched
  // and comes back when the handed-over text is cleared.
  const handed = incoming.use();
  /** Local auto-translate only after an edit in this open, never merely for opening. */
  const edited = useRef(false);
  const { text, from: pickedFrom, to: pickedTo } = handed ?? saved;
  const edit = (patch: Partial<{ text: string; from: string; to: string }>) => {
    edited.current = true;
    // Handed-over text lives in memory only and never reaches the saved draft; deleting
    // it all drops it like the clear button, and the draft underneath shows again.
    if (handed && patch.text === "") incoming.set(null);
    else if (handed) incoming.set({ ...handed, ...patch });
    else draft.set((d) => ({ ...d, ...patch }));
  };
  const s = settings.use();
  const status = offlineStatus.use();
  const done = result.use();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<"busy" | "failed" | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const [askOn, setAskOn] = useState(false);
  const [deeplOn, setDeeplOn] = useState(false);
  // Whether the key checks below have answered: until they have, the plan may name the
  // wrong engine, and a hand-over must not translate with it (see the effect further down).
  const [keysKnown, setKeysKnown] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const run = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const ask = s.ask;
  useEffect(() => {
    let live = true;
    setKeysKnown(false);
    void Promise.all([
      secrets.has(`ai.${ask.provider}`).catch(() => false),
      secrets.has("translate.deepl").catch(() => false),
    ]).then(([askKey, deeplKey]) => {
      if (!live) return;
      setAskOn(askReady(ask.provider, ask.configs[ask.provider], askKey));
      setDeeplOn(isNative && deeplKey);
      setKeysKnown(true);
    });
    return () => {
      live = false;
    };
  }, [ask, s.translate.deepl]);

  useEffect(() => {
    area.current?.focus({ preventScroll: true });
    return () => run.current?.abort();
  }, []);

  const to = targetOf(pickedTo, s.translate.target, lang());
  const from = sourceOf(pickedFrom, text);
  const useDeepl = s.translate.deepl && deeplOn;
  const useProvider = s.translate.provider && askOn;
  const p = plan(text, from, to, status, useProvider, useDeepl);
  const key = `${from ?? "auto"}|${to}|${text}`;

  const translate = async () => {
    if (busyRef.current && p.kind !== "local") return;
    if (p.kind !== "local" && p.kind !== "provider" && p.kind !== "deepl") return;
    if (p.kind === "deepl" && done.via === "deepl" && done.key === key && done.text) return;
    run.current?.abort();
    const stop = (run.current = new AbortController());
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (p.kind === "local") {
        const { lines, at } = linesOf(text);
        const out = await translateOffline(p.pairs, lines);
        if (!stop.signal.aborted) result.set({ key, text: joinLines(text, at, out), via: "local" });
      } else if (p.kind === "deepl") {
        const out = await invoke<string>("translate_deepl", { text, from: p.from, to });
        if (!stop.signal.aborted) result.set({ key, text: out, via: "deepl" });
      } else {
        let reply = "";
        result.set({ key, text: "", via: "provider" });
        const config = { ...ask.configs[ask.provider], effort: "off" as const };
        await streamChat(ask.provider, config, [{ role: "user", content: text }], (d) => {
          reply += d;
          result.set({ key, text: reply, via: "provider" });
        }, stop.signal, providerPrompt(p.from, to));
      }
    } catch (e) {
      if (stop.signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      setError(
        msg === "no-key"
          ? t("Kein API-Schlüssel für {p}, in den Einstellungen eintragen.", { p: p.kind === "deepl" ? "DeepL" : t(providerInfo[ask.provider].label) })
          : p.kind === "local"
            ? t("Übersetzung fehlgeschlagen")
            : tBackend(msg),
      );
    } finally {
      if (run.current === stop) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  // The local models translate by themselves a moment after typing stops; a provider only on Ctrl+Enter or the button.
  useEffect(() => {
    if (p.kind !== "local" || done.key === key || !edited.current) return;
    const timer = window.setTimeout(() => void translate(), AUTO_MS);
    return () => window.clearTimeout(timer);
  }, [key, p.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  /*
   * Text handed over from Text recognition arrives because Translate was pressed there, so
   * it translates at once, by the same plan as the button: DeepL, the local models, then
   * the Ask provider, as Settings say. It waits for the key checks, so the plan names the
   * engine the button would use; a plan that cannot translate (already in the target
   * language, language unclear, model missing, too long) leaves its line under the text,
   * and a failed run leaves its error there, as the button's would. Edits afterwards are
   * typed text again: a provider only on Ctrl+Enter or the button.
   */
  useEffect(() => {
    if (!handed || !keysKnown) return;
    // Claimed in incoming.ts, so closing and reopening the panel cannot run it again;
    // only the Translate press that handed the text over translates it, once.
    if (!claimIncomingRun(handed.run)) return;
    if (p.kind !== "local" && p.kind !== "provider" && p.kind !== "deepl") return;
    void translate();
  }, [handed, keysKnown, key, p.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // The local models replace the last translation in a moment, so it stays while typing; any other text has none yet.
  // Handed-over text is another text altogether: the draft's last translation must not stand
  // beside it, not even until the local model answers.
  const shown = handed ? (done.key === key ? done.text : "") : done.key === key || busy || p.kind === "local" ? done.text : "";

  const download = (pairs: [string, string][]) => {
    setLoading("busy");
    downloadPairs(pairs).then(() => setLoading(null), () => setLoading("failed"));
  };

  const swap = () => {
    if (!from) return;
    // Swapping handed-over text keeps it handed over (memory only), never the draft's.
    if (handed) incoming.set({ text: shown || handed.text, from: to, to: from, engine: null, run: handed.run });
    else draft.set((d) => ({ text: shown || d.text, from: to, to: from }));
    area.current?.focus();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown);
      setCopied("ok");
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
      void translate();
    }
  };

  // Which engine read the handed-over text, named beside whatever the translation's own
  // state says — busy, failed, already in the target language, model missing — not only
  // under a finished translation.
  const ocrLabel = handed?.engine
    ? handed.engine === "enhanced"
      ? t("Erweiterte Texterkennung")
      : handed.engine === "windows"
        ? "Windows OCR"
        : t("Erweiterte Texterkennung nicht verfügbar; Windows OCR hat gelesen. In den Einstellungen auf Windows OCR umstellen, um diesen Hinweis auszuschalten")
    : null;
  const note = (() => {
    if (error) return <span className="truncate text-red">{error}</span>;
    if (busy) return <span>{t("Wird übersetzt …")}</span>;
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
      default: {
        // What translated it, beside the OCR label above: the plan's order is DeepL, the
        // local models, then the Ask provider, as Settings say; a result left as-is by the
        // local model must not look like no engine ran.
        const via = !shown
          ? null
          : done.via === "deepl"
            ? t("Übersetzt von {p}", { p: "DeepL" })
            : done.via === "provider"
              ? t("Übersetzt von {p}", { p: t(providerInfo[ask.provider].label) })
              : done.via === "local"
                ? t("Übersetzt vom lokalen Modell")
                : null;
        return via ? (
          <span className="truncate" title={via}>
            {via}
          </span>
        ) : null;
      }
    }
  })();

  const field = "min-h-0 flex-1 resize-none rounded-[12px] bg-fill-1 px-3 py-2 text-body text-label outline-none [scrollbar-width:thin] placeholder:text-label-4";

  return (
    <div className="flex h-full flex-col gap-2 px-4 pt-1 pb-2">
      <HeaderActions>
        <HeaderButton label={copied === "ok" ? t("Kopiert") : copied === "failed" ? t("Kopieren fehlgeschlagen") : t("Kopieren")} disabled={!shown} onClick={() => void copy()}>
          {copied === "ok" ? <Check size={14} weight="bold" /> : copied === "failed" ? <X size={14} weight="bold" className="text-red" /> : <Copy size={14} weight="bold" />}
        </HeaderButton>
        <HeaderButton
          label={t("Leeren")}
          disabled={!text}
          onClick={() => {
            run.current?.abort();
            // Clearing handed-over text drops it and the draft shows again, as it was.
            if (handed) incoming.set(null);
            else draft.set((d) => ({ ...d, text: "" }));
            setError(null);
            area.current?.focus();
          }}
        >
          <Trash size={14} weight="bold" />
        </HeaderButton>
      </HeaderActions>

      <div className="flex items-center gap-2">
        <Select
          width="w-48"
          value={pickedFrom}
          options={[
            { value: "auto", label: pickedFrom === "auto" && from ? t("Erkannt: {lang}", { lang: nameOf(from) }) : t("Sprache erkennen") },
            ...LANGS.map((code) => ({ value: code, label: nameOf(code) })),
          ]}
          onChange={(v) => edit({ from: v })}
        />
        <HeaderButton label={t("Sprachen tauschen")} disabled={!from || from === to} onClick={swap}>
          <ArrowsLeftRight size={14} weight="bold" />
        </HeaderButton>
        <Select width="w-48" value={to} options={LANGS.map((code) => ({ value: code, label: nameOf(code) }))} onChange={(v) => edit({ to: v })} />
      </div>

      <div className="flex min-h-0 flex-1 gap-2">
        <textarea
          ref={area}
          dir="auto"
          value={text}
          onChange={(e) => {
            setError(null);
            edit({ text: e.target.value });
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
          aria-label={t("Text zum Übersetzen")}
          placeholder={t("Text eingeben oder einfügen")}
          className={field}
        />
        <textarea readOnly dir="auto" value={shown} aria-label={t("Übersetzung")} placeholder={t("Übersetzung")} className={`${field} text-label-2`} />
      </div>

      <div className="flex h-7 items-center gap-2 text-caption text-label-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {ocrLabel && (
            <span className={`min-w-0 truncate ${handed?.engine === "fallback" ? "text-orange" : ""}`} title={ocrLabel}>
              {ocrLabel}
            </span>
          )}
          {ocrLabel && note && <span aria-hidden>·</span>}
          {note}
        </div>
        <span className={`tabular-nums ${text.length > MAX_CHARS ? "text-orange" : ""}`}>
          {text.length.toLocaleString(locale())} / {MAX_CHARS.toLocaleString(locale())}
        </span>
        <Button primary disabled={busy || (p.kind !== "local" && p.kind !== "provider" && p.kind !== "deepl")} onClick={() => void translate()}>
          <span title={`${isMac ? "Cmd" : t("Strg")} + Enter`}>{t("Übersetzen")}</span>
        </Button>
      </div>
    </div>
  );
}
