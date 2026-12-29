import { test } from "node:test";
import assert from "node:assert/strict";
import { BAR_ONLY, CLOSED_DEFAULTS, HIDE_WHEN_PAUSED_DEFAULTS, PART_IDS, besideLyric, closedLyrics, closedLyricsActive, closedLyricsPatch, eyesWhite, lyricsButtonAllows, normalizeClosed, normalizeHideWhenPaused, normalizePet, partTool, pausedMusicVisibility, shownLoads, shownWhileMusicOnly, trackCaption } from "./parts.ts";

test("defaults and upgrade", () => {
  assert.deepEqual(normalizeClosed(undefined), CLOSED_DEFAULTS);
  const n = normalizeClosed({ order: ["clock", "bogus", "rings"], parts: { clock: true }, readings: { gpu: false } });
  assert.deepEqual(n.order, ["clock", "rings", "timer", "discord", "title", "readings", "equalizer", "github", "leetcode", "calendar", "script", "downloads", "weather", "disk", "processes", "battery", "mic", "stopwatch", "todo", "note", "progress", "date", "world", "currency", "crypto", "temps", "bluetooth", "keepawake", "unread", "screentime", "timeline", "wallpaper", "revenue", "cloudflare", "plugin"]);
  assert.equal(n.parts.clock, true); assert.equal(n.parts.rings, true); assert.equal(n.readings.gpu, false); assert.equal(n.readings.cpu, true);
  assert.equal(normalizeClosed({ quotaAlerts: "yes" }).quotaAlerts, true);
});
test("default values", () => {
  assert.deepEqual(CLOSED_DEFAULTS.order, [...PART_IDS]);
  assert.deepEqual(CLOSED_DEFAULTS.parts, { timer: true, discord: true, rings: true, title: false, readings: false, equalizer: true, clock: false, github: false, leetcode: false, calendar: false, script: false, downloads: true, weather: false, disk: false, processes: false, battery: false, mic: false, stopwatch: false, todo: false, note: false, progress: false, date: false, world: false, currency: false, crypto: false, temps: false, bluetooth: false, keepawake: false, unread: false, screentime: false, timeline: false, wallpaper: false, revenue: false, cloudflare: false, plugin: false });
  assert.deepEqual(CLOSED_DEFAULTS.readings, { cpu: true, ram: true, gpu: true, net: false, power: false, battery: false, temp: false });
  assert.equal(CLOSED_DEFAULTS.clockSeconds, false); assert.equal(CLOSED_DEFAULTS.lineProgress, true); assert.equal(CLOSED_DEFAULTS.quotaAlerts, true); assert.equal(CLOSED_DEFAULTS.downloadAlerts, true);
  assert.equal(CLOSED_DEFAULTS.clockDate, false);
  assert.equal(CLOSED_DEFAULTS.batteryTime, false);
  assert.equal(CLOSED_DEFAULTS.eyes, false); assert.equal(CLOSED_DEFAULTS.eyesColor, "accent");
});
test("battery time setting defaults off and keeps a saved boolean (#199)", () => {
  assert.equal(normalizeClosed(undefined).batteryTime, false);
  assert.equal(normalizeClosed({ batteryTime: true }).batteryTime, true);
  assert.equal(normalizeClosed({ batteryTime: "yes" }).batteryTime, false);
});
test("the eyes keep a saved switch and are off otherwise", () => {
  assert.equal(normalizeClosed({ eyes: true }).eyes, true);
  assert.equal(normalizeClosed({ eyes: false }).eyes, false);
  for (const bad of ["yes", 1, null, {}]) assert.equal(normalizeClosed({ eyes: bad }).eyes, false);
});
test("the eyes' colour keeps a saved choice and is the accent otherwise, as it was before the choice (#150)", () => {
  assert.equal(normalizeClosed({ eyes: true }).eyesColor, "accent");
  for (const color of ["accent", "cover", "white"]) assert.equal(normalizeClosed({ eyesColor: color }).eyesColor, color);
  for (const bad of ["red", 1, null, {}]) assert.equal(normalizeClosed({ eyesColor: bad }).eyesColor, "accent");
});
test("the eyes are always white with White, only without music with Cover, and never with the accent (#150)", () => {
  for (const playing of [true, false]) {
    assert.equal(eyesWhite("accent", playing), false);
    assert.equal(eyesWhite("cover", playing), !playing);
    assert.equal(eyesWhite("white", playing), true);
  }
});
test("total on any shape", () => {
  for (const bad of [null, 0, "x", [], true, { order: "timer", parts: 3, readings: null }, { order: [1, null, {}] }]) assert.deepEqual(normalizeClosed(bad), CLOSED_DEFAULTS);
  assert.deepEqual(normalizeClosed({ order: ["rings", "rings", "timer", "rings"] }).order, ["rings", "timer", "discord", "title", "readings", "equalizer", "clock", "github", "leetcode", "calendar", "script", "downloads", "weather", "disk", "processes", "battery", "mic", "stopwatch", "todo", "note", "progress", "date", "world", "currency", "crypto", "temps", "bluetooth", "keepawake", "unread", "screentime", "timeline", "wallpaper", "revenue", "cloudflare", "plugin"]);
});
test("keeps valid saved values", () => {
  const saved = { order: ["clock", "title", "readings", "equalizer", "rings", "discord", "timer"], parts: { timer: false, title: true, clock: true }, readings: { cpu: false, ram: false, gpu: true }, clockSeconds: true, lineProgress: false, quotaAlerts: false };
  const n = normalizeClosed(saved);
  assert.deepEqual(n.order, [...saved.order, "github", "leetcode", "calendar", "script", "downloads", "weather", "disk", "processes", "battery", "mic", "stopwatch", "todo", "note", "progress", "date", "world", "currency", "crypto", "temps", "bluetooth", "keepawake", "unread", "screentime", "timeline", "wallpaper", "revenue", "cloudflare", "plugin"]);
  assert.equal(n.parts.timer, false); assert.equal(n.parts.title, true); assert.equal(n.parts.rings, true); assert.equal(n.parts.readings, false);
  assert.deepEqual(n.readings, { cpu: false, ram: false, gpu: true, net: false, power: false, battery: false, temp: false });
  assert.equal(normalizeClosed({ readings: { net: true, temp: "x" } }).readings.net, true);
  assert.equal(normalizeClosed({ readings: { net: true, temp: "x" } }).readings.temp, false);
  assert.equal(n.clockSeconds, true); assert.equal(n.lineProgress, false); assert.equal(n.quotaAlerts, false);
  // The date beside the clock (issue #41): off unless it was saved on.
  assert.equal(n.clockDate, false); assert.equal(normalizeClosed({ clockDate: true }).clockDate, true); assert.equal(normalizeClosed({ clockDate: 1 }).clockDate, false);
  assert.equal(normalizeClosed({ parts: { clock: "yes", rings: 0 } }).parts.clock, false); assert.equal(normalizeClosed({ parts: { rings: 0 } }).parts.rings, true);
});
test("does not alias the defaults", () => {
  const n = normalizeClosed(undefined);
  n.order.reverse(); n.parts.timer = false; n.readings.cpu = false;
  assert.deepEqual(CLOSED_DEFAULTS.order, [...PART_IDS]); assert.equal(CLOSED_DEFAULTS.parts.timer, true); assert.equal(CLOSED_DEFAULTS.readings.cpu, true);
});
test("status alerts setting", () => {
  const alerts = {
    power: true, saver: true, net: true, airplane: true, bt: true, output: true, display: true, volume: true, brightness: true,
    lock: true, insert: false, mic: true, focus: true, clip: false, hideOsd: false, everywhere: false,
  };
  assert.deepEqual(normalizeClosed(undefined).statusAlerts, alerts);
  // 0.2 saved only the first three: the new ones take their defaults.
  assert.deepEqual(normalizeClosed({ statusAlerts: { net: false, power: true, bt: true } }).statusAlerts, { ...alerts, net: false });
  assert.deepEqual(normalizeClosed({ statusAlerts: { hideOsd: true, volume: "yes" } }).statusAlerts, { ...alerts, hideOsd: true });
  assert.deepEqual(normalizeClosed({ statusAlerts: "no" }).statusAlerts, alerts);
});
test("caption", () => {
  assert.equal(trackCaption("Paper Sky", "Lumen Coast"), "Paper Sky · Lumen Coast");
  assert.equal(trackCaption("Paper Sky", ""), "Paper Sky");
  assert.equal(trackCaption("", "Lumen Coast"), "Lumen Coast");
  assert.equal(trackCaption(" ", " "), "");
  assert.equal(trackCaption("  Paper Sky ", " Lumen Coast  "), "Paper Sky · Lumen Coast");
});

