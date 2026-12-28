// Synced lyrics, the pure part: LRC parsing (enhanced LRC with word stamps too), the line at a time, the LRCLIB query and
// which record to take.
// Parts of the query cleanup and the search fallback follow L4-Notchbar PR #13 by mhmmdazizy.

export interface LyricWord {
  /** Seconds from the start of the song. */
  time: number;
  /** With its trailing space, if any: the words joined are the line. */
  text: string;
}

export interface LyricLine {
  /** Seconds from the start of the song. */
  time: number;
  /** Empty for an instrumental gap. */
  text: string;
  /** Only when the source times each word (enhanced LRC). */
  words?: LyricWord[];
  /** From the source or the Ask provider, only when it differs from the text. */
  translation?: string;
  /** Latin letters for Japanese, Chinese and Korean, from the source or made offline. */
  roman?: string;
}

export type Lyrics =
  | { kind: "synced"; lines: LyricLine[]; manual?: boolean }
  | { kind: "plain"; lines: string[]; manual: true }
  | { kind: "instrumental" }
  | { kind: "none" };

/** Hard caps for user-entered manual lyrics stored in localStorage (#255), keeping total usage well below the ~5M shared quota. */
export const MANUAL_LYRICS_MAX_CHARS = 20_000;
export const MANUAL_LYRICS_MAX_SONGS = 200;
export const MANUAL_LYRICS_MAX_TOTAL_CHARS = 1_000_000;

export type ManualLyricsMap = Record<string, string>;

/** A line without a stamp goes on with the stamped one above it, as parseLrc skips it; tags and section names (`[Chorus]`) stay out. */
function joinUnstamped(text: string): string {
  const rows: string[] = [];
  let stamped = -1;
  for (const raw of text.split(/\r?\n/)) {
    const row = raw.trim();
    if (STAMP.test(row)) stamped = rows.push(row) - 1;
    else if (stamped < 0 || /^\[[^\]]*\]$/.test(row)) rows.push(row);
    else rows[stamped] += ` ${row}`;
  }
  return rows.join("\n");
}

/**
 * Parses user-entered lyrics: synced LRC when timestamps are present, else plain lines (keeping single blank stanza dividers).
 * Returns null when no non-empty line exists.
 */
