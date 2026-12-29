import { isNotchWindow, isTaskbarWindow } from "../../lib/windowKind";
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isNative } from "../native";
import { sample, showcaseClips } from "../../dev/showcase-data";

export interface ClipItem {
  id: number;
  kind: "text" | "link" | "image" | "files";
  /** Text, link, "1920 × 1080" for images, file names (one per line) for files. */
  text: string;
  thumbnail: string | null;
  /** Files: how many entries are folders. */
  folders: number;
  /** Unix time in ms. */
  copiedAt: number;
}

/** all = clipboard tool on, text = only Ask needs the latest text, off = neither. */
export type ClipboardMode = "all" | "text" | "off";

export interface ClipPreview {
  src: string;
  width: number;
  height: number;
}

interface ClipboardSource {
  get(): ClipItem[];
  /** Large image preview (images and copied image files). */
  preview(id: number): Promise<ClipPreview | null>;
  /** The whole text of a text or link entry (the list holds only the start), null for others and above 100 KB. For the decode chips. */
  text(id: number): Promise<string | null>;
  /** What an image entry says in words: "text" reads it with Windows' OCR, a line to a line; "qr" is the QR code in it. Null with nothing of that kind; rejects "unsupported" off Windows for "text". */
  read(id: number, what: "text" | "qr"): Promise<string | null>;
  /** Opens an image entry's QR code in the browser when it is a web link: Rust reads the code again and opens http or https only (features/clipboard/qr.ts). */
  openQr(id: number): Promise<void>;
  subscribe(listener: () => void): () => void;
  copy(id: number): Promise<void>;
  /** Copies, then pastes into the app that had the keyboard before the notch (or the bar's panel) opened. False: there was none (or a Mac has not allowed Crest to press keys), so it is only copied. `again`: a double click's second click, which copies and pastes nothing and gives that app the keyboard back. */
  paste(id: number, again: boolean): Promise<boolean>;
  /** Drags the entry out into another app while the left button is down (Windows); resolves once it is dropped or cancelled. */
  dragOut(id: number): Promise<void>;
  remove(id: number): void;
  clear(): void;
  /** What gets recorded (from the enabled tools); drops entries the mode doesn't keep. */
  mode(mode: ClipboardMode): void;
}