test("each part of the closed row opens its tool", () => {
  for (const [part, tool] of [["cover", "media"], ["title", "media"], ["lyric", "media"], ["equalizer", "media"], ["timer", "timer"], ["clock", "timer"], ["rings", "usage"], ["readings", "system"], ["discord", "discord"], ["github", "github"], ["leetcode", "leetcode"], ["calendar", "calendar"], ["script", "notices"], ["awake", "overview"], ["downloads", "shelf"], ["weather", "weather"], ["bluetooth", "overview"], ["screentime", "screentime"], ["timeline", "screentime"]] as const)
    assert.equal(partTool(part), tool, part);
  // The privacy dots have no tool of their own; every part id has an answer but the bar's own (BAR_ONLY), which the closed row never draws,
  // and the plugins', where each one names its own tool (ScriptPart.tsx).
  assert.equal(partTool("privacy"), null);
  for (const id of PART_IDS) assert.equal(partTool(id) === null, BAR_ONLY.includes(id) || id === "plugin", id);
  assert.ok(!BAR_ONLY.includes("plugin"));
});

test("pet settings: unknown pets are none, the size stays in range, the side is left or right", () => {
  assert.deepEqual(normalizePet(undefined), { id: null, size: 48, side: "right" });
  assert.deepEqual(normalizePet({ id: "samurai", size: 500, side: "left" }), { id: "samurai", size: 96, side: "left" });
  assert.deepEqual(normalizePet({ id: "dragon", size: -3, side: "up" }), { id: null, size: 32, side: "right" });
  // The first pets were a string in 0.5 previews.
  assert.deepEqual(normalizePet("cat"), { id: null, size: 48, side: "right" });
});

