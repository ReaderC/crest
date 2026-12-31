import { windowShell } from "../../platform/services";

/**
 * The selection shortcut's listener, without the translation behind it: selection.ts
 * (the card's run, the provider code) loads on the first press, not with the notch at
 * startup. This listener stays registered for good and forwards to the loaded module:
 * unregistering it at hand-over would race the platform's asynchronous off(), and a
 * press landing in that gap would be queued into a queue nobody drains. Presses that
 * arrive while the load runs are queued and handed over in order, so the first press
 * answers like any other; a failed load drops the queue and is retried on the next press,
 * so a stale press is not replayed ahead of it.
 */
let started = false;
export function startTranslateSelection() {
  if (started) return;
  started = true;
  const queue: { press: [string, boolean, string?]; at: number }[] = [];
  let windowHidden = false;
  windowShell.onHidden((hidden) => {
    windowHidden = hidden;
  });
  let loading = false;
  let loaded: typeof import("./selection") | null = null;
  windowShell.onTranslateSelection((text, password, error) => {
    if (loaded) return loaded.pressTranslateSelection(text, password, error);
    queue.push({ press: [text, password, error], at: Date.now() });
    if (loading) return;
    loading = true;
    void import("./selection")
      .then((m) => {
        loaded = m;
        m.startTranslateSelection(queue.splice(0), windowHidden);
      })
      .catch(() => {
        loading = false;
        queue.length = 0;
      });
  });
}