function createNative(): ClipboardSource {
  let items: ClipItem[] = [];
  const listeners = new Set<() => void>();
  const set = (next: ClipItem[]) => {
    items = next;
    listeners.forEach((l) => l());
  };
  let loaded = false;
  const load = () => {
    if (loaded) return;
    loaded = true;
    void invoke<ClipItem[]>("clipboard_list").then(set);
    void listen<ClipItem[]>("clipboard://update", (e) => set(e.payload));
  };
  // The notch keeps the history from the start, a bar's window from the first Clipboard or Ask in its panel (subscribe); another
  // window would load every thumbnail for nothing.
  // shortcut: a bar keeps the history until its page reloads; drop it as the panel closes if its memory ever shows.
  if (isNotchWindow) load();

  return {
    get: () => items,
    subscribe(listener) {
      if (isTaskbarWindow) load();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    copy: (id) => invoke("clipboard_copy", { id }),
    paste: (id, again) => invoke<boolean>("clipboard_paste", { id, again }),
    preview: (id) => invoke<ClipPreview | null>("clipboard_preview", { id }),
    text: (id) => invoke<string | null>("clipboard_text", { id }),
    read: (id, what) => invoke<string | null>("clipboard_read", { id, what }),
    openQr: (id) => invoke("clipboard_open_qr", { id }),
    dragOut: (id) => invoke("clipboard_drag_out", { id }),
    remove: (id) => void invoke("clipboard_delete", { id }),
    clear: () => void invoke("clipboard_clear"),
    mode: (mode) => void invoke("clipboard_mode", { mode }),
  };
}

// Sample data for the browser prototype.
function createMock(): ClipboardSource {
  const now = Date.now();
  let items: ClipItem[] = sample ? showcaseClips.map(({ age, ...c }) => ({ ...c, copiedAt: now - age })) : [
    { id: 7, kind: "image", text: "1600 × 1000", thumbnail: demoImage(1600, 1000), folders: 0, copiedAt: now - 5_000 },
    { id: 8, kind: "image", text: "900 × 1400", thumbnail: demoImage(900, 1400), folders: 0, copiedAt: now - 60_000 },
    { id: 1, kind: "link", text: "https://github.com/Lakr233/NotchDrop", thumbnail: null, folders: 0, copiedAt: now - 20_000 },
    { id: 2, kind: "text", text: "Die letzten 10 % Feinschliff kosten die meiste Zeit.", thumbnail: null, folders: 0, copiedAt: now - 120_000 },
    { id: 3, kind: "files", text: "Rechnung-Oktober.pdf\nVertrag.docx", thumbnail: null, folders: 0, copiedAt: now - 840_000 },
    { id: 4, kind: "files", text: "Projekte", thumbnail: null, folders: 1, copiedAt: now - 1_800_000 },
    { id: 5, kind: "text", text: "SpringVector3NaturalMotionAnimation", thumbnail: null, folders: 0, copiedAt: now - 3_600_000 },
    { id: 6, kind: "text", text: "npm run tauri dev", thumbnail: null, folders: 0, copiedAt: now - 7_200_000 },
    // Things the decode chips recognise.
    { id: 9, kind: "text", text: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyLCJleHAiOjE3MDAwMDAwMDB9.sig", thumbnail: null, folders: 0, copiedAt: now - 9_000_000 },
    { id: 10, kind: "text", text: "1700000000", thumbnail: null, folders: 0, copiedAt: now - 9_100_000 },
    { id: 11, kind: "text", text: "SGVsbG8gV29ybGQsIHRoaXMgaXMgQmFzZTY0Lg==", thumbnail: null, folders: 0, copiedAt: now - 9_200_000 },
    { id: 12, kind: "text", text: "550e8400-e29b-41d4-a716-446655440000", thumbnail: null, folders: 0, copiedAt: now - 9_300_000 },
    { id: 13, kind: "text", text: '{"name":"crest","tools":["clipboard","timer"],"id":9007199254740993}', thumbnail: null, folders: 0, copiedAt: now - 9_400_000 },
    { id: 14, kind: "text", text: "#ff8800", thumbnail: null, folders: 0, copiedAt: now - 9_500_000 },
    { id: 15, kind: "link", text: "https://example.com/page?utm_source=news&utm_medium=email&id=7", thumbnail: null, folders: 0, copiedAt: now - 9_600_000 },
  ];
  const listeners = new Set<() => void>();
  const set = (next: ClipItem[]) => {
    items = next;
    listeners.forEach((l) => l());
  };
  const copy = async (id: number) => {
    const item = items.find((i) => i.id === id);
    if (item) set([{ ...item, copiedAt: Date.now() }, ...items.filter((i) => i.id !== id)]);
  };
  return {
    get: () => items,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    copy,
    // Nowhere to paste in the browser: only copied.
    paste: async (id, again) => {
      if (!again) await copy(id);
      return false;
    },
    async preview(id) {
      const item = items.find((i) => i.id === id);
      const [w, h] = item?.text.split(" × ").map(Number) ?? [];
      return item?.thumbnail && w ? { src: item.thumbnail, width: w, height: h } : null;
    },
    async text(id) {
      const item = items.find((i) => i.id === id);
      return item && (item.kind === "text" || item.kind === "link") ? item.text : null;
    },
    // The sample pictures are gradients: no words, no code in them.
    read: async () => null,
    openQr: async () => {},
    dragOut: async () => {},
    remove: (id) => set(items.filter((i) => i.id !== id)),
    clear: () => set([]),
    mode(mode) {
      const keep = (i: ClipItem) => mode === "all" || (mode === "text" && (i.kind === "text" || i.kind === "link"));
      if (items.some((i) => !keep(i))) set(items.filter(keep));
    },
  };
}

/** Browser prototype: generated image in the requested aspect ratio. */
function demoImage(w: number, h: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff9a5a"/><stop offset="0.5" stop-color="#c2417a"/><stop offset="1" stop-color="#2a1b5e"/></linearGradient></defs>
    <rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${w * 0.7}" cy="${h * 0.35}" r="${Math.min(w, h) * 0.18}" fill="#ffd27a" opacity="0.85"/>
    <path d="M0 ${h * 0.78} Q ${w * 0.3} ${h * 0.6} ${w * 0.55} ${h * 0.75} T ${w} ${h * 0.7} V ${h} H 0 Z" fill="#1b0f33" opacity="0.8"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const clipboard: ClipboardSource = isNative ? createNative() : createMock();

export function useClipboard(): ClipItem[] {
  return useSyncExternalStore(clipboard.subscribe, clipboard.get);
}