export function parseManualLyrics(raw: string): Lyrics | null {
  const trimmed = raw.slice(0, MANUAL_LYRICS_MAX_CHARS).trim();
  if (!trimmed) return null;
  const synced = parseLrc(joinUnstamped(trimmed));
  if (synced.some((l) => l.text)) return { kind: "synced", lines: synced, manual: true };
  const lines: string[] = [];
  for (const part of trimmed.split(/\r?\n/)) {
    const text = part.trim();
    if (text) lines.push(text);
    else if (lines.length && lines[lines.length - 1] !== "") lines.push("");
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.length ? { kind: "plain", lines, manual: true } : null;
}

/** Keeps the most recent entries within both the song-count and total-character budgets (LRU order). */
function capManualLyrics(entries: readonly (readonly [string, string])[]): ManualLyricsMap {
  const kept: (readonly [string, string])[] = [];
  let total = 0;
  for (let i = entries.length - 1; i >= 0 && kept.length < MANUAL_LYRICS_MAX_SONGS; i--) {
    const entry = entries[i];
    const size = entry[0].length + entry[1].length;
    if (total + size > MANUAL_LYRICS_MAX_TOTAL_CHARS) continue;
    total += size;
    kept.push(entry);
  }
  kept.reverse();
  return Object.fromEntries(kept);
}

/** Validates saved manual lyrics from storage or backup, keeping at most MANUAL_LYRICS_MAX_SONGS and MANUAL_LYRICS_MAX_TOTAL_CHARS. */
export function normalizeManualLyrics(saved: unknown): ManualLyricsMap {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const entries = Object.entries(saved as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "")
    .map(([k, v]) => [k, v.trim().slice(0, MANUAL_LYRICS_MAX_CHARS)] as const);
  return capManualLyrics(entries);
}

/** Sets or removes one song's manual lyrics, keeping LRU order and capping total stored songs and characters. */
export function setManualLyricsEntry(map: ManualLyricsMap, key: string, raw: string): ManualLyricsMap {
  const cleaned = raw.trim().slice(0, MANUAL_LYRICS_MAX_CHARS);
  if (!cleaned) {
    if (!(key in map)) return map;
    const next = { ...map };
    delete next[key];
    return next;
  }
  const rest = Object.entries(map).filter(([k]) => k !== key);
  rest.push([key, cleaned]);
  return capManualLyrics(rest);
}

/** Seconds between the lengths in two keys with the same title and artist, else Infinity. A length the player has not told yet (0) is as far as still counts. */
function lengthGap(a: string, b: string): number {
  if (a === b) return 0;
  const cut = a.lastIndexOf("\n") + 1;
  if (!b.startsWith(a.slice(0, cut))) return Infinity;
  const x = Number(a.slice(cut)), y = Number(b.slice(cut));
  return x === 0 || y === 0 ? CROSSFADE_SLACK : Math.abs(x - y);
}

/**
 * The key a song's manual lyrics are saved under: the one with its title and artist and the closest length, up to CROSSFADE_SLACK away
 * either way, since a player that crossfades reports the song shorter; without any, its own.
 */
export function manualEntryKey(map: ManualLyricsMap, key: string): string {
  let best = key, least = CROSSFADE_SLACK;
  for (const k of Object.keys(map)) {
    const gap = lengthGap(key, k);
    if (gap <= least) [best, least] = [k, gap];
  }
  return best;
}

/** Whether something typed in a draft is not saved yet. */
export const draftTyped = (draft: { opened: string; text: string }) => !["", draft.opened.trim()].includes(draft.text.trim());

/** Whether a kept draft shows while `song` plays: always over its own song, over another only with something typed in it to save. */
export const draftShows = (draft: { key: string; opened: string; text: string }, song: string) =>
  lengthGap(draft.key, song) <= CROSSFADE_SLACK || draftTyped(draft);

/** Lines show this much before their stamp, so they appear as they are sung rather than after. */
export const LEAD = 0.25;

const STAMP = /^\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/;
const OFFSET = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
/** Word stamps of enhanced LRC (`<00:12.34>`), each before its word; one at the end may close the last word. */
const WORD_STAMP = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/g;

const seconds = (min: string, sec: string) => Number(min) * 60 + Number(sec.replace(":", "."));

/** Words of a line with word stamps, null without any. Text before the first stamp joins the first word. */
function wordsOf(rest: string): LyricWord[] | null {
  // Split keeps the two groups: [before, min, sec, word, min, sec, word, ...].
  const parts = rest.split(WORD_STAMP);
  const words: LyricWord[] = [];
  for (let i = 1; i + 2 < parts.length; i += 3) {
    const text = parts[i + 2];
    if (text.trim()) words.push({ time: seconds(parts[i], parts[i + 1]), text });
    else if (text && words.length) words[words.length - 1].text += text;
  }
  if (words.length && parts[0].trim()) words[0].text = parts[0] + words[0].text;
  return words.length ? words : null;
}

/**
 * Lines of an LRC text, sorted by time. A line may carry several stamps (a repeated chorus); `[offset:ms]` moves every
 * line (positive = earlier, as in the format); tags like `[ar:…]` and lines without a stamp are skipped.
 */
export function parseLrc(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  let offset = 0;
  for (const raw of text.split(/\r?\n/)) {
    let rest = raw.trim();
    const off = OFFSET.exec(rest);
    if (off) {
      offset = Number(off[1]) / 1000;
      continue;
    }
    const stamps: number[] = [];
    for (let m = STAMP.exec(rest); m; m = STAMP.exec(rest)) {
      stamps.push(seconds(m[1], m[2]));
      rest = rest.slice(m[0].length).trimStart();
    }
    const words = stamps.length ? wordsOf(rest) : null;
    const text = (words ? words.map((w) => w.text).join("") : rest.replace(WORD_STAMP, "")).replace(/\s+/g, " ").trim();
    // Word stamps are absolute: a repeated line moves its words along with its line stamp.
    for (const time of stamps) lines.push(words ? { time, text, words: words.map((w) => ({ time: w.time - stamps[0] + time, text: w.text })) } : { time, text });
  }
  const at = (t: number) => Math.max(0, t - offset);
  return lines
    .map((l) => (l.words ? { ...l, time: at(l.time), words: l.words.map((w) => ({ ...w, time: at(w.time) })) } : { ...l, time: at(l.time) }))
    .sort((a, b) => a.time - b.time);
}

/**
 * Puts the lines of `extra` (a translation or romanisation as LRC, from the same source) on the lyric line with the same
 * stamp, within 0.1 s; lines equal to the lyric are left out.
 */
export function withExtra(lines: LyricLine[], extra: string | null | undefined, field: "translation" | "roman"): LyricLine[] {
  if (!extra) return lines;
  const byTime = new Map<number, string>();
  for (const l of parseLrc(extra)) if (l.text) byTime.set(Math.round(l.time * 10), l.text);
  if (!byTime.size) return lines;
  return lines.map((l) => {
    const k = Math.round(l.time * 10);
    const v = byTime.get(k) ?? byTime.get(k - 1) ?? byTime.get(k + 1);
    return v && l.text && v !== l.text ? { ...l, [field]: v } : l;
  });
}

/** Index of the line (or word) sung at `t` seconds: the last one that started; -1 before the first. */
export function lineAt(lines: { time: number }[], t: number): number {
  let lo = 0, hi = lines.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** What useLyricIndex keeps: the index and the lines it was looked up in. */
export interface SungAt {
  lines: { time: number }[];
  index: number;
}

/**
 * The index in `at`, or the one at `t` in lines `at` was not looked up in: the draw that brings the next song's lines still has the last
 * song's index, past their end if they are fewer. -1 without lines.
 */
export function sungIndex(at: SungAt | null, lines: { time: number }[] | null | undefined, t: number): number {
  if (!lines) return -1;
  return at?.lines === lines ? at.index : lineAt(lines, t);
}

/** Seconds from `t` until the line after `index` starts; Infinity after the last one. */
export function untilNext(lines: { time: number }[], index: number, t: number): number {
  const next = lines[index + 1];
  return next ? Math.max(0, next.time - t) : Infinity;
}

/** Seconds: a pause in the singing shorter than this keeps the line before it in the closed notch (issue #37). */
export const SHORT_GAP = 10;

/**
 * The line the closed notch shows while line `i` is sung: the line itself, but in a pause (empty lines) shorter than
 * SHORT_GAP the line sung before it, so a breath between two lines does not swap the row out and back. A pause runs
 * from its first empty line to the next line with words; the intro and the end of the song have none to keep.
 */
export function closedIndex(lines: { time: number; text: string }[], i: number): number {
  if (i < 0 || lines[i].text) return i;
  let start = i;
  while (start > 0 && !lines[start - 1].text) start--;
  let end = i + 1;
  while (end < lines.length && !lines[end].text) end++;
  if (start === 0 || end === lines.length || lines[end].time - lines[start].time >= SHORT_GAP) return i;
  return start - 1;
}

const NOISE = /\s*[([](?:official|lyrics?|audio|video|music|visuali[sz]er|hd|hq|4k|mv|m\/v)\b[^)\]]*[)\]]/gi;
const NOT_AN_ARTIST = /^(?:google chrome|chrome|microsoft edge|edge|brave|firefox|opera|vivaldi|youtube)$/i;

