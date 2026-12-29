import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createStore } from "../lib/store";
import { isNative } from "./native";
import { demo } from "../dev/showcase-data";

/*
 * Quick drop: drag files from Explorer onto the notch.
 * A normal HTML5 drop everywhere. In the app WebView2 hands the `File` objects to Rust
 * (`src-tauri/src/drop.rs`), which sends back real paths; the browser only gets
 * file names (for design work).
 *
 * `dragging` drives the notch (opens on the Shelf), `dropped` holds the paths
 * the Shelf takes and then clears.
 */
export const drop = createStore<{ dragging: boolean; dropped: string[] | null }>({ dragging: false, dropped: null });

/**
 * A drag out of the Shelf or the Clipboard is running: its own drop overlay and drops back stay quiet, and it doesn't count as a quick
 * drop. Counted, it held the notch open, which kept the whole window clickable and swallowed the drop into the app
 * below the panel (issue #22).
 */
export const draggingOut = createStore(false);

/**
 * The open tool takes apps (the Launcher, while it shows): a drop goes to Rust as "launcher-drop", which pins the exes and
 * shortcuts among the files and sends the others on to the Shelf as any drop. The drag does not switch to the Shelf meanwhile.
 */
export const appDrop = createStore(false);

/**
 * The open Files tool takes the files, while it shows: a drop goes to Rust as "files-drop" and its paths come back as
 * "files://drop" to this handler alone (in the browser at once), never to the Shelf. Null while the tool is closed.
 */
export const filesDrop = createStore<((paths: string[]) => void) | null>(null);

/** Demo: the files the visitor dropped or pasted, by the made-up path the Shelf shows. They stay in this page's memory. */
export const demoFiles = new Map<string, File>();
/** Demo: the text of the last paste, which the Shelf reads like the clipboard (the page may not read the real one). */
export const demoPaste = { text: "" };

const demoPath = (f: File) => {
  // Two files with one name get different folders, like two real paths, so the second doesn't replace the first.
  let path = `C:\\Users\\demo\\Downloads\\${f.name}`;
  for (let n = 2; demoFiles.has(path); n++) path = `C:\\Users\\demo\\Downloads ${n}\\${f.name}`;
  demoFiles.set(path, f);
  return path;
};

export function takeDropped(): string[] | null {
  const paths = drop.get().dropped;
  if (paths) drop.set((s) => ({ ...s, dropped: null }));
  return paths;
}

/**
 * Ctrl+V: files (or a copied image/screenshot) from the clipboard land in the active
 * tool just like a drop. Returns false if there was nothing suitable.
 */
export async function pasteFiles(): Promise<boolean> {
  const paths = isNative
    ? await invoke<string[]>("clipboard_paste_files").catch(() => [])
    : [`C:\\Users\\Demo\\Pictures\\Crest\\Pasted ${new Date().toLocaleTimeString("en-GB").replaceAll(":", "-")}.png`];
  if (paths.length === 0) return false;
  drop.set({ dragging: false, dropped: paths });
  return true;
}

/** Ctrl+V outside text fields → `pasteFiles`. For the Shelf. */
export function usePasteFiles(onEmpty?: () => void) {
  useEffect(() => {
    // Demo: Ctrl+V brings the visitor's real clipboard (a copied file or screenshot) through the paste event.
    if (demo) {
      const onPaste = (e: ClipboardEvent) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
        const files = [...(e.clipboardData?.files ?? [])];
        e.preventDefault();
        if (files.length) drop.set({ dragging: false, dropped: files.map(demoPath) });
        else {
          demoPaste.text = e.clipboardData?.getData("text/plain") ?? "";
          onEmpty?.();
        }
      };
      window.addEventListener("paste", onPaste);
      return () => window.removeEventListener("paste", onPaste);
    }
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.key.toLowerCase() === "v")) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
      e.preventDefault();
      void pasteFiles().then((ok) => !ok && onEmpty?.());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEmpty]);
}

/** WebView2 bridge (app only). */
const webview = (window as { chrome?: { webview?: { postMessageWithAdditionalObjects(msg: string, objects: unknown[]): void } } }).chrome?.webview;

/** Hands dropped `files` to Rust under `message` (src-tauri/src/drop.rs), which reads their paths; false in the browser, where a page gets none. */
export function postFiles(message: string, files: File[]): boolean {
  if (!webview) return false;
  webview.postMessageWithAdditionalObjects(message, files);
  return true;
}

let started = false;

export function startDropListener() {
  if (started) return;
  started = true;

  if (isNative) void listen<string[]>("notch://drop", ({ payload }) => drop.set({ dragging: false, dropped: payload }));
  if (isNative) void listen<string[]>("files://drop", ({ payload }) => filesDrop.get()?.(payload));

  // HTML5 drag. Only files count, not selected text.
  let depth = 0;
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
  // Enter and leave skip the same drags, so the depth stays balanced.
  const quickDrop = (e: DragEvent) => hasFiles(e) && !draggingOut.get();
  window.addEventListener("dragenter", (e) => {
    if (!quickDrop(e)) return;
    depth++;
    drop.set((s) => ({ ...s, dragging: true }));
  });
  window.addEventListener("dragleave", (e) => {
    if (!quickDrop(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) drop.set((s) => ({ ...s, dragging: false }));
  });
  window.addEventListener("dragover", (e) => {
    if (hasFiles(e)) return e.preventDefault();
    // A link or text outside a zone that takes it (the Shelf's own handlers come first): WebView2 would open it in the
    // notch itself. Refused here, so the cursor shows it can't be dropped.
    if (!e.defaultPrevented) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    }
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) e.preventDefault();
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    // Let go over Crest itself: a card dragged out stays where it was.
    if (draggingOut.get()) return;
    depth = 0;
    const files = [...(e.dataTransfer?.files ?? [])];
    const toFiles = filesDrop.get();
    if (toFiles) {
      drop.set((s) => ({ ...s, dragging: false }));
      if (!postFiles("files-drop", files)) toFiles(files.map(demoPath));
      return;
    }
    // Paths come back asynchronously as "notch://drop" (and the Launcher's pins as "launcher://pinned").
    if (postFiles(appDrop.get() ? "launcher-drop" : "notch-drop", files)) {
      drop.set((s) => ({ ...s, dragging: false }));
      return;
    }
    drop.set({ dragging: false, dropped: files.map(demoPath) });
  });
}
