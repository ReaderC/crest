import { invoke } from "@tauri-apps/api/core";
import { isNative } from "../../platform/native";

/**
 * The text `claude agents --json` printed (src-tauri/src/agents.rs). Rejects with a code: not-found, too-old, timeout,
 * too-big, busy or failed. In the browser the fake desktop answers (src/dev/agents-sample.ts).
 */
export function fetchAgentsText(): Promise<string> {
  if (isNative) return invoke<string>("agents_list");
  return import("../../dev/agents-sample").then((m) => m.sampleAgentsText());
}

/**
 * The Muse desktop app's status fields as JSON text (src-tauri/src/muse.rs). Rejects with not-found wherever there is
 * no Muse row to show — no app, another system, a file of a shape Crest does not know — which the store takes as
 * silence, not an error.
 */
export function fetchMuseText(): Promise<string> {
  if (isNative) return invoke<string>("muse_status");
  return import("../../dev/agents-sample").then((m) => m.sampleMuseText());
}

/**
 * Brings the Muse desktop app forward, or starts it (src-tauri/src/muse.rs). Rejects with not-found where there is
 * no Muse package to open; the row click takes that as silence. The browser demo has no app to open.
 */
export function openMuseApp(): Promise<void> {
  if (isNative) return invoke<void>("muse_open");
  return Promise.resolve();
}
