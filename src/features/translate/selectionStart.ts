import { windowShell } from "../../platform/services";

/**
 * The selection shortcut's listener, without the translation behind it: the engines,
 * the provider code and the tool's logic (selection.ts) load on the first press, not
 * with the notch at startup. Presses that arrive while that load runs are queued and
 * handed over in order, so the first press answers like any other.
 */
let started = false;
export function startTranslateSelection() {
  if (started) return;
  started = true;
  const queue: [string, boolean, string?][] = [];
  let loading = false;
  const off = windowShell.onTranslateSelection((text, password, error) => {
    queue.push([text, password, error]);
    if (loading) return;
    loading = true;
    void import("./selection").then((m) => {
      off();
      m.startTranslateSelection(queue);
    });
  });
}
