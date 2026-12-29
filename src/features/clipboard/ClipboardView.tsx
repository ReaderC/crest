import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowSquareOut,
  ArrowsOutSimple,
  Check,
  ClipboardText,
  Code,
  Copy,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileDoc,
  FilePdf,
  FileVideo,
  FileXls,
  Files,
  Folder,
  ImageSquare,
  LinkSimple,
  QrCode,
  TextAa,
  Trash,
  X,
  type Icon,
} from "../../ui/iconset";
import { content, fade, springs } from "../../design/motion";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { MAX_SIZE, requestSize } from "../../notch/size";
import { findTab } from "../../notch/tabs";
import { clipboard, useClipboard, type ClipItem, type ClipPreview } from "../../platform/clipboard";
import { noWinApis } from "../../platform/native";
import { Redacted, Segmented } from "../../ui/controls";
import { settings } from "../../settings/store";
import { usePresenting } from "../privacy/store";
import { useDragOut, type DragHandlers } from "../../ui/dragOut";
import { wheelSideways } from "../window/panel";
import { t, tBackend } from "../../i18n";
import { clickAction } from "./click";
import { isCode } from "./code";
import { ClipChip, ClipDecodePane } from "./ClipChip";
import { qrAction } from "./qr";

const kindIcon: Record<ClipItem["kind"], Icon> = {
  text: TextAa,
  link: LinkSimple,
  image: ImageSquare,
  files: Files,
};

type Filter = "all" | "text" | "code" | "link" | "image" | "files";
const filters: { value: Filter; label: string }[] = [
  { value: "all", label: "Alle" },
  { value: "text", label: "Text" },
  { value: "code", label: "Code" },
  { value: "link", label: "Links" },
  { value: "image", label: "Bilder" },
  { value: "files", label: "Dateien" },
];

/** Height of the card row; the image preview attaches below it. */
const ROW_H = 146;
const PREVIEW_MAX_H = 290;
/** Gap + row below the image (size, buttons). */
const PREVIEW_CHROME = 46;

type LoadedPreview = ClipPreview & { w: number; h: number };

/**
 * History as a horizontal card row, newest on the left. The wheel scrolls sideways,
 * edges fade out. Click copies back (with Paste directly on, also pastes), × removes.
 * Images: click opens a large preview; the notch grows down smoothly for it.
 * A card or the preview dragged out gives the entry to another app, as the Shelf does (Windows).
 */