/**
 * Title and artist for the query. Browser players often report a video title ("Artist - Song (Official Video)") with
 * the channel or no artist: the extras go, and the title is split when the artist is missing or not a person.
 */
export function searchTerms(title: string, artist: string): { title: string; artist: string } {
  let t = title.replace(NOISE, "").trim() || title.trim();
  let a = artist.trim();
  const channel = /\s+-\s+topic$/i.test(a) || /vevo$/i.test(a);
  a = a.replace(/\s+-\s+topic$/i, "").replace(/vevo$/i, "").trim();
  const dash = t.indexOf(" - ");
  if (dash > 0 && (!a || NOT_AN_ARTIST.test(a) || channel)) {
    a = t.slice(0, dash).trim();
    t = t.slice(dash + 3).trim();
  }
  return { title: t, artist: a };
}

/** Longest session that is looked up; longer ones are mixes, podcasts or streams. */
export const MAX_LOOKUP_SECONDS = 20 * 60;

/** Only songs with a known length up to MAX_LOOKUP_SECONDS are sent to LRCLIB. */
export const lookupAllowed = (duration: number) => duration > 0 && duration <= MAX_LOOKUP_SECONDS;

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** Cache key of a song: the cleaned query and the length in whole seconds (0 = unknown). */
export function cacheKey(title: string, artist: string, duration: number): string {
  const q = searchTerms(title, artist);
  return `${norm(q.artist)}\n${norm(q.title)}\n${duration > 0 ? Math.round(duration) : 0}`;
}

