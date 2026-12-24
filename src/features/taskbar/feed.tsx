import { useEffect, useState, type ReactNode } from "react";
import { useReducedMotion } from "motion/react";
import { language } from "../../i18n";
import { shareStores, shareToEach } from "../../lib/bridge";
import { createStore } from "../../lib/store";
import { tauriTransport } from "../../lib/tauriTransport";
import { useHeld } from "../../notch/row/CompactRow";
import { trackCaption, type PartId } from "../../notch/row/parts";
import { useGithubToday } from "../../notch/row/parts/GithubPart";
import { useLeetcodeToday } from "../../notch/row/parts/LeetcodePart";
import { useNextEvent } from "../../notch/row/parts/NextEventPart";
import { useReadings } from "../../notch/row/parts/Readings";
import { ringProps, ringProviders } from "../../notch/row/parts/Rings";
import { barParts } from "../../notch/row/visibility";
import { holdLevels } from "../../platform/audio";
import { useNowPlaying } from "../../platform/media";
import { isNative, noWinApis } from "../../platform/native";
import { taskbar } from "../../platform/services";
import { settings } from "../../settings/store";
import { useDiscordCall } from "../discord/store";
import { downloads } from "../downloads/store";
import { useGithubOverview, useGithubViewer } from "../github/store";
import { useLeetcodeViewer } from "../leetcode/store";
import { history, scriptParts } from "../notices/store";
import { agents } from "../agents/store";
import { agentsPartState } from "../../notch/row/parts/agents-part-state";
import { useTideNow } from "../../notch/row/parts/TidesPart";
import { RELEASE_CAPTURE_MS } from "../now-playing/Equalizer";
import { useLyricLine } from "../now-playing/lyrics";
import { powerState } from "../status/store";
import { system } from "../system/store";
import { usage, useUsageViewer } from "../usage/store";
import { nextHours } from "../weather/hours";
import { isStale } from "../weather/stale";
import { useForecast } from "../weather/store";
import { ScreenTimeSource, TimelineSource } from "../screentime/sources";
import { anyBarTool, barPanels, onBarShows } from "./barPanels";
import { EMPTY_FEED, barFeed, feedStores, noticeCount, panelOpen, panelStores } from "./barStores";
import { BluetoothSource, TempsSource } from "./deviceSources";
import { CryptoSource, CurrencySource } from "./marketSources";
import { CloudflareSource, RevenueSource } from "./serviceSources";
import { variantOf } from "./model";
import { BAR_TOOLS } from "./panelModel";
import { useSlice } from "./slice";
import { topApp, type TopApp } from "./systemWidgets";
import { UnreadSource } from "./unreadSource";
import { SLIDE_KEEP_MS, barPartsFor, barSources, barWidgets, sourcesAfter, weatherWanted, type BarSeen } from "./widgets";

/*
 * The notch's end of the bar's widgets: it runs the closed row's hooks for each widget on the bar and sends the result to the
 * bar's window, which only draws (barStores.ts lists what goes over).
 */

/**
 * In the notch: whether the bar's widget sources run: while the primary bar shows, and for SLIDE_KEEP_MS after it starts sliding away
 * (widgets.ts sourcesAfter). Starts on, so a notch that reloads does not leave the widgets without data.
 */
export const sourcesOn = createStore(true);
/** In the notch: a bar's panel shows Now Playing (barPanels.ts), whose equalizer only listens to the levels the notch captures. */
const barMedia = createStore(false);

/** The Windows app only: shares the widgets' data with the bar from its hello on, the panel's stores while the panel shows a tool, and follows whether the bar shows. */
export function startBarShare() {
  if (!isNative || noWinApis) return;
  // The panel's raw stores go to the bar only while a tool shows there.
  barPanels.subscribe(() => panelOpen.set(anyBarTool()));
  onBarShows("media", (on) => barMedia.set(on));
  // The clock's count is the list its panel opens on, Crest's notices, and nothing while Live notices is off. Written only on a change:
  // each write goes to the bar, and the settings change for much else.
  const count = () => {
    const n = settings.get().notices.enabled ? history.get().length : null;
    if (n !== noticeCount.get()) noticeCount.set(n);
  };
  count();
  history.subscribe(count);
  settings.subscribe(count);
  shareStores(tauriTransport, feedStores, { to: "taskbar", hello: "bar://hello" });
  shareStores(tauriTransport, panelStores, { to: "taskbar", hello: "bar://hello", when: panelOpen });
  // The other monitors' bars get the panel's stores too, each only while its own panel shows a tool: their clock opens Crest's Notices
  // over its Calendar there (#113). Nothing else of the notch's reaches them.
  const otherBars = {
    get: () => Object.entries(barPanels.get()).filter(([label, open]) => label !== "taskbar" && BAR_TOOLS.includes(open)).map(([label]) => label),
    subscribe: (listener: () => void) => barPanels.subscribe(listener),
  };
  shareToEach(tauriTransport, panelStores, otherBars);
  // Rust tells the primary bar's window and its slide apart (bar.rs `tell_notch`): a slide keeps the sources SLIDE_KEEP_MS, a hide stops
  // them at once. One wait at a time, cleared by the next change.
  let seen: BarSeen = { shown: true, slid: false };
  let wait = 0;
  taskbar.onBarSeen((now) => {
    const next = sourcesAfter(seen, now);
    seen = now;
    if (next === null) return;
    window.clearTimeout(wait);
    if (next === "keep") wait = window.setTimeout(() => sourcesOn.set(false), SLIDE_KEEP_MS);
    sourcesOn.set(next !== "rest");
  });
}

