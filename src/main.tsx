import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import "./styles/global.css";
import { Notch } from "./notch/Notch";
import { DesktopMock } from "./dev/DesktopMock";
import { noWinApis, isNative } from "./platform/native";
import { startDropListener } from "./platform/drop";
import { clipboard } from "./platform/clipboard";
import { settings } from "./settings/store";
import { applyDisplay, placementKey, roomStrips } from "./notch/drag";
import { closedLive } from "./notch/ClosedResize";
import { focusMode, startFocusMode } from "./notch/focus";
import { monitor, monitors, reloadMonitor, startMonitorWatch } from "./notch/monitor";
import { startSystemPolling } from "./features/system/store";
import { startUsagePolling } from "./features/usage/store";
import { startGamingWatch } from "./features/system/gaming";
import { startStatusWatch } from "./features/status/store";
import { startDiscord } from "./features/discord/store";
import { startNotices } from "./features/notices/store";
import { startUpdateWatch } from "./lib/update";
import { startTodoReminders } from "./features/todos/store";
import { startWaterReminders } from "./features/water/store";
import { startBreaks } from "./features/breaks/store";
import { startMusic } from "./features/now-playing/music";
import { startThemes } from "./features/themes/store";
import { startGlassLive } from "./notch/glass/live";
import { startSnapshots } from "./notch/glass/snapshot";
import { startLauncher } from "./features/launcher/store";
import { startGithub } from "./features/github/store";
import { startLeetcode } from "./features/leetcode/store";
import { startCalendar } from "./features/calendar/store";
import { startScreenTime } from "./features/screentime/store";
import { screen, startWindowBehavior } from "./features/window/store";
import { startTranslateSelection } from "./features/translate/selection";
import { startOcr } from "./features/ocr/store";
import { startCapture } from "./features/capture/store";
import { startDownloads } from "./features/downloads/store";
import { startPlugins } from "./features/plugins/store";
import { startMeeting } from "./features/meeting/store";
import { startTaskbar } from "./features/taskbar/store";
import { startBarPanels } from "./features/taskbar/barPanels";
import { WidgetSources, startBarShare } from "./features/taskbar/feed";
import { startWallpaperShow } from "./features/wallpapers/store";
import { startSettingsBridge } from "./features/settings/window/shared";
import { startSettingsNews } from "./features/settings/newsStore";
import { startPomeloWheel } from "./features/pomelo/store";
import { demo, showcase } from "./dev/showcase-data";
import { startShowcase } from "./dev/showcase";
import { startDemo } from "./dev/demo";
import { language, startLanguage, t } from "./i18n";
import { setTrayTexts } from "./platform/native";
import { findOnScreenTab, preloadViews, whatsNewTab } from "./notch/tabs";
import { nav } from "./notch/nav";

if (showcase) startShowcase();
if (demo) startDemo();

startDropListener();
startFocusMode();
startMonitorWatch();
startSystemPolling();
startUsagePolling();
startGamingWatch();
startStatusWatch();
startDiscord();
startNotices();
startUpdateWatch();
startTodoReminders();
startWaterReminders();
startBreaks();
startMusic();
startThemes();
startSnapshots();
startGlassLive();
startLauncher();
startGithub();
startLeetcode();
startCalendar();
startScreenTime();
startWindowBehavior();
startTranslateSelection();
startOcr();
startCapture();
startDownloads();
startPlugins();
startMeeting();
startTaskbar();
startBarPanels();
startBarShare();
startSettingsBridge();
startSettingsNews();
startWallpaperShow();

// Send display settings (monitor, fullscreen, offset, window top, gaming) to Rust on start and on every change.
// The window top follows the style, the capsule's y, focus mode and the monitor once it has loaded.
let lastDisplay = "";
let lastScale = 100;
const syncDisplay = () => {
  const { display, gaming, behavior } = settings.get();
  const rules = JSON.stringify([behavior.rules, behavior.apps, behavior.scale, behavior.behind, behavior.edgePadding]);
  const key = `${rules}|${display.monitor}|${display.monitorMode}|${display.monitorBehavior}|${display.offset}|${placementKey()}|${gaming.mode}|${gaming.monitor}|${JSON.stringify(roomStrips())}`;
  if (key === lastDisplay) return;
  lastDisplay = key;
  // The monitor's size in CSS px changes with the panel scale: until it is read again (once Rust has the new one, same command queue)
  // the line and the window top are converted from the old scale's metrics.
  if (behavior.scale !== lastScale) {
    applyDisplay(undefined, undefined, undefined, behavior.scale / lastScale);
    lastScale = behavior.scale;
    reloadMonitor();
  } else applyDisplay();
};
syncDisplay();
settings.subscribe(syncDisplay);
monitor.subscribe(syncDisplay);
monitors.subscribe(syncDisplay);
focusMode.subscribe(syncDisplay);
closedLive.subscribe(syncDisplay);
screen.subscribe(syncDisplay);

// Clipboard history only records what an enabled tool uses (Ask: the latest text).
let lastClipMode = "";
const syncClipboardMode = () => {
  const on = (id: string) => settings.get().tools.some((t) => t.id === id && t.enabled);
  const mode = on("clipboard") ? "all" : on("ask") ? "text" : "off";
  if (mode === lastClipMode) return;
  lastClipMode = mode;
  clipboard.mode(mode);
};
syncClipboardMode();
settings.subscribe(syncClipboardMode);

// The tray menu is Rust's; its texts follow the language from here.
language.subscribe(() =>
  setTrayTexts({ open: t("Crest öffnen"), settings: t("Einstellungen …"), autostart: noWinApis ? t("Bei der Anmeldung öffnen") : t("Mit Windows starten"), quit: t("Crest beenden") }),
);
const languageReady = startLanguage(settings);
// The Pomelo wheel, only once its switch is on; it starts in the interface language.
void languageReady.then(startPomeloWheel);

// The notch isn't a web page: no browser context menu (except in text fields for
// cut/paste) and in the app no browser shortcuts like reload or print.
window.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLElement && e.target.isContentEditable))) e.preventDefault();
});
if (isNative) {
  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (e.key === "F5" || e.key === "F7" || e.key === "F12" || (e.ctrlKey && ["r", "p", "f", "g", "j", "u", "s"].includes(k))) e.preventDefault();
  });
}

/** Re-renders everything when the language changes, so every t() runs again (no remount: open tools keep their state). */
function App() {
  language.use();
  return (
    // reducedMotion="user": Motion respects the Windows "Animation effects" setting.
    <MotionConfig reducedMotion="user">
      {!isNative && <DesktopMock />}
      <Notch />
      {isNative && !noWinApis && <WidgetSources />}
    </MotionConfig>
  );
}

// The tools' views load apart (tabs.ts): after the first frame, the one the notch opens on first, then every enabled one, and a tool
// as soon as it is switched on, so no open waits for its code; What's new and Find on screen, which have no switch, last. The tools
// switched off and the settings never load here natively.
let lastPreload = "";
const preloadTools = () => {
  const { tools, behavior } = settings.get();
  const ids = [behavior.openOn, nav.get().tabId, ...tools.filter((x) => x.enabled).map((x) => x.id), whatsNewTab.id, ...(noWinApis ? [] : [findOnScreenTab.id])];
  if (ids.join() === lastPreload) return;
  lastPreload = ids.join();
  preloadViews(ids);
};

// The first frame waits for the dictionary, so it is never English for a moment.
void languageReady.then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  preloadTools();
  settings.subscribe(preloadTools);
});