export interface LrclibRecord {
  trackName?: string;
  duration?: number;
  instrumental?: boolean;
  syncedLyrics?: string | null;
}

/** A search result may be another recording; beyond this its lines would drift. */
export const MAX_DRIFT = 5;

/**
 * A player that crossfades reports each song shorter by the fade, Spotify by up to 12 s: past MAX_DRIFT, a record with the song's
 * title may be this much longer than the reported length, the fade and the 2 s LRCLIB's own match allows (#98). Never shorter.
 */
export const CROSSFADE_SLACK = 14;

/** A title for comparing: letters and digits only, lower case (as lyrics.rs `simplified`). */
const simple = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Best search result: synced, and with a known length the closest one within MAX_DRIFT; failing that, with `title`, the closest one
 * whose title contains it, or is contained in it, up to CROSSFADE_SLACK longer than `duration`.
 */
export function pickRecord(records: unknown, duration: number, title?: string): LrclibRecord | null {
  if (!Array.isArray(records)) return null;
  const synced = records.filter((r): r is LrclibRecord => !!r && typeof r === "object" && typeof r.syncedLyrics === "string" && r.syncedLyrics.trim() !== "");
  if (duration <= 0) return synced[0] ?? null;
  const closest = (list: LrclibRecord[], fits: (gap: number) => boolean) => {
    let best: LrclibRecord | null = null, least = Infinity;
    for (const r of list) {
      const gap = typeof r.duration === "number" ? r.duration - duration : Infinity;
      if (fits(gap) && Math.abs(gap) < least) [best, least] = [r, Math.abs(gap)];
    }
    return best;
  };
  const near = closest(synced, (gap) => Math.abs(gap) <= MAX_DRIFT);
  const t = title ? simple(title) : "";
  if (near || !t) return near;
  const named = synced.filter((r) => {
    const n = typeof r.trackName === "string" ? simple(r.trackName) : "";
    return n !== "" && (n.includes(t) || t.includes(n));
  });
  return closest(named, (gap) => gap > 0 && gap <= CROSSFADE_SLACK);
}

/** What a source found: synced lyrics as LRC, or instrumental; translation and romanisation as LRC with the same stamps. */
export interface Found {
  lrc: string | null;
  instrumental: boolean;
  translation?: string | null;
  roman?: string | null;
}

export const foundOf = (record: LrclibRecord | null): Found => ({ lrc: record?.syncedLyrics ?? null, instrumental: !!record?.instrumental });

/** What a source's answer means for the notch. */
export function lyricsOf(found: Found | null): Lyrics {
  if (found?.instrumental) return { kind: "instrumental" };
  const lines = typeof found?.lrc === "string" ? parseLrc(found.lrc) : [];
  if (!lines.some((l) => l.text)) return { kind: "none" };
  return { kind: "synced", lines: withExtra(withExtra(lines, found!.translation, "translation"), found!.roman, "roman") };
}

/**
 * The closed notch's text for a lyric line: translated with `translation` (where the source has a translation), in
 * Latin letters with `roman`, else as sung.
 * The translation wins when both are on and the line has one. A line without either (a song with no translation, a
 * Latin-script song, or before the answer came) stays as sung; a gap gives null.
 */
export function closedLine(line: LyricLine | null, show: { roman: boolean; translation: boolean }): string | null {
  if (!line?.text) return null;
  return (show.translation && line.translation) || (show.roman && line.roman) || line.text;
}

export interface ClosedLyricPair {
  main: string;
  sub: string | null;
}

/**
 * The closed notch's lyric line, optionally paired with the original line directly underneath when a translation is shown (#211).
 * When `both` is on and a distinct translation exists, `main` is the translation and `sub` is the original (or romanisation when `roman` is also on).
 */
export function closedLinePair(
  line: LyricLine | null,
  show: { roman: boolean; translation: boolean; both?: boolean },
): ClosedLyricPair | null {
  const main = closedLine(line, show);
  if (!main || !line) return null;
  if (!show.both || !show.translation || !line.translation) return { main, sub: null };
  const orig = (show.roman && line.roman) || line.text;
  return { main, sub: orig && orig !== main ? orig : null };
}