function WeatherSource() {
  const f = useForecast(15 * 60_000, true);
  const v = variantOf(settings.use().taskbar.variants, "weather");
  const ok = f && f !== "error" && !isStale(f.savedAt, Date.now()) ? f : null;
  // As useWeatherNow: none from a saved forecast hours old.
  useSlice("weather", ok ? ok.current : null);
  // Read again with each forecast refresh, 15 min at most, so just after the hour the face may still show the hour that has begun: accepted.
  useSlice("weatherHours", ok && v === "hours" ? nextHours(ok.hourly, ok.offset, Date.now()).map(({ time, temp, code, day }) => ({ time, temp, code, day })) : []);
  // As the hours: up to 15 min after midnight the first day may still be yesterday's, until the next read.
  useSlice("weatherDays", ok && (v === "details" || v === "forecast" || v === "sun") ? { daily: ok.daily.slice(0, 4), offset: ok.offset } : null);
  return null;
}

function TitleSource() {
  const s = settings.use(), music = s.music;
  // Only the title line draws this slice: the other versions read the song in the bar's own window and fetch no lyrics.
  const line = variantOf(s.taskbar.variants, "title") === "text";
  const np = useNowPlaying();
  const sung = useLyricLine(np, line && music.titleLyrics, { roman: music.closedRoman === true, translation: music.closedTranslation === true });
  // As in the closed row: the sung line while the song plays, else title and artist.
  const lyric = !!(line && music.titleLyrics && np?.isPlaying && sung);
  const text = !line ? "" : lyric ? sung : np ? trackCaption(np.title ?? "", np.artist ?? "") : "";
  useSlice("title", text ? { text, lyric } : null);
  useSlice("playing", !!np?.isPlaying);
  return null;
}

/** Keeps the capture on for the bar's equalizers (the widget's, Now Playing's in a panel), which only listen: while playing and a moment after, never with reduced motion. The notch does not listen for them. */
function EqualizerSource() {
  const np = useNowPlaying();
  const still = useReducedMotion();
  const capture = useHeld(!!np?.isPlaying, RELEASE_CAPTURE_MS) && !still;
  useEffect(() => (capture ? holdLevels() : undefined), [capture]);
  useSlice("playing", !!np?.isPlaying);
  return null;
}

function RingsSource() {
  useUsageViewer();
  useSlice("rings", ringProviders(usage.use().providers).map((p) => ({ id: p.id, ...ringProps(p) })));
  return null;
}

function ReadingsSource() {
  const s = settings.use(), closed = s.closed;
  const v = variantOf(s.taskbar.variants, "readings");
  // The part forced on: the bar shows readings with the notch's part off; the network's line reads the network with NET off too.
  // The battery goes while the bar shows it in the Battery widget or Stato (useReadings). No gaming: the bar hides over full-screen apps.
  const readings = { ...closed.readings, net: closed.readings.net || v === "net" };
  useSlice("readings", useReadings({ ...closed, parts: { ...closed.parts, readings: true }, readings }, false, true));
  const { cpu, down, up } = system.use().history;
  // The history is filled linearly once a second when only the bar asks, every 2 to 3 s (design 2D); gaps go as null, since NaN crosses the bridge as JSON null.
  const last30 = (h: number[]) => h.slice(-30).map((x) => (Number.isNaN(x) ? null : Math.round(x)));
  useSlice("spark", v === "line" ? last30(cpu) : []);
  useSlice("netSpark", v === "net" ? { down: last30(down), up: last30(up) } : EMPTY_FEED.netSpark);
  return null;
}

/** The three apps using the most CPU, or memory in its other version, in the Hardware tool's steady order. */
function ProcessesSource() {
  const ram = variantOf(settings.use().taskbar.variants, "processes") === "ram";
  const { processes, stats } = system.use();
  const list = processes ? (ram ? processes.mem : processes.cpu) : [];
  const apps = list.slice(0, 3).map((p) => topApp(p, ram, stats?.memTotal ?? 0, navigator.hardwareConcurrency)).filter((a): a is TopApp => a !== null);
  // No list yet, or sysinfo's first one after each rest at 0 % for all: the bar keeps the apps it shows rather than its icon.
  useSlice("topApps", apps.length ? apps : barFeed.get().topApps);
  return null;
}

