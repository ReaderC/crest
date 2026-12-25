import type { ComponentType } from "react";
import {
  ArrowsLeftRight,
  BellSimple,
  Calculator,
  CalendarBlank,
  CheckCircle,
  ClipboardText,
  CloudSun,
  Code,
  Cpu,
  Drop,
  Gauge,
  GearSix,
  Gift,
  HandWaving,
  Hourglass,
  ImageSquare,
  MagnifyingGlass,
  GithubLogo,
  RocketLaunch,
  SquaresFour,
  MusicNotesSimple,
  NotePencil,
  Sparkle,
  Timer,
  Tray,
  Vault,
  TerminalWindow,
  type Icon,
} from "../ui/iconset";
import { DepotIcon } from "../ui/icons";
import type { Hue } from "../features/themes/hues";
import { DiscordLogo, LeetcodeLogo } from "../ui/brands";
import { MIN_HEIGHT as MUSIC_MIN_H } from "../features/now-playing/coverSize";
import type { ToolSize } from "../features/window/panelSize";
import { QUOTE_LINE_H } from "../features/quotes/QuoteLine";
import { SEARCH_LINE_H } from "../features/overview/SearchLine";
import { overviewHeight } from "../features/overview/parts";
import { settings } from "../settings/store";
import { Camera, VideoCamera, Waveform } from "../ui/iconset";
import { CalendarCheck } from "../ui/iconset";
import { Eyedropper } from "../ui/iconset";
import { GlobeHemisphereWest } from "../ui/iconset";
import { Scroll } from "../ui/iconset";
import { Robot } from "../ui/iconset";
import { Translate } from "../ui/iconset";
import { Files } from "../ui/iconset";
import { pluginTab } from "../features/plugins/tabs";
import { isMac, isLinux, noWinApis } from "../platform/native";
import { lazyView } from "../lib/lazyView";

/** Tools built on Windows APIs with no Mac version yet (src-tauri/src/macos/); a Mac doesn't list them. */
/** Tools whose backend has no Linux version yet (wallpapers and screen time answer "unsupported" there). */
const NOT_ON_LINUX = new Set(["wallpapers", "screentime"]);
const WINDOWS_ONLY = new Set(["shelf", "system", "discord", "vault", "terminal", "launcher", "notices", "capture", "recorder", "camera", "files"]);

/** Of those, the ones that have a Linux version (src-tauri/src/linux/): Linux lists them. */
const LINUX_TOOLS = new Set(["system", "notices", "capture", "camera"]);

/**
 * Registry of all tools in the open notch. New tool = new entry here
 * + ID in `TOOL_IDS` (src/settings/tools.ts). Visibility and order
 * are up to the user in the settings.
 *
 * `size` is the open notch size for this tool (incl. header and dock);
 * the shape morphs there on tab switch. Max. 740 × 540 (window size).
 * Tools can grow it at runtime: `requestSize` (src/notch/size.ts).
 *
 * Each view is a chunk of its own (lazyView), so a window that lists the tools, as the settings or the bar, does not load every
 * tool's code; the notch preloads the ones it may open (preloadViews).
 */
export interface NotchTab {
  id: string;
  label: string;
  icon: Icon;
  /** Its colour in the tool bar while coloured icons are on (Settings, Themes); plugins have none. */
  hue?: Hue;
  size: ToolSize;
  /** A built-in one loads on demand and has `preload`; a plugin's has none. */
  View: ComponentType & { preload?: () => Promise<void> };
}

