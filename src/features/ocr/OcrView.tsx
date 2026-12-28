import { useEffect, useRef, useState } from "react";
import { Check, Copy, Crop, Translate, Trash, X } from "../../ui/iconset";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { Button } from "../../ui/controls";
import { BusyDots } from "../../ui/BusyDots";
import { locale, t } from "../../i18n";
import { showOwnCopyNotice } from "../status/store";
import { clearOcr, ocrState, pickOcrRegion, setOcrText } from "./store";
import { openOn } from "../../notch/nav";
import { sendOcrToTranslate } from "../translate/selection";

/*
 * Text recognition: pick a region on the screen, read its text with the engine set in
 * Settings, then edit or copy it here, or hand it to the Translate tool with its button
 * (memory only, that tool's draft untouched). Nothing leaves this PC by recognising:
 * the recognition itself is Windows' OCR or the enhanced component (capture/find.rs).
 *
 *   Texterkennung                            [⧉] [🗑]
 *   [Bereich auswählen]
 *   ┌──────────────────────────────────────────────┐
 *   │ The recognised text, editable.               │
 *   └──────────────────────────────────────────────┘
 *   Erweiterte Texterkennung              32 Zeichen
 */
export function OcrView() {
  const { text, engine, error, busy } = ocrState.use();
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    area.current?.focus({ preventScroll: true });
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
      showOwnCopyNotice();
    } catch {
      setCopied("failed");
    }
    window.setTimeout(() => setCopied(null), 1600);
  };

  const field =
    "h-full w-full resize-none rounded-[12px] bg-fill-1 px-3 py-2 text-body text-label outline-none [scrollbar-width:thin] placeholder:text-label-4";

  return (
    <div className="flex h-full flex-col gap-2 px-4 pt-1 pb-2">
      <HeaderActions>
        <HeaderButton label={copied === "ok" ? t("Kopiert") : copied === "failed" ? t("Kopieren fehlgeschlagen") : t("Kopieren")} disabled={!text} onClick={() => void copy()}>
          {copied === "ok" ? <Check size={14} weight="bold" /> : copied === "failed" ? <X size={14} weight="bold" className="text-red" /> : <Copy size={14} weight="bold" />}
        </HeaderButton>
        <HeaderButton label={t("Leeren")} disabled={!text && !error && !busy} onClick={() => { clearOcr(); area.current?.focus(); }}>
          <Trash size={14} weight="bold" />
        </HeaderButton>
      </HeaderActions>

      <div className="flex items-center gap-2">
        <Button primary icon={Crop} disabled={busy} onClick={() => void pickOcrRegion()}>
          {busy ? (
            <span className="flex items-center gap-1">
              {t("Text wird erkannt …").replace(/\s*…$/, "")}
              <BusyDots />
            </span>
          ) : (
            t("Bereich auswählen")
          )}
        </Button>
        <Button icon={Translate} disabled={!text.trim() || busy} onClick={() => { sendOcrToTranslate(text, engine); openOn("translate"); }}>
          {t("Übersetzen")}
        </Button>
      </div>

      <div className="min-h-0 flex-1">
        <textarea
          ref={area}
          dir="auto"
          value={text}
          readOnly={busy}
          aria-busy={busy}
          onChange={(e) => setOcrText(e.target.value)}
          onKeyDown={(e) => {
            // Escape leaves the field first, so it does not also close the notch.
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
          spellCheck={false}
          aria-label={t("Erkannter Text")}
          placeholder={t("Einen Bereich auf dem Bildschirm auswählen, um den Text darin zu erkennen.")}
          className={field}
        />
      </div>

      {error && (
        <div className="max-h-24 shrink-0 overflow-auto rounded-[12px] bg-fill-1 px-3 py-2 text-caption whitespace-pre-wrap break-all text-red select-text [scrollbar-width:thin]">{error}</div>
      )}

      <div className="flex h-7 items-center gap-2 text-caption text-label-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {engine && (
            <span
              className={`truncate ${engine === "fallback" ? "text-orange" : ""}`}
              title={engine === "fallback" ? t("Erweiterte Texterkennung nicht verfügbar; Windows OCR hat gelesen. In den Einstellungen auf Windows OCR umstellen, um diesen Hinweis auszuschalten") : undefined}
            >
              {engine === "enhanced" ? t("Erweiterte Texterkennung") : engine === "windows" ? "Windows OCR" : t("Erweiterte Texterkennung nicht verfügbar; Windows OCR hat gelesen. In den Einstellungen auf Windows OCR umstellen, um diesen Hinweis auszuschalten")}
            </span>
          )}
        </div>
        <span className="tabular-nums">{t("{n} Zeichen", { n: text.length.toLocaleString(locale()) })}</span>
      </div>
    </div>
  );
}
