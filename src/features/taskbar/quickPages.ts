// The rules of the quick panel's Wi-Fi and Bluetooth pages: what each page shows and what a click on a row does. Pure, so they
// can be tested without the app around them.

import { sameAnswer } from "./quickMemory.ts";

/** What a network asks to join: nothing, a password typed in the row, or Windows' settings (src-tauri taskbar/wifi.rs `Kind`). */
export type WifiKind = "open" | "personal" | "enterprise";

/** One row of the Wi-Fi page, as Rust sends it: one per name, the network in use first. `bars` is 0 to 4. */
export interface WifiNetwork {
  ssid: string;
  bars: number;
  kind: WifiKind;
  /** Windows has a profile of that name. */
  saved: boolean;
  connected: boolean;
}

/** The Wi-Fi page's read: "ask" until Windows' location consent is given, "denied" when refused, "none" without an adapter. */
export interface WifiList {
  state: "allowed" | "ask" | "denied" | "none";
  networks: WifiNetwork[];
}

/** What the Wi-Fi page shows in place of its rows, or "list" when it lists them. */
export type WifiView = "off" | "loading" | "failed" | "ask" | "denied" | "none" | "settings" | "empty" | "list";

/** The page's view from the radio, the last read (null before the first) and the last read's failure, a fixed word. */
export function wifiView(on: boolean, list: WifiList | null, failed: string | null): WifiView {
  if (!on) return "off";
  if (failed === "settings") return "settings";
  if (list === null) return failed ? "failed" : "loading";
  if (list.state !== "allowed") return list.state;
  return list.networks.length ? "list" : "empty";
}

/**
 * The list on screen with what Windows' own list says by now, as a scan goes on or after a connect: the rows update in place, new ones
 * come after them and none leaves, so nothing moves under the pointer until the scan's own list lands; only the network in use goes
 * first. The same object when nothing changed, null while there is no network to list yet.
 */
export function merged(shown: WifiList | null, read: WifiList): WifiList | null {
  if (read.state !== "allowed") return read;
  const had = shown?.networks ?? [];
  const now = new Map(read.networks.map((n) => [n.ssid, n]));
  const networks = had.map((n) => now.get(n.ssid) ?? { ...n, connected: false });
  networks.push(...read.networks.filter((n) => !had.some((h) => h.ssid === n.ssid)));
  if (!networks.length) return null;
  networks.sort((a, b) => Number(b.connected) - Number(a.connected));
  const next: WifiList = { state: "allowed", networks };
  return sameAnswer(shown, next) ? shown : next;
}

/** What a click on a network's row does: a company network goes to Settings, a new secured one asks its password in the row. */
export function wifiAction(n: WifiNetwork): "disconnect" | "connect" | "password" | "settings" {
  if (n.connected) return "disconnect";
  if (n.kind === "enterprise") return "settings";
  return n.kind === "open" || n.saved ? "connect" : "password";
}

function connectNote(code: string): string {
  switch (code) {
    case "password":
      return "Falsches Passwort";
    case "settings":
      return "In den Windows-Einstellungen ändern";
    case "unavailable":
      return "Netzwerk nicht erreichbar";
    case "timeout":
      return "Zeitüberschreitung";
    case "denied":
      return "Vom System nicht erlaubt";
    // Cancelled from the row (#174).
    case "cancelled":
      return "";
    default:
      return "Das hat nicht geklappt";
  }
}

/** A failed connection's answer (a fixed word from Rust): the footer's note (a t() key), and whether the password row or Settings opens. */
export function afterConnect(code: string): { note: string; password: boolean; settings: boolean } {
  return { note: connectNote(code), password: code === "password", settings: code === "settings" };
}

/** The rows the page asks room for: one per network, two for a line with its button, one for a line. */
/** One paired Bluetooth device, as Rust sends it (src-tauri taskbar/bluetooth.rs `BtRow`): connected ones first, `battery` 0 to 100 or null. */
export interface BtDevice {
  id: string;
  name: string;
  /** Windows' device categories ("Audio.Headphone", "Input.Mouse"), for the icon. */
  categories: string[];
  connected: boolean;
  battery: number | null;
}

/** What the Bluetooth page shows in place of its rows, or "list" when it lists them. */
export type BtView = "off" | "loading" | "failed" | "empty" | "list";

/** The page's view from the radio (null until read: the page opened from the Device batteries widget), the last read (null before the first) and whether the latest read failed. */
export function btView(on: boolean | null, devices: BtDevice[] | null, failed: boolean): BtView {
  if (on === null) return "loading";
  if (!on) return "off";
  if (devices === null) return failed ? "failed" : "loading";
  return devices.length ? "list" : "empty";
}

/** A device's caption as a t() key and its params: connected, with the battery when Windows has it; a paired one has none. */
export function btLine(d: BtDevice): [string, Record<string, number>?] | null {
  if (!d.connected) return null;
  return d.battery === null ? ["Verbunden"] : ["Verbunden · {p} %", { p: d.battery }];
}

/** The rows the page asks room for: one per device, one for a line. */
export function btRows(view: BtView, count: number): number {
  return view === "list" ? count : 1;
}

/** Device batteries: red at this or less. Crest cannot tell a device charging, and earbuds at 20 % last under an hour. */
export const BT_LOW = 20;
/** The rings the `devices` version draws at most. */
export const BT_RINGS = 4;
export const btLow = (percent: number) => percent <= BT_LOW;

/** The devices a Device batteries version draws: connected ones that report a battery; `lowest` the lowest alone, `devices` up to four lowest, by name so two levels crossing never swap rings. */
export function btShown(list: readonly BtDevice[], version: "lowest" | "devices"): BtDevice[] {
  const charged = list.filter((d) => d.connected && d.battery !== null).sort((a, b) => a.battery! - b.battery! || a.name.localeCompare(b.name));
  return version === "lowest" ? charged.slice(0, 1) : charged.slice(0, BT_RINGS).sort((a, b) => a.name.localeCompare(b.name));
}