export function ClipboardView() {
  const all = useClipboard();
  const pasteOn = settings.use().clipPaste === true;
  const now = useNow(30_000);
  const scroller = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [previewId, setPreviewId] = useState<number | null>(null);
  /** The last drag out's error (e.g. the files are gone), shown briefly in the header. */
  const [failed, setFailed] = useState<string | null>(null);
  const code = useCodeIds(all);
  // Text and Code split the text entries between them.
  const items =
    filter === "all"
      ? all
      : all.filter((i) =>
          filter === "code" ? code.has(i.id) : filter === "text" ? i.kind === "text" && !code.has(i.id) : i.kind === filter || (filter === "image" && !!i.thumbnail),
        );
  const hidden = usePresenting();
  // previewId also holds the entry whose decoded view is open (ClipChip); only images have a large preview.
  // An entry whose preview cannot be built is copied (or pasted) directly, as a click on a card without a preview is.
  const preview = usePreview(hidden || !all.find((i) => i.id === previewId)?.thumbnail ? null : previewId, (id) => {
    setPreviewId(null);
    void pick(id, pasteOn);
  });

  // Drop the preview when its entry disappears or the presentation mode starts.
  useEffect(() => {
    if (previewId !== null && (hidden || !all.some((i) => i.id === previewId))) setPreviewId(null);
  }, [all, previewId, hidden]);

  // Vertical wheel → horizontal scroll; the strip comes and goes with an empty history.
  useEffect(() => wheelSideways(scroller.current), [all.length === 0]);

  // `again`: a double click's second click, by then on the entry that slid into the first one's place. After a paste it only gives the
  // keyboard back.
  const pick = async (id: number, paste: boolean, again = false) => {
    if (again && !paste) return;
    let pasted = false;
    try {
      if (paste) pasted = await clipboard.paste(id, again);
      else await clipboard.copy(id);
    } catch {
      return;
    }
    // The app it went to has the keyboard back, so the notch is closing; "Copied" shows when it was only copied.
    if (pasted || again) return;
    setCopied(id);
    scroller.current?.scrollTo({ left: 0, behavior: "smooth" });
    window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1200);
  };

  useEffect(() => {
    if (!failed) return;
    const timer = window.setTimeout(() => setFailed(null), 4000);
    return () => window.clearTimeout(timer);
  }, [failed]);

  // Not in presentation mode: the drop would show the hidden entry in the app on screen, as a paste would.
  const dragOut = useDragOut((id: number) =>
    hidden || noWinApis ? null : clipboard.dragOut(id).catch((e: unknown) => setFailed(`${t("Ziehen fehlgeschlagen")}: ${tBackend(String(e))}`)),
  );
  const dragProps = (id: number) => ({
    ...dragOut.handlers(id),
    onClickCapture: (e: MouseEvent) => {
      if (dragOut.swallowClick()) e.stopPropagation();
    },
  });

  if (all.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-0.5 pb-2">
        <span className="text-body text-label-2">{t("Noch nichts kopiert")}</span>
        <span className="text-caption text-label-3">{t("Text, Links, Bilder und Dateien erscheinen hier")}</span>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <HeaderActions>
        {failed !== null && (
          <span role="alert" title={failed} className="me-1 max-w-52 truncate text-caption text-red">
            {failed}
          </span>
        )}
        <Segmented label={t("Zwischenablage")} id="clip-filter" size="sm" value={filter} onChange={setFilter} options={filters.map((f) => ({ ...f, label: t(f.label) }))} />
        <HeaderButton
          label={t("Alle löschen")}
          onClick={() => {
            setPreviewId(null);
            clipboard.clear();
          }}
        >
          <Trash size={14} weight="bold" />
        </HeaderButton>
      </HeaderActions>

      <div
        ref={scroller}
        className="flex shrink-0 gap-2 overflow-x-auto px-4 pt-1 [scrollbar-width:none]"
        style={{ height: ROW_H, maskImage: "linear-gradient(90deg, transparent, #000 12px, #000 calc(100% - 24px), transparent)" }}
      >
        {items.length === 0 && <div className="flex w-full items-center justify-center text-body text-label-3">{t("Nichts in dieser Kategorie")}</div>}
        <AnimatePresence initial={false} mode="popLayout">
          {items.map((item) => (
            <motion.div
              key={item.id}
              layout
              transition={springs.snappy}
              initial={{ opacity: 0, transform: "scale(0.94)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.94)", transition: fade }}
              className="group relative h-full w-[128px] shrink-0"
              {...dragProps(item.id)}
            >
              <Card
                item={item}
                code={code.has(item.id)}
                now={now}
                hidden={hidden}
                copied={copied === item.id}
                selected={previewId === item.id}
                onClick={(e) => {
                  const action = clickAction(item, { paste: pasteOn, hidden });
                  if (action === "preview") setPreviewId((p) => (p === item.id ? null : item.id));
                  else void pick(item.id, action === "paste", e.detail > 1);
                }}
              />
              <div className="absolute top-2 end-2 flex gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
                {item.thumbnail && !hidden && (
                  <CardButton label={pasteOn ? t("Einfügen") : t("Kopieren")} icon={pasteOn ? ClipboardText : Copy} onClick={(e) => void pick(item.id, pasteOn, e.detail > 1)} />
                )}
                <CardButton label={t("Entfernen")} icon={X} onClick={() => clipboard.remove(item.id)} />
              </div>
              <ClipChip item={item} open={previewId === item.id} onToggle={() => setPreviewId((p) => (p === item.id ? null : item.id))} />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {previewId !== null && preview && (
          <PreviewPane key="preview" id={previewId} preview={preview} paste={pasteOn} drag={dragOut.handlers(previewId)} onPick={(e) => void pick(previewId, pasteOn, e.detail > 1)} onClose={() => setPreviewId(null)} />
        )}
      </AnimatePresence>
      <ClipDecodePane id={previewId} onClose={() => setPreviewId(null)} />
    </div>
  );
}

function CardButton({ label, icon: I, onClick }: { label: string; icon: Icon; onClick: (e: MouseEvent) => void }) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      className="pressable flex size-5 items-center justify-center rounded-full bg-fill-3 text-label-2 backdrop-blur-md hover:text-label"
    >
      <I size={10} weight="bold" />
    </button>
  );
}