test("the CPU, RAM and GPU switches choose the loads, gaming mode too; gaming alone shows all three (issue #178)", () => {
  const with_ = (part: boolean, readings: Partial<typeof CLOSED_DEFAULTS.readings>) => ({ ...CLOSED_DEFAULTS, parts: { ...CLOSED_DEFAULTS.parts, readings: part }, readings: { ...CLOSED_DEFAULTS.readings, ...readings } });
  const netOnly = with_(true, { cpu: false, ram: false, gpu: false, net: true });
  assert.deepEqual(shownLoads(netOnly, true), []);
  assert.deepEqual(shownLoads(netOnly, false), []);
  assert.deepEqual(shownLoads(with_(true, { ram: false }), true), ["cpu", "gpu"]);
  assert.deepEqual(shownLoads(with_(false, { cpu: false, ram: false, gpu: false }), true), ["cpu", "ram", "gpu"]);
  assert.deepEqual(shownLoads(with_(false, {}), false), []);
});

test("a sung line keeps a running timer, a Discord call and, in gaming mode, the readings beside it (#214)", () => {
  assert.equal(besideLyric("timer", false), true);
  assert.equal(besideLyric("discord", false), true);
  assert.equal(besideLyric("readings", true), true);
  // Outside gaming mode the line still takes the row alone.
  assert.equal(besideLyric("readings", false), false);
  assert.equal(besideLyric("clock", true), false);
  assert.equal(besideLyric("weather", false), false);
});

