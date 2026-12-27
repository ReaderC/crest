import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MotionConfig } from "motion/react";
import "../../../styles/global.css";
import { settings } from "../../../settings/store";
import { language, startLanguage } from "../../../i18n";
import { startThemes } from "../../themes/store";
import { startCrashLog } from "../../window/store";
import { nav, settingsQuery } from "../../../notch/nav";
import { settingsWindow } from "../../../platform/native";
import { windowShell } from "../../../platform/services";
import { tauriTransport } from "../../../lib/tauriTransport";
import { followNotch } from "./reopen";
import { SettingsWindow } from "./SettingsWindow";

/*
 * Entry of the settings window (settings.html). Loads the settings and what they show, nothing the notch runs: the
 * settings and the other saved stores follow the notch window through localStorage (src/lib/storeCore.ts), and only the
 * notch applies them (src/lib/windowKind.ts).
 */

// The colours and the font come from the theme variables.
startThemes();
startCrashLog();
// Under the page, the theme's background: a window shown again draws it until React has (a new one has Rust's copy of it).
document.documentElement.style.background = "var(--color-notch)";

// A window, not a web page: no browser menu, except in text fields (to paste a key), and no reload or print.
window.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault();
});
// WebView2 would open a dropped file or link in this window; nothing can be dropped here.
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
});
window.addEventListener("drop", (e) => e.preventDefault());
window.addEventListener("keydown", (e) => {
  if (e.key === "F5" || e.key === "F7" || e.key === "F12" || (e.ctrlKey && ["r", "p", "f", "j", "u", "s"].includes(e.key.toLowerCase()))) e.preventDefault();
});

// The sections asked for while the window stays open (the one it opened on comes below); text from the bar's search opens the
// window's own search on it.
// "setup" is the first-run setup (src/features/setup), shown in place of the settings.
const open = (section: string) => nav.set(section === "setup" ? { tabId: "setup", section: null } : { tabId: "settings", section });
settingsWindow.onSection(open);
const search = (query: string) => {
  settingsQuery.set(query);
  nav.set({ tabId: "settings", section: null });
};
settingsWindow.onQuery(search);

/** Re-renders on a language change, as the notch's root does. */
function App() {
  language.use();
  return (
    <MotionConfig reducedMotion="user">
      <SettingsWindow />
    </MotionConfig>
  );
}

let root: Root | null = null;
let ready = false;
let shown = true;

// Temporary diagnostics for the blank settings window (#284), to crash.log via Rust.
const diag = (text: string) => windowShell.crashLog(`[white-window] page: ${text}`);

function mount() {
  diag(`mount called ready=${ready} shown=${shown} hasRoot=${root !== null}`);
  if (!ready || !shown || root) return;
  root = createRoot(document.getElementById("root")!);
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// What only the notch knows (update, shortcuts, readings), over the bridge, and the closes and reopens of this window.
followNotch(tauriTransport, {
  close() {
    diag("close event: unmounting");
    shown = false;
    // Every effect's cleanup runs: the shortcuts a recording paused come back, the vault locks, a theme preview ends.
    root?.unmount();
    root = null;
  },
  reopen() {
    diag("reopen event: mounting again");
    shown = true;
    mount();
  },
});

// The section or search the window opened on is in before the first frame, so it does not draw General first; at most 100 ms.
// Closed before the answer, the window opens again as a new one, not on it.
const asked = Promise.all([
  settingsWindow.takeSection().then((section) => section && shown && open(section)),
  settingsWindow.takeQuery().then((query) => query && shown && search(query)),
]).catch(() => {});
void Promise.all([startLanguage(settings), Promise.race([asked, new Promise((r) => setTimeout(r, 100))])]).then(() => {
  ready = true;
  diag("page ready");
  mount();
});
