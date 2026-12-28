// Settings model of the closed notch's row: which parts show and in what order. Pure, so the saved shape can be repaired (and tested) without the app around it.

export const PART_IDS = ["timer", "discord", "rings", "title", "readings", "equalizer", "clock", "github", "leetcode", "calendar", "script", "downloads", "weather", "disk", "processes", "battery", "mic", "stopwatch", "todo", "note", "progress", "date", "world", "currency", "crypto", "temps", "bluetooth", "keepawake", "unread", "screentime", "timeline", "wallpaper", "revenue", "cloudflare", "plugin"] as const;
export type PartId = (typeof PART_IDS)[number];
/** Widgets of Crest's bar alone: the closed row draws nothing for them, and its settings do not list them. */
export const BAR_ONLY: readonly PartId[] = ["disk", "processes", "battery", "mic", "stopwatch", "todo", "note", "progress", "date", "world", "currency", "crypto", "temps", "keepawake", "unread", "wallpaper", "revenue", "cloudflare"];
/** Readings of the closed row; net, power, battery and temp are opt-in. */
export const READING_KEYS = ["cpu", "ram", "gpu", "net", "power", "battery", "temp"] as const;
export type ReadingKey = (typeof READING_KEYS)[number];
/** The pets the nest beside the notch can show (src/notch/pet/art.ts draws them). */
export const PET_IDS = ["cat", "cocker", "monkey", "sloth", "samurai", "robot", "flame", "zombie"] as const;
export type PetId = (typeof PET_IDS)[number];
/** The nest: which pet (null: none), its size in CSS px, independent of the notch's, and the side of the notch it sits on. */
export interface PetSettings { id: PetId | null; size: number; side: "left" | "right" }
export const PET_SIZE = { min: 32, max: 96, default: 48 } as const;
/** The nest stands this far from the shape's side: past the hit zone's padding (16), so the pointer on the pet never counts as on the notch. */
export const NEST_GAP = 20;
/** A click makes the pet this much bigger, until the pointer leaves it. */
export const NEST_ZOOM = 1.5;
/** The eyes' colour (#150): the row's accent, which a paused song keeps; the same while music plays and white otherwise; or always white. */
export type EyesColor = "accent" | "cover" | "white";
/** `eyes`: two glowing eyes in the closed row that blink and look towards the pointer (#91, src/notch/eyes). */
export interface ClosedSettings { order: PartId[]; parts: Record<PartId, boolean>; readings: Record<ReadingKey, boolean>; clockSeconds: boolean; clockDate: boolean; batteryTime: boolean; lineProgress: boolean; quotaAlerts: boolean; downloadAlerts: boolean; statusAlerts: StatusAlerts; pet: PetSettings; eyes: boolean; eyesColor: EyesColor }
/** CPU, RAM and GPU in the closed row: the part's switches choose, in gaming mode too (#178); gaming mode with the part off shows all three. */
export function shownLoads(closed: ClosedSettings, gaming: boolean): ("cpu" | "ram" | "gpu")[] {
  return (["cpu", "ram", "gpu"] as const).filter((k) => (closed.parts.readings ? closed.readings[k] : gaming));
}
/**
 * `hideOsd` is not an alert: it hides the Windows volume and brightness indicator while Crest shows its own (status.ts osdHidden).
 * `everywhere` neither: the indicators (volume, brightness, the lock keys, the microphone, a copy) show over fullscreen apps and while Crest is hidden too.
 * `saver` covers Energy saver and the power mode, `power` the charger, the low battery and a battery charged on the charger.
 */
export interface StatusAlerts {
  power: boolean; saver: boolean; net: boolean; airplane: boolean; bt: boolean; output: boolean; display: boolean; volume: boolean; brightness: boolean;
  lock: boolean; insert: boolean; mic: boolean; focus: boolean; clip: boolean; hideOsd: boolean; everywhere: boolean;
}

