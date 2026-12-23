import type { BridgeAction } from "./bridge";

/** Rust's news of the settings window to every window: shown (true) or closed (false) (settings_window.rs). */
export const OPEN_EVENT = "settings-window://open";

/**
 * What the notch does when the settings window closes. A window that Rust keeps hidden for a while cleans up after itself, one
 * destroyed at once does not, so the notch settles what either may have left: the shortcuts a recording paused, the vault its
 * Vault page unlocked, and the translation pairs and plugins it was downloading or installing.
 */
export function settingsClosedActions(): BridgeAction[] {
  return [
    { kind: "pauseHotkeys", on: false },
    { kind: "lockVault" },
    { kind: "refresh", what: "offline" },
    { kind: "refresh", what: "plugins" },
  ];
}
