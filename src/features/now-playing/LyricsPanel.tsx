import { useEffect, useRef } from "react";
import { motion } from "motion/react";
import { MicrophoneStage, PencilSimple, Plus, Trash } from "../../ui/iconset";
import { content } from "../../design/motion";
import { media, type NowPlaying } from "../../platform/media";
import { settings } from "../../settings/store";
import { Button } from "../../ui/controls";
import {
  linesOf,
  lyricsDraft,
  manualKey,
  removeManualLyricsByKey,
  saveManualLyricsByKey,
  useLyricIndex,
  useLyrics,
  useManualLyricsText,
  useManualLyricsTextByKey,
  useOfflineTranslation,
  useRomanized,
} from "./lyrics";
import { MANUAL_LYRICS_MAX_CHARS, draftShows, draftTyped, type LyricWord } from "./lrc";
import { t } from "../../i18n";

/**
 * Height the panel adds to the notch (separator included): room for the sung line with the one before and after it in
 * full, more when a romanisation or translation sits under each line.
 */
export const lyricsPanel = (subLines: boolean) => (subLines ? 236 : 176);
/** After the wheel moves the list, it stays where the user put it this long. */
const HOLD_SCROLL_MS = 3000;

/**
 * Synced lyrics under the controls: the sung line bright and centred, the others dim, scrolling along by itself. With
 * word timing the sung line lights up word by word; translation and romanisation sit small under each line when on.
 * A click on a line jumps there when the player allows seeking. When no lyrics are found (or manual lyrics are saved),
 * the user can paste synced LRC or plain lyrics directly (#255).
 */