export const tabs: NotchTab[] = ([
  {
    id: "overview",
    hue: "blue",
    label: "Übersicht",
    icon: SquaresFour,
    // Taller while the quote line or the search line is on, shorter for each part switched off; read on every render, so the shape
    // follows the settings.
    get size() {
      const { quotes, search, overview } = settings.get().productivity;
      return { w: 520, h: overviewHeight(overview, isMac, !noWinApis) + (quotes ? QUOTE_LINE_H : 0) + (search !== "off" ? SEARCH_LINE_H : 0) };
    },
    View: lazyView(() => import("../features/overview/OverviewView").then((m) => m.OverviewView)),
  },
  { id: "media", hue: "pink", label: "Wiedergabe", icon: MusicNotesSimple, size: { w: 520, h: 232, minH: MUSIC_MIN_H }, View: lazyView(() => import("../features/now-playing/NowPlayingView").then((m) => m.NowPlayingView)) },
  { id: "timer", hue: "orange", label: "Timer", icon: Timer, size: { w: 520, h: 192 }, View: lazyView(() => import("../features/timer/TimerView").then((m) => m.TimerView)) },
  { id: "todos", hue: "green", label: "To-Dos", icon: CheckCircle, size: { w: 600, h: 276 }, View: lazyView(() => import("../features/todos/TodosView").then((m) => m.TodosView)) },
  { id: "notes", hue: "yellow", label: "Notiz", icon: NotePencil, size: { w: 520, h: 260 }, View: lazyView(() => import("../features/notes/NotesView").then((m) => m.NotesView)) },
  { id: "clipboard", hue: "teal", label: "Zwischenablage", icon: ClipboardText, size: { w: 600, h: 236 }, View: lazyView(() => import("../features/clipboard/ClipboardView").then((m) => m.ClipboardView)) },
  { id: "shelf", hue: "amber", label: "Ablage", icon: Tray, size: { w: 560, h: 236 }, View: lazyView(() => import("../features/shelf/ShelfView").then((m) => m.ShelfView)) },
  { id: "ask", hue: "violet", label: "Ask", icon: Sparkle, size: { w: 560, h: 440 }, View: lazyView(() => import("../features/ask/AskView").then((m) => m.AskView)) },
  { id: "convert", hue: "rose", label: "Converter", icon: ArrowsLeftRight, size: { w: 520, h: 210 }, View: lazyView(() => import("../features/convert/ConvertView").then((m) => m.ConvertView)) },
  { id: "trading", hue: "emerald", label: "Depot", icon: DepotIcon, size: { w: 560, h: 380 }, View: lazyView(() => import("../features/trading/TradingView").then((m) => m.TradingView)) },
  { id: "usage", hue: "purple", label: "AI-Nutzung", icon: Gauge, size: { w: 600, h: 320 }, View: lazyView(() => import("../features/usage/UsageView").then((m) => m.UsageView)) },
  { id: "weather", hue: "sky", label: "Wetter", icon: CloudSun, size: { w: 640, h: 330 }, View: lazyView(() => import("../features/weather/WeatherView").then((m) => m.WeatherView)) },
  {
    id: "tides",
    hue: "blue",
    label: "Gezeiten",
    icon: Drop,
    // Both designs stack stat cards, curve and turn cards (the Stitch sketches). The view measures its stack and
    // asks for exactly that height at runtime (requestSize, TidesView), so this is only the opening size.
    size: { w: 740, h: 470, minH: 440 },
    View: lazyView(() => import("../features/tides/TidesView").then((m) => m.TidesView)),
  },
  { id: "system", hue: "red", label: "Hardware", icon: Cpu, size: { w: 720, h: 380 }, View: lazyView(() => import("../features/system/SystemView").then((m) => m.SystemView)) },
  { id: "discord", hue: "indigo", label: "Discord", icon: DiscordLogo, size: { w: 520, h: 210 }, View: lazyView(() => import("../features/discord/DiscordView").then((m) => m.DiscordView)) },
  { id: "vault", hue: "slate", label: "Tresor", icon: Vault, size: { w: 560, h: 324 }, View: lazyView(() => import("../features/vault/VaultView").then((m) => m.VaultView)) },
  { id: "water", hue: "cyan", label: "Wasser", icon: Drop, size: { w: 520, h: 236 }, View: lazyView(() => import("../features/water/WaterView").then((m) => m.WaterView)) },
  { id: "scratchpad", hue: "lime", label: "Code-Notizblock", icon: Code, size: { w: 600, h: 320 }, View: lazyView(() => import("../features/scratchpad/ScratchpadView").then((m) => m.ScratchpadView)) },
  { id: "terminal", hue: "slate", label: "Terminal", icon: TerminalWindow, size: { w: 720, h: 460 }, View: lazyView(() => import("../features/terminal/TerminalView").then((m) => m.TerminalView)) },
  { id: "launcher", hue: "orange", label: "Launcher", icon: RocketLaunch, size: { w: 520, h: 210 }, View: lazyView(() => import("../features/launcher/LauncherView").then((m) => m.LauncherView)) },
  { id: "github", hue: "violet", label: "GitHub", icon: GithubLogo, size: { w: 520, h: 236 }, View: lazyView(() => import("../features/github/GithubView").then((m) => m.GithubView)) },
  { id: "leetcode", hue: "amber", label: "LeetCode", icon: LeetcodeLogo, size: { w: 520, h: 248 }, View: lazyView(() => import("../features/leetcode/LeetcodeView").then((m) => m.LeetcodeView)) },
  // Its size is the bar clock's Calendar half too (CLOCK_CALENDAR, taskbar/panelModel.ts): change both.
  { id: "calendar", hue: "red", label: "Kalender", icon: CalendarBlank, size: { w: 560, h: 340 }, View: lazyView(() => import("../features/calendar/CalendarView").then((m) => m.CalendarView)) },
  { id: "notices", hue: "amber", label: "Mitteilungen", icon: BellSimple, size: { w: 560, h: 320 }, View: lazyView(() => import("../features/notices/NoticesView").then((m) => m.NoticesView)) },
  { id: "capture", hue: "cyan", label: "Erfassen", icon: Camera, size: { w: 620, h: 336 }, View: lazyView(() => import("../features/capture/CaptureView").then((m) => m.CaptureView)) },
  { id: "recorder", hue: "rose", label: "Rekorder", icon: Waveform, size: { w: 520, h: 280 }, View: lazyView(() => import("../features/recorder/RecorderView").then((m) => m.RecorderView)) },
  { id: "camera", hue: "pink", label: "Kamera", icon: VideoCamera, size: { w: 520, h: 330 }, View: lazyView(() => import("../features/camera/CameraView").then((m) => m.CameraView)) },
  { id: "habits", hue: "teal", label: "Gewohnheiten", icon: CalendarCheck, size: { w: 520, h: 260 }, View: lazyView(() => import("../features/habits/HabitsView").then((m) => m.HabitsView)) },
  { id: "colour", hue: "purple", label: "Farbe", icon: Eyedropper, size: { w: 620, h: 420 }, View: lazyView(() => import("../features/colour/ColourView").then((m) => m.ColourView)) },
  { id: "clocks", hue: "indigo", label: "Uhren", icon: GlobeHemisphereWest, size: { w: 620, h: 372 }, View: lazyView(() => import("../features/clocks/ClocksView").then((m) => m.ClocksView)) },
  { id: "teleprompter", hue: "amber", label: "Prompter", icon: Scroll, size: { w: 560, h: 340 }, View: lazyView(() => import("../features/teleprompter/TeleprompterView").then((m) => m.TeleprompterView)) },
  { id: "agents", hue: "indigo", label: "Agents", icon: Robot, size: { w: 560, h: 320 }, View: lazyView(() => import("../features/agents/AgentsView").then((m) => m.AgentsView)) },
  { id: "calc", hue: "indigo", label: "Rechner", icon: Calculator, size: { w: 600, h: 320 }, View: lazyView(() => import("../features/calc/CalcView").then((m) => m.CalcView)) },
  { id: "screentime", hue: "purple", label: "Bildschirmzeit", icon: Hourglass, size: { w: 600, h: 340 }, View: lazyView(() => import("../features/screentime/ScreenTimeView").then((m) => m.ScreenTimeView)) },
  { id: "wallpapers", hue: "sky", label: "Hintergründe", icon: ImageSquare, size: { w: 620, h: 440 }, View: lazyView(() => import("../features/wallpapers/WallpapersView").then((m) => m.WallpapersView)) },
  { id: "translate", hue: "cyan", label: "Übersetzen", icon: Translate, size: { w: 640, h: 340 }, View: lazyView(() => import("../features/translate/TranslateView").then((m) => m.TranslateView)) },
  { id: "files", hue: "lime", label: "Dateien", icon: Files, size: { w: 580, h: 340 }, View: lazyView(() => import("../features/files/FilesView").then((m) => m.FilesView)) },
] satisfies NotchTab[]).filter((t) => (!noWinApis || !WINDOWS_ONLY.has(t.id) || (isLinux && LINUX_TOOLS.has(t.id))) && !(isLinux && NOT_ON_LINUX.has(t.id)));