export const CLOSED_DEFAULTS: ClosedSettings = {
  order: [...PART_IDS],
  parts: { timer: true, discord: true, rings: true, title: false, readings: false, equalizer: true, clock: false, github: false, leetcode: false, calendar: false, script: false, downloads: true, weather: false, disk: false, processes: false, battery: false, mic: false, stopwatch: false, todo: false, note: false, progress: false, date: false, world: false, currency: false, crypto: false, temps: false, bluetooth: false, keepawake: false, unread: false, screentime: false, timeline: false, wallpaper: false, revenue: false, cloudflare: false, plugin: false },
  readings: { cpu: true, ram: true, gpu: true, net: false, power: false, battery: false, temp: false },
  clockSeconds: false, clockDate: false, batteryTime: false, lineProgress: true, quotaAlerts: true, downloadAlerts: true,
  statusAlerts: {
    power: true, saver: true, net: true, airplane: true, bt: true, output: true, display: true, volume: true, brightness: true,
    lock: true, insert: false, mic: true, focus: true, clip: false, hideOsd: false, everywhere: false,
  },
  pet: { id: null, size: PET_SIZE.default, side: "right" },
  eyes: false, eyesColor: "accent",
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

/** Whatever was saved (0.1 had no `closed` at all) becomes a valid value: valid fields kept, unknown ids dropped, missing parts appended in default order. */
export function normalizeClosed(saved: unknown): ClosedSettings {
  const s = isObj(saved) ? saved : {}, d = CLOSED_DEFAULTS;
  const order = (Array.isArray(s.order) ? s.order : []).filter((id, i, all): id is PartId => PART_IDS.includes(id as PartId) && all.indexOf(id) === i);
  for (const id of PART_IDS) if (!order.includes(id)) order.push(id);
  const parts = isObj(s.parts) ? s.parts : {}, readings = isObj(s.readings) ? s.readings : {}, alerts = isObj(s.statusAlerts) ? s.statusAlerts : {};
  return {
    order,
    parts: Object.fromEntries(PART_IDS.map((id) => [id, bool(parts[id], d.parts[id])])) as Record<PartId, boolean>,
    readings: Object.fromEntries(READING_KEYS.map((k) => [k, bool(readings[k], d.readings[k])])) as Record<ReadingKey, boolean>,
    clockSeconds: bool(s.clockSeconds, d.clockSeconds), clockDate: bool(s.clockDate, d.clockDate), batteryTime: bool(s.batteryTime, d.batteryTime), lineProgress: bool(s.lineProgress, d.lineProgress), quotaAlerts: bool(s.quotaAlerts, d.quotaAlerts),
    downloadAlerts: bool(s.downloadAlerts, d.downloadAlerts),
    statusAlerts: Object.fromEntries(Object.entries(d.statusAlerts).map(([k, v]) => [k, bool(alerts[k], v)])) as unknown as StatusAlerts,
    pet: normalizePet(s.pet),
    eyes: bool(s.eyes, d.eyes), eyesColor: s.eyesColor === "cover" || s.eyesColor === "white" ? s.eyesColor : d.eyesColor,
  };
}

/** A saved pet setting as a valid one: an unknown pet is none, the size kept within PET_SIZE, the side left or right. */
export function normalizePet(saved: unknown): PetSettings {
  const p = isObj(saved) ? saved : {}, d = CLOSED_DEFAULTS.pet;
  const size = typeof p.size === "number" && Number.isFinite(p.size) ? Math.round(Math.min(PET_SIZE.max, Math.max(PET_SIZE.min, p.size))) : d.size;
  return { id: PET_IDS.includes(p.id as PetId) ? (p.id as PetId) : null, size, side: p.side === "left" ? "left" : "right" };
}

/** "title · artist"; with only one of them, just that one. */
export const trackCaption = (title: string, artist: string) => [title.trim(), artist.trim()].filter(Boolean).join(" · ");

/** The parts that stay beside a sung line of the lyrics-only row: a running timer, a Discord call, and the readings while gaming mode is live (#214). */
export const besideLyric = (id: PartId, gaming: boolean) => id === "timer" || id === "discord" || (gaming && id === "readings");

/** Parts that stay in the closed row while "Only cover and lyrics while playing" is on: live activities from `besideLyric`, active downloads, and the title slot only while it shows a lyric (#208). */
export const shownWhileMusicOnly = (id: PartId, gaming: boolean, titleLyric: boolean) =>
  besideLyric(id, gaming) || id === "downloads" || (titleLyric && id === "title");

/**
 * Lyrics anywhere in the closed notch: in the title part, or the lyrics-only row (Lyrics in the closed notch, Settings > Display >
 * Music), which shows them with the title part off too. The title part's Lyrics switch shows either and turns both off (#212).
 */
export const closedLyrics = (music: { titleLyrics: boolean; notchLyrics: boolean }) => music.titleLyrics || music.notchLyrics;
export const closedLyricsPatch = (on: boolean): { titleLyrics: boolean; notchLyrics?: boolean } => (on ? { titleLyrics: true } : { titleLyrics: false, notchLyrics: false });

/** Whether closed-notch lyrics can actually show: `titleLyrics` also drives the taskbar widget, so in the closed notch it counts only while the Title part is on (#255). */
export const closedLyricsActive = (closed: { parts: { title: boolean } }, music: { titleLyrics: boolean; notchLyrics: boolean }) =>
  music.notchLyrics || (closed.parts.title && music.titleLyrics);

/** With its switch on (Settings > Display > Music), the closed notch shows lyrics only while the lyrics button in Music is on (#209). */
export const lyricsButtonAllows = (music: { lyricsOpen: boolean; closedFollowsButton: boolean }) => !music.closedFollowsButton || music.lyricsOpen;

/** Which music details stay hidden in the closed notch while playback is paused (#210). */
export interface HideWhenPaused { cover: boolean; title: boolean; lyrics: boolean }
export const HIDE_WHEN_PAUSED_DEFAULTS: HideWhenPaused = { cover: false, title: false, lyrics: true };

export function normalizeHideWhenPaused(saved: unknown): HideWhenPaused {
  const h = isObj(saved) ? saved : {}, d = HIDE_WHEN_PAUSED_DEFAULTS;
  return { cover: bool(h.cover, d.cover), title: bool(h.title, d.title), lyrics: bool(h.lyrics, d.lyrics) };
}

/** Visibility of cover, title and lyrics in the closed notch for the current playback state (#210). */
export function pausedMusicVisibility(isPlaying: boolean, hide: HideWhenPaused): { cover: boolean; title: boolean; lyrics: boolean } {
  if (isPlaying) return { cover: true, title: true, lyrics: true };
  return { cover: !hide.cover, title: !hide.title, lyrics: !hide.lyrics };
}

/** Whether the eyes are white: always with White, and with Cover while no music plays (#150). */
export const eyesWhite = (color: EyesColor, playing: boolean) => color === "white" || (color === "cover" && !playing);

/**
 * The tool a part of the closed row opens, with a click or with the hover that opens the notch over it: the cover, the title,
 * a lyric line and the equalizer open the music, the timer and the clock the timer, and so on. null: the notch opens as usual.
 */
export function partTool(part: string): string | null {
  switch (part) {
    case "cover":
    case "lyric":
    case "title":
    case "equalizer":
      return "media";
    case "timer":
    case "clock":
      return "timer";
    case "rings":
      return "usage";
    case "readings":
      return "system";
    case "script":
      return "notices";
    case "awake":
    case "powerTimer":
    case "bluetooth":
      return "overview";
    case "screentime":
    case "timeline":
      return "screentime";
    case "downloads":
      return "shelf";
    case "weather":
      return "weather";
    case "discord":
    case "github":
    case "leetcode":
    case "calendar":
      return part;
    default:
      return null;
  }
}