/**
 * Loads the large preview and tells the notch the right height:
 * the image as large as its aspect ratio allows, at most PREVIEW_MAX_H tall.
 */
function usePreview(id: number | null, onFail: (id: number) => void): LoadedPreview | null {
  const [data, setData] = useState<LoadedPreview | null>(null);
  useEffect(() => {
    if (id === null) {
      setData(null);
      requestSize("clipboard", null);
      return;
    }
    let alive = true;
    void clipboard.preview(id).then((p) => {
      if (!alive) return;
      if (!p) {
        setData(null);
        requestSize("clipboard", null);
        onFail(id);
        return;
      }
      const base = findTab("clipboard")!.size;
      // As tall as possible without growing past the window.
      const h = Math.min(PREVIEW_MAX_H, MAX_SIZE.h - base.h - PREVIEW_CHROME, ((base.w - 32) * p.height) / p.width);
      setData({ ...p, w: (h * p.width) / p.height, h });
      requestSize("clipboard", { w: base.w, h: base.h + h + PREVIEW_CHROME });
    });
    return () => {
      alive = false;
    };
  }, [id]);
  useEffect(() => () => requestSize("clipboard", null), []);
  return data;
}

/**
 * The words in an image entry: its QR code, looked for as the preview opens, and its text read with Windows' OCR when asked,
 * then copied, so it joins the history. `note` says for a moment what happened, in the size's place.
 */
function useImageWords(id: number) {
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setQr(null);
    let alive = true;
    clipboard.read(id, "qr").then((q) => alive && setQr(q), () => {});
    return () => {
      alive = false;
    };
  }, [id]);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), 2500);
    return () => window.clearTimeout(timer);
  }, [note]);
  const copy = (text: string, done: string) => navigator.clipboard.writeText(text).then(() => setNote(done), () => setNote(t("Kopieren fehlgeschlagen")));
  const copyText = () => {
    setBusy(true);
    clipboard
      .read(id, "text")
      .then((text) => (text ? copy(text, t("Text kopiert")) : setNote(t("Kein Text im Bild erkannt"))), () => setNote(t("Text nicht lesbar")))
      .finally(() => setBusy(false));
  };
  const action = qr === null ? ({ kind: "none" } as const) : qrAction(qr);
  // A link opens only through Rust, which reads the code again (clipboard.rs clipboard_open_qr).
  const pressQr = () => {
    if (action.kind === "open") clipboard.openQr(id).catch(() => setNote(t("Link nicht geöffnet")));
    else if (action.kind === "copy" && qr) void copy(qr, t("QR-Inhalt kopiert"));
  };
  return { action, busy, note, copyText, pressQr };
}