/** Settings: reached via the gear, not in the tool bar. */
export const settingsTab: NotchTab = { id: "settings", label: "Einstellungen", icon: GearSix, size: { w: 660, h: 460 }, View: lazyView(() => import("../features/settings/SettingsView").then((m) => m.SettingsView)) };

/** First-run setup: opens by itself until finished or skipped, and again from Settings, General. Not in the tool bar either. */
export const setupTab: NotchTab = { id: "setup", label: "Einrichtung", icon: HandWaving, size: { w: 600, h: 400 }, View: lazyView(() => import("../features/setup/SetupView").then((m) => m.SetupView)) };

/** Pages reached outside the tool bar; they show whether or not a tool is enabled. */
/** What's new: opened from its notice in the closed notch (src/features/whatsnew/). Not in the tool bar. */
export const whatsNewTab: NotchTab = { id: "whatsnew", label: "Neuerungen", icon: Gift, size: { w: 560, h: 360 }, View: lazyView(() => import("../features/whatsnew/WhatsNewView").then((m) => m.WhatsNewView)) };

/** Find on screen: opened by its shortcut (Settings, Window), reads the screens with OCR (src/features/find/). */
export const findOnScreenTab: NotchTab = { id: "find", label: "Auf dem Bildschirm suchen", icon: MagnifyingGlass, size: { w: 600, h: 320 }, View: lazyView(() => import("../features/find/FindView").then((m) => m.FindView)) };