export function LyricsPanel({ np }: { np: NowPlaying }) {
  const music = settings.use().music;
  const state = useLyrics(np, true);
  const savedManual = useManualLyricsText(np);
  const kept = lyricsDraft.use();
  const draft = kept && draftShows(kept, manualKey(np)) ? kept : null;
  const editing = draft !== null;
  const draftSaved = useManualLyricsTextByKey(draft?.key ?? null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // A hover opens the notch without the keyboard: a caret put in the field then would hold it open.
    if (editing && document.hasFocus()) editorRef.current?.focus({ preventScroll: true });
  }, [editing]);

  // Translation first: a romanisation arriving later must not restart it.
  const lines = useRomanized(useOfflineTranslation(np, linesOf(state), music.lyricTranslation && music.offlineTranslation === true), music.lyricRoman);
  const index = useLyricIndex(lines, np);
  const list = useRef<HTMLDivElement>(null);
  // No wheel yet: 0 would read as one in the page's first seconds (performance.now() counts from the load) and hold the first scroll
  const userScrolledAt = useRef(-Infinity);

  useEffect(() => {
    const el = list.current;
    if (!el || performance.now() - userScrolledAt.current < HOLD_SCROLL_MS) return;
    const row = el.querySelectorAll("button")[Math.max(0, index)] as HTMLElement | undefined;
    if (row) el.scrollTo({ top: row.offsetTop - (el.clientHeight - row.offsetHeight) / 2, behavior: "smooth" });
  }, [index, lines, editing]);

  const plainLines = state?.kind === "plain" ? state.lines : null;
  const isManual = (state?.kind === "synced" && state.manual === true) || state?.kind === "plain";
  const canAdd = np.title.trim() !== "" && state?.kind !== "loading";

  const openEditor = () => {
    lyricsDraft.set({ key: manualKey(np), title: np.title, artist: np.artist, opened: savedManual, text: savedManual });
  };
  const closeEditor = () => lyricsDraft.set(null);
  const save = () => {
    if (!draft || !draft.text.trim()) return;
    saveManualLyricsByKey(draft.key, draft.text);
    lyricsDraft.set(null);
  };
  const remove = () => {
    if (!draft) return;
    removeManualLyricsByKey(draft.key);
    lyricsDraft.set(null);
  };

  const message =
    state?.kind === "loading" ? t("Songtext wird gesucht …")
    : state?.kind === "instrumental" ? t("Instrumental")
    : state?.kind === "offline" ? t("Die Songtext-Quellen sind gerade nicht erreichbar")
    : state?.kind === "skipped" ? t("Songtexte nur für Songs bis 20 Minuten mit bekannter Länge")
    : state?.kind === "nosource" ? t("Keine Songtext-Quelle ist an")
    : !lines && !plainLines ? t("Kein synchronisierter Songtext für diesen Song")
    : null;

  return (
    <motion.div
      className="flex min-h-0 flex-1 flex-col"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { ...content.enter, delay: 0.06 } }}
      exit={{ opacity: 0, transition: content.exit }}
    >
      <div className="mx-0.5 mt-2 mb-1 h-px shrink-0 bg-separator" />
      {draft ? (
        <div
          className="flex min-h-0 flex-1 flex-col gap-1.5 pt-1"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              // With a text typed in it only the field is left: the draft stays, and the next Escape closes the notch.
              if (draftTyped(draft)) (e.target as HTMLElement).blur();
              else closeEditor();
            } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
        >
          <div dir="auto" className="truncate px-0.5 text-caption font-medium text-label-2">
            {draft.artist ? `${draft.title} · ${draft.artist}` : draft.title}
          </div>
          <textarea
            ref={editorRef}
            dir="auto"
            value={draft.text}
            maxLength={MANUAL_LYRICS_MAX_CHARS}
            onChange={(e) => {
              const text = e.target.value;
              lyricsDraft.set((cur) => (cur ? { ...cur, text } : cur));
            }}
            spellCheck={false}
            aria-label={t("Songtext hinzufügen")}
            placeholder={t("Songtext oder LRC einfügen (z. B. [00:12.34] Zeile)")}
            className="min-h-0 flex-1 resize-none rounded-[10px] bg-fill-1 px-2.5 py-2 text-footnote text-label outline-none [scrollbar-width:thin] placeholder:text-label-4"
          />
          <div className="flex items-center justify-end gap-1.5">
            {draftSaved && (
              <button
                type="button"
                aria-label={t("Entfernen")}
                title={t("Entfernen")}
                onClick={remove}
                className="pressable me-auto flex h-6 items-center gap-1 rounded-[7px] px-2 text-caption font-medium text-red hover:bg-fill-2"
              >
                <Trash size={12} weight="bold" />
                {t("Entfernen")}
              </button>
            )}
            <Button onClick={closeEditor}>{t("Abbrechen")}</Button>
            <Button primary disabled={!draft.text.trim()} onClick={save}>{t("Speichern")}</Button>
          </div>
        </div>
      ) : message ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-footnote text-label-3">
          <div className="flex items-center gap-2">
            <MicrophoneStage size={14} weight="bold" />
            {message}
          </div>
          {canAdd && (
            <button
              type="button"
              onClick={openEditor}
              className="pressable flex items-center gap-1 rounded-[8px] bg-fill-1 px-2.5 py-1 text-caption font-medium text-label-2 hover:bg-fill-2 hover:text-label"
            >
              <Plus size={12} weight="bold" />
              {t("Songtext hinzufügen")}
            </button>
          )}
        </div>
      ) : plainLines ? (
        <div className="relative min-h-0 flex-1">
          <div
            // The next song's text starts at its top.
            key={manualKey(np)}
            className="absolute inset-0 overflow-y-auto px-2 py-2 [scrollbar-width:none]"
            style={{ maskImage: "linear-gradient(180deg, transparent, #000 10%, #000 90%, transparent)" }}
          >
            {plainLines.map((line, i) => (
              <p key={i} dir="auto" className={`text-center text-body font-medium leading-snug text-label-2 ${line ? "py-[2px]" : "h-3"}`}>
                {line}
              </p>
            ))}
          </div>
          <button
            type="button"
            aria-label={t("Songtext bearbeiten")}
            title={t("Songtext bearbeiten")}
            onClick={openEditor}
            className="pressable absolute top-1 end-0 flex size-6 items-center justify-center rounded-full bg-fill-1 text-label-3 hover:bg-fill-2 hover:text-label"
          >
            <PencilSimple size={12} weight="bold" />
          </button>
        </div>
      ) : (
        // A size container, so the spacers can be half its height: the first and last lines can then sit in the middle too.
        <div className="relative min-h-0 flex-1 [container-type:size]">
          <div
            ref={list}
            className="absolute inset-0 overflow-y-auto [scrollbar-width:none]"
            // Only the outer edges fade, so the lines before and after the sung one stay fully visible.
            style={{ maskImage: "linear-gradient(180deg, transparent, #000 14%, #000 86%, transparent)" }}
            onWheel={() => (userScrolledAt.current = performance.now())}
          >
            <div aria-hidden className="h-[calc(50cqh-14px)]" />
            {lines!.map((line, i) => (
              <button
                key={i}
                dir="auto"
                disabled={!np.canSeek}
                onClick={() => media.seek(line.time)}
                className={`block w-full px-2 py-[3px] text-center text-body font-semibold leading-snug transition-colors duration-300 enabled:cursor-pointer ${
                  // The lines just before and after the sung one stay readable; the rest step back.
                  i === index ? "text-label" : Math.abs(i - index) === 1 ? "text-label-3 enabled:hover:text-label-2" : "text-label-4 enabled:hover:text-label-2"
                }`}
              >
                {i === index && line.words && music.lyricWords ? <SungWords words={line.words} np={np} /> : line.text || "•••"}
                {music.lyricRoman && line.roman && <span className="block text-footnote font-medium opacity-70">{line.roman}</span>}
                {music.lyricTranslation && line.translation && <span dir="auto" className="block text-footnote font-medium opacity-70">{line.translation}</span>}
              </button>
            ))}
            <div aria-hidden className="h-[calc(50cqh-14px)]" />
          </div>
          {isManual && (
            <button
              type="button"
              aria-label={t("Songtext bearbeiten")}
              title={t("Songtext bearbeiten")}
              onClick={openEditor}
              className="pressable absolute top-1 end-0 flex size-6 items-center justify-center rounded-full bg-fill-1 text-label-3 hover:bg-fill-2 hover:text-label"
            >
              <PencilSimple size={12} weight="bold" />
            </button>
          )}
        </div>
      )}
    </motion.div>
  );
}

/** The sung line, word by word: words already sung bright, the rest dim. Only this line re-renders per word. */
function SungWords({ words, np }: { words: LyricWord[]; np: NowPlaying }) {
  const word = useLyricIndex(words, np);
  return words.map((w, j) => (
    <span key={j} className={`transition-colors duration-200 ${j <= word ? "text-label" : "text-label-3"}`}>
      {w.text}
    </span>
  ));
}