function PreviewPane({ id, preview, paste, drag, onPick, onClose }: { id: number; preview: LoadedPreview; paste: boolean; drag: DragHandlers; onPick: (e: MouseEvent) => void; onClose: () => void }) {
  const words = useImageWords(id);
  const { action } = words;
  return (
    <motion.div
      className="flex min-h-0 flex-1 flex-col items-center gap-1.5 px-4 pt-2.5"
      initial={{ opacity: 0, transform: "translateY(-6px)" }}
      animate={{ opacity: 1, transform: "translateY(0px)", transition: { ...content.enter, delay: 0.08 } }}
      exit={{ opacity: 0, transition: content.exit }}
    >
      {/* Image change: crossfade on top of each other, the area itself stays put. */}
      <div className="relative" style={{ width: preview.w, height: preview.h }} {...drag}>
        <AnimatePresence initial={false}>
          <motion.img
            key={preview.src}
            src={preview.src}
            alt=""
            draggable={false}
            className="absolute inset-0 size-full rounded-[12px] object-contain"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: content.enter }}
            exit={{ opacity: 0, transition: content.exit }}
          />
        </AnimatePresence>
      </div>
      <div className="flex w-full items-center justify-between" style={{ maxWidth: Math.max(preview.w, 240) }}>
        <span aria-live="polite" className="tabular flex min-w-0 items-center gap-1 truncate text-caption text-label-3">
          {words.note ?? (
            <>
              <ArrowsOutSimple size={11} weight="bold" /> {preview.width} × {preview.height}
            </>
          )}
        </span>
        <div className="flex shrink-0 gap-0.5">
          {action.kind !== "none" && (
            <HeaderButton label={action.kind === "open" ? t("{name} öffnen", { name: action.host }) : t("QR-Inhalt kopieren")} onClick={words.pressQr}>
              {action.kind === "open" ? <ArrowSquareOut size={13} weight="bold" /> : <QrCode size={13} weight="bold" />}
            </HeaderButton>
          )}
          {/* Windows' OCR: a Mac has none here. */}
          {!noWinApis && (
            <HeaderButton label={t("Text kopieren")} disabled={words.busy} onClick={words.copyText}>
              <TextAa size={13} weight="bold" />
            </HeaderButton>
          )}
          <HeaderButton label={paste ? t("Einfügen") : t("Kopieren")} onClick={onPick}>
            {paste ? <ClipboardText size={13} weight="bold" /> : <Copy size={13} weight="bold" />}
          </HeaderButton>
          <HeaderButton label={t("Vorschau schließen")} onClick={onClose}>
            <X size={13} weight="bold" />
          </HeaderButton>
        </div>
      </div>
    </motion.div>
  );
}

function Card(props: { item: ClipItem; code: boolean; now: number; hidden: boolean; copied: boolean; selected: boolean; onClick: (e: MouseEvent) => void }) {
  const { item, now, copied, hidden } = props;
  const KindIcon = props.code ? Code : kindIcon[item.kind];
  // Images and copied image files fill the card (not in presentation mode).
  const isImage = !!item.thumbnail && !hidden;

  return (
    <button
      onClick={props.onClick}
      title={hidden ? t("Ausgeblendet") : isImage ? t("Vorschau") : item.text}
      className={`pressable pressable-fill relative flex size-full flex-col justify-between overflow-hidden rounded-[14px] bg-fill-1 p-3 text-start ${
        props.selected ? "ring-2 ring-label ring-inset" : ""
      }`}
    >
      {isImage && (
        <>
          <img src={item.thumbnail!} alt="" draggable={false} className="absolute inset-0 size-full object-cover" />
          {/* Gradient so icon and time stay readable on any image. */}
          <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/50" />
        </>
      )}

      <div className="relative flex items-center justify-between text-label-3">
        <KindIcon size={14} weight="bold" className={isImage ? "text-label" : undefined} />
        <span className={`text-caption transition-opacity duration-150 group-hover:opacity-0 ${isImage ? "text-label-2" : ""}`}>
          {relative(item.copiedAt, now)}
        </span>
      </div>

      {hidden ? <Redacted lines={3} className="relative" /> : <Body item={item} code={props.code} />}

      <AnimatePresence>
        {copied && (
          <motion.div
            className="absolute inset-0 flex items-center justify-center gap-1.5 bg-black/55 text-footnote font-medium text-label backdrop-blur-md"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={fade}
          >
            <Check size={14} weight="bold" /> {t("Kopiert")}
          </motion.div>
        )}
      </AnimatePresence>
    </button>
  );
}