export const pageTabs = [settingsTab, setupTab, whatsNewTab, findOnScreenTab];

/** A built-in tool, a page, or an installed plugin (`plugin:<id>`). */
export function findTab(id: string): NotchTab | undefined {
  return pageTabs.find((t) => t.id === id) ?? tabs.find((t) => t.id === id) ?? pluginTab(id);
}

/** The ids preloadViews has yet to load, in order; the first one is loading. */
const queued: string[] = [];

/**
 * Loads the views of `ids` ahead of their first open, one per idle moment, so a tool's code is not evaluated in a busy frame. WebKit
 * (macOS, Linux) has no requestIdleCallback and waits a beat instead. An id with nothing to load (a plugin, a tool not on this
 * platform) is skipped.
 */
export function preloadViews(ids: readonly string[]): void {
  const idle = queued.length === 0;
  for (const id of ids) if (!queued.includes(id)) queued.push(id);
  if (idle) preloadNext();
}

function preloadNext() {
  if (!queued.length) return;
  const run = () =>
    void (findTab(queued[0])?.View.preload?.() ?? Promise.resolve()).finally(() => {
      queued.shift();
      preloadNext();
    });
  if (typeof requestIdleCallback === "function") requestIdleCallback(run);
  else setTimeout(run, 50);
}