function BatterySource() {
  useSlice("power", powerState.use());
  return null;
}

function CalendarSource() {
  const next = useNextEvent();
  useSlice("next", next && { text: next.text, color: next.color });
  return null;
}

function DownloadsSource() {
  useSlice("downloads", downloads.use());
  return null;
}

function DiscordSource() {
  useSlice("call", useDiscordCall());
  return null;
}

/** Today's contributions, or with the Overview version the stars, PRs and issues: each source runs only for the version shown. */
function GithubSource() {
  return variantOf(settings.use().taskbar.variants, "github") === "overview" ? <GithubOverviewSource /> : <GithubTodaySource />;
}

function GithubTodaySource() {
  useGithubViewer();
  useSlice("github", useGithubToday());
  return null;
}

function GithubOverviewSource() {
  useSlice("githubOverview", useGithubOverview());
  return null;
}

function LeetcodeSource() {
  useLeetcodeViewer();
  useSlice("leetcode", useLeetcodeToday());
  return null;
}

function ScriptSource() {
  useSlice("script", scriptParts.use());
  return null;
}

function AgentsSource() {
  const state = agents.use();
  useSlice("agents", agentsPartState(state.sessions, state.waits, state.updatedAt ?? Date.now()));
  return null;
}

function TidesSource() {
  useSlice("tides", useTideNow(true));
  return null;
}

/** How often the disk widget's drives are read: never a tight poll, so an idle disk is not kept awake. */
const DISKS_EVERY = 5 * 60_000;

/**
 * The drives now, every DISKS_EVERY and when a bar ejected one (`bar://disks`); Crest hears no device change, so a drive plugged in shows
 * on the next read (or in the panel, which reads as it opens).
 */
function DiskSource() {
  const [list, setList] = useState(() => barFeed.get().disks);
  useEffect(() => {
    let on = true;
    const read = () => void taskbar.disks().then((d) => on && d && setList(d));
    read();
    const id = window.setInterval(read, DISKS_EVERY);
    const off = taskbar.onDisks(read);
    return () => {
      on = false;
      window.clearInterval(id);
      off();
    };
  }, []);
  useSlice("disks", list);
  return null;
}

/**
 * The clock, the date, the world time, the time progress and the timer have none, nor do the microphone, the stopwatch, the next
 * to-do, the note, Keep awake and the wallpaper: the bar counts the time itself, Rust tells the bar about the microphone and the
 * wallpaper, Keep awake comes with the feed's stores, and the others are saved stores.
 */
// A source may render the one of its widget's version (CryptoSource).
const SOURCES: Partial<Record<PartId, () => ReactNode>> = {
  weather: WeatherSource,
  title: TitleSource,
  equalizer: EqualizerSource,
  rings: RingsSource,
  readings: ReadingsSource,
  calendar: CalendarSource,
  downloads: DownloadsSource,
  discord: DiscordSource,
  github: GithubSource,
  leetcode: LeetcodeSource,
  script: ScriptSource,
  agents: AgentsSource,
  tides: TidesSource,
  disk: DiskSource,
  processes: ProcessesSource,
  battery: BatterySource,
  currency: CurrencySource,
  crypto: CryptoSource,
  temps: TempsSource,
  bluetooth: BluetoothSource,
  unread: UnreadSource,
  screentime: ScreenTimeSource,
  timeline: TimelineSource,
  revenue: RevenueSource,
  cloudflare: CloudflareSource,
};

/**
 * Hidden, beside the notch: while the bar is on and its sources run (sourcesOn), one child per widget on it runs that part's source and writes its
 * slice of `barFeed`. Mounting a child starts the source, unmounting stops it; the slices keep their last value meanwhile.
 */
export function WidgetSources(): ReactNode {
  language.use();
  const { enabled, zones, variants } = settings.use().taskbar;
  const live = sourcesOn.use();
  const parts = barPartsFor(barWidgets(zones), enabled, live);
  const key = parts.join();
  useEffect(() => barParts.set(parts), [key]);
  useEffect(() => () => barParts.set([]), []);
  // A child only once its store has been told: these effects run after the children's, and a source mounted with the change would
  // write the slice of a store not yet running (the calendar's null, its widget blinking to its icon).
  const told = barParts.use();
  const media = barMedia.use();
  const shown = live ? told : [];
  return barSources(shown, media, weatherWanted(shown, variants)).map((id) => {
    const Source = SOURCES[id];
    return Source && <Source key={id} />;
  });
}