test("the title part's Lyrics switch shows and turns off every lyric in the closed notch (#212)", () => {
  assert.equal(closedLyrics({ titleLyrics: false, notchLyrics: false }), false);
  assert.equal(closedLyrics({ titleLyrics: true, notchLyrics: false }), true);
  // Lyrics in the closed notch (Settings > Display > Music) counts too: it shows lyrics with the title part's own off.
  assert.equal(closedLyrics({ titleLyrics: false, notchLyrics: true }), true);
  assert.deepEqual(closedLyricsPatch(false), { titleLyrics: false, notchLyrics: false });
  assert.deepEqual(closedLyricsPatch(true), { titleLyrics: true });
});

test("closedLyricsActive requires notchLyrics or an enabled title part (#255)", () => {
  // Taskbar title lyrics can set titleLyrics while the closed notch Title part stays off.
  assert.equal(closedLyricsActive({ parts: { title: false } }, { titleLyrics: true, notchLyrics: false }), false);
  assert.equal(closedLyricsActive({ parts: { title: true } }, { titleLyrics: true, notchLyrics: false }), true);
  assert.equal(closedLyricsActive({ parts: { title: false } }, { titleLyrics: false, notchLyrics: true }), true);
  assert.equal(closedLyricsActive({ parts: { title: false } }, { titleLyrics: false, notchLyrics: false }), false);
});

test("with its switch on, the lyrics button in Music also shows and hides the closed notch's lyrics (#209)", () => {
  // Off (the default): the closed notch's own switches decide, whatever the button says.
  assert.equal(lyricsButtonAllows({ lyricsOpen: false, closedFollowsButton: false }), true);
  assert.equal(lyricsButtonAllows({ lyricsOpen: true, closedFollowsButton: false }), true);
  assert.equal(lyricsButtonAllows({ lyricsOpen: true, closedFollowsButton: true }), true);
  assert.equal(lyricsButtonAllows({ lyricsOpen: false, closedFollowsButton: true }), false);
});

test("only cover and lyrics while playing hides non-music parts and keeps live activities and active title lyrics (#208)", () => {
  assert.equal(shownWhileMusicOnly("clock", false, false), false);
  assert.equal(shownWhileMusicOnly("weather", false, false), false);
  assert.equal(shownWhileMusicOnly("equalizer", false, false), false);
  assert.equal(shownWhileMusicOnly("rings", false, false), false);
  // Title only stays while it is showing a lyric line.
  assert.equal(shownWhileMusicOnly("title", false, false), false);
  assert.equal(shownWhileMusicOnly("title", false, true), true);
  // Running timer, Discord call, active downloads and live gaming readings still stay beside music.
  assert.equal(shownWhileMusicOnly("timer", false, false), true);
  assert.equal(shownWhileMusicOnly("discord", false, false), true);
  assert.equal(shownWhileMusicOnly("downloads", false, false), true);
  assert.equal(shownWhileMusicOnly("readings", true, false), true);
  assert.equal(shownWhileMusicOnly("readings", false, false), false);
});

test("hide when paused normalizes saved values and toggles cover, title and lyrics only while paused (#210)", () => {
  assert.deepEqual(normalizeHideWhenPaused(undefined), HIDE_WHEN_PAUSED_DEFAULTS);
  assert.deepEqual(normalizeHideWhenPaused({ cover: true, title: "yes", lyrics: false }), { cover: true, title: false, lyrics: false });
  // Playing always shows everything regardless of the pause switches.
  assert.deepEqual(pausedMusicVisibility(true, { cover: true, title: true, lyrics: true }), { cover: true, title: true, lyrics: true });
  // Paused hides only the selected elements.
  assert.deepEqual(pausedMusicVisibility(false, HIDE_WHEN_PAUSED_DEFAULTS), { cover: true, title: true, lyrics: false });
  assert.deepEqual(pausedMusicVisibility(false, { cover: true, title: true, lyrics: false }), { cover: false, title: false, lyrics: true });
  assert.deepEqual(pausedMusicVisibility(false, { cover: true, title: true, lyrics: true }), { cover: false, title: false, lyrics: false });
});