function Body({ item, code }: { item: ClipItem; code: boolean }) {
  switch (item.kind) {
    case "image":
      return <p className="relative text-caption font-medium text-label-2 tabular">{item.text}</p>;
    case "files": {
      const names = item.text.split("\n");
      const FileIcon = item.folders === names.length ? Folder : fileIcon(names[0]);
      return (
        <div className="relative min-w-0">
          {!item.thumbnail && <FileIcon size={26} weight="duotone" className="mb-1.5 text-label-2" />}
          <p className="line-clamp-2 text-footnote font-medium text-label [overflow-wrap:anywhere]">{names[0]}</p>
          {names.length > 1 && <p className="text-caption text-label-3">{t("+{n} weitere", { n: names.length - 1 })}</p>}
        </div>
      );
    }
    case "link": {
      const { host, rest } = splitUrl(item.text);
      return (
        <div className="relative min-w-0">
          <p className="truncate text-footnote font-semibold text-link">{host}</p>
          {rest && <p dir="ltr" className="line-clamp-2 text-caption text-label-3 [overflow-wrap:anywhere]">{rest}</p>}
        </div>
      );
    }
    default:
      if (code) return <p dir="ltr" className="relative line-clamp-4 font-mono text-[11px] leading-[14px] whitespace-pre text-label-2">{item.text}</p>;
      return <p className="relative line-clamp-3 text-footnote text-label-2 [overflow-wrap:anywhere]">{item.text}</p>;
  }
}

const fileTypes: [RegExp, Icon][] = [
  [/\.pdf$/i, FilePdf],
  [/\.(docx?|odt|rtf|txt|md|pages)$/i, FileDoc],
  [/\.(xlsx?|csv|ods|numbers)$/i, FileXls],
  [/\.(zip|rar|7z|tar|gz)$/i, FileArchive],
  [/\.(mp3|wav|flac|m4a|ogg|aac)$/i, FileAudio],
  [/\.(mp4|mov|mkv|avi|webm)$/i, FileVideo],
  [/\.(png|jpe?g|webp|gif|bmp|heic|svg|ico)$/i, ImageSquare],
  [/\.(tsx?|jsx?|rs|py|cs|json|html?|css|ya?ml|toml|sh|ps1)$/i, FileCode],
];

function fileIcon(name: string): Icon {
  return fileTypes.find(([re]) => re.test(name))?.[1] ?? File;
}

/** "https://www.github.com/a/b?x" → host "github.com", rest "/a/b?x". */
function splitUrl(url: string): { host: string; rest: string } {
  try {
    const u = new URL(url.startsWith("www.") ? `https://${url}` : url);
    const rest = `${u.pathname === "/" ? "" : u.pathname}${u.search}${u.hash}`;
    let decoded = rest;
    try {
      decoded = decodeURI(rest);
    } catch {
      // Invalid %-sequence → show it raw.
    }
    return { host: u.hostname.replace(/^www\./, ""), rest: decoded };
  } catch {
    return { host: url, rest: "" };
  }
}

/** Ids of the text entries that look like code; each text is checked once per history change. */
function useCodeIds(items: ClipItem[]): Set<number> {
  return useMemo(() => new Set(items.filter((i) => i.kind === "text" && isCode(i.text)).map((i) => i.id)), [items]);
}

function useNow(interval: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(id);
  }, [interval]);
  return now;
}

function relative(time: number, now: number): string {
  const s = Math.max(0, (now - time) / 1000);
  if (s < 60) return t("Jetzt");
  if (s < 3600) return t("{n} Min.", { n: Math.floor(s / 60) });
  if (s < 86_400) return t("{n} Std.", { n: Math.floor(s / 3600) });
  return t("{n} T.", { n: Math.floor(s / 86_400) });
}
