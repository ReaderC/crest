import { test } from "node:test";
import assert from "node:assert/strict";
import { MANUAL_LYRICS_MAX_CHARS, MANUAL_LYRICS_MAX_SONGS, MANUAL_LYRICS_MAX_TOTAL_CHARS, SHORT_GAP, cacheKey, closedIndex, closedLine, closedLinePair, draftShows, foundOf, lineAt, lookupAllowed, lyricsOf, manualEntryKey, normalizeManualLyrics, parseLrc, parseManualLyrics, pickRecord, searchTerms, setManualLyricsEntry, sungIndex, untilNext, withExtra } from "./lrc.ts";

test("parses stamps, repeats, offset and tags", () => {
  const lines = parseLrc("[ar:Someone]\n[ti:Song]\n[00:12.50]First\r\n[00:05.00][01:02.3]Chorus  again\n[00:20.000]\nno stamp\n[1:03:5]x");
  assert.deepEqual(lines, [
    { time: 5, text: "Chorus again" },
    { time: 12.5, text: "First" },
    { time: 20, text: "" },
    { time: 62.3, text: "Chorus again" },
    { time: 63.5, text: "x" },
  ]);
  const shifted = parseLrc("[offset:+500]\n[00:01.00]a\n[00:00.20]b");
  assert.deepEqual(shifted.map((l) => l.time), [0, 0.5]);
  assert.deepEqual(parseLrc("[offset:-1000]\n[00:01.00]a").map((l) => l.time), [2]);
  // Enhanced LRC word stamps are dropped.
  assert.equal(parseLrc("[00:01.00]<00:01.00>Hello <00:01.50>world")[0].text, "Hello world");
  assert.deepEqual(parseLrc(""), []);
});

test("line at a time", () => {
  const lines = parseLrc("[00:01.00]a\n[00:03.00]b\n[00:03.00]b2\n[00:07.00]c");
  assert.equal(lineAt(lines, 0), -1);
  assert.equal(lineAt(lines, 1), 0);
  assert.equal(lineAt(lines, 2.99), 0);
  assert.equal(lineAt(lines, 3), 2);
  assert.equal(lineAt(lines, 100), 3);
  assert.equal(lineAt([], 5), -1);
  assert.equal(untilNext(lines, -1, 0.5), 0.5);
  assert.equal(untilNext(lines, 2, 4), 3);
  assert.equal(untilNext(lines, 3, 8), Infinity);
});

test("query cleanup for browser players", () => {
  assert.deepEqual(searchTerms("Daft Punk - One More Time (Official Video)", "YouTube"), { title: "One More Time", artist: "Daft Punk" });
  assert.deepEqual(searchTerms("Adele - Hello [Lyrics]", ""), { title: "Hello", artist: "Adele" });
  assert.deepEqual(searchTerms("Hello", "Adele - Topic"), { title: "Hello", artist: "Adele" });
  assert.deepEqual(searchTerms("Taylor Swift - Shake It Off", "TaylorSwiftVEVO"), { title: "Shake It Off", artist: "Taylor Swift" });
  // A real artist keeps a title with a dash.
  assert.deepEqual(searchTerms("Song - Remastered 2011", "The Beatles"), { title: "Song - Remastered 2011", artist: "The Beatles" });
  // A title that is only noise stays as it was.
  assert.equal(searchTerms("(Official Video)", "X").title, "(Official Video)");
});

test("cache keys", () => {
  assert.equal(cacheKey("Hello", "Adele", 295.4), "adele\nhello\n295");
  assert.equal(cacheKey("  HELLO ", "adele", 295.6), "adele\nhello\n296");
  assert.equal(cacheKey("Adele - Hello (Official Video)", "Chrome", 0), "adele\nhello\n0");
  assert.notEqual(cacheKey("Hello", "Adele", 295), cacheKey("Hello", "Adele", 200));
  assert.equal(cacheKey("Ｈｅｌｌｏ", "Adele", -1), "adele\nhello\n0");
});

test("only songs with a known length up to 20 minutes are looked up", () => {
  assert.equal(lookupAllowed(0), false);
  assert.equal(lookupAllowed(-1), false);
  assert.equal(lookupAllowed(Number.NaN), false);
  assert.equal(lookupAllowed(1), true);
  assert.equal(lookupAllowed(1200), true);
  assert.equal(lookupAllowed(1201), false);
});

test("search result choice", () => {
  const recs = [
    { duration: 200, syncedLyrics: "[00:01.00]a" },
    { duration: 296, syncedLyrics: null, plainLyrics: "x" },
    { duration: 293, syncedLyrics: "[00:01.00]b" },
    { duration: 295, syncedLyrics: "  " },
  ];
  assert.equal(pickRecord(recs, 295)?.duration, 293);
  assert.equal(pickRecord(recs, 400), null);
  assert.equal(pickRecord(recs, 0)?.duration, 200);
  assert.equal(pickRecord("nope", 10), null);
  assert.equal(pickRecord([null, 3, {}], 10), null);
});

test("a crossfading player reports each song shorter: a record up to 14 s longer with the same title still counts, never a shorter one (#98)", () => {
  const blur = (duration: number, trackName = "Foto kita blur") => ({ trackName, duration, syncedLyrics: "[00:01.00]a" });
  // Spotify with an 8 s crossfade reported 264.5 s; LRCLIB has the song at 271 s. Past 5 s the title counts: a closer other song does not.
  assert.equal(pickRecord([blur(271), blur(270, "Something else")], 264.5, "Foto kita blur")?.duration, 271);
  // Without the title the window stays 5 s.
  assert.equal(pickRecord([blur(271)], 264.5), null);
  // A record within 5 s still wins over a longer one.
  assert.equal(pickRecord([blur(271), blur(263)], 264.5, "Foto kita blur")?.duration, 263);
  // Up to 14 s longer (12 s of fade and LRCLIB's own 2 s), never shorter past 5 s.
  assert.equal(pickRecord([blur(278.5)], 264.5, "Foto kita blur")?.duration, 278.5);
  assert.equal(pickRecord([blur(279)], 264.5, "Foto kita blur"), null);
  assert.equal(pickRecord([blur(257)], 264.5, "Foto kita blur"), null);
  // The title matches either way round, case and punctuation aside; another title never does.
  assert.equal(pickRecord([blur(246, "Bintang 5 (Remastered)")], 239.2, "bintang 5")?.duration, 246);
  assert.equal(pickRecord([blur(246, "Bulan")], 239.2, "Bintang 5"), null);
});

test("what a record means", () => {
  assert.deepEqual(lyricsOf(foundOf({ instrumental: true, syncedLyrics: null })), { kind: "instrumental" });
  assert.deepEqual(lyricsOf(null), { kind: "none" });
  assert.deepEqual(lyricsOf(foundOf(null)), { kind: "none" });
  assert.deepEqual(lyricsOf(foundOf({ syncedLyrics: "[00:01.00]\n[00:02.00]" })), { kind: "none" });
  assert.deepEqual(lyricsOf(foundOf({ syncedLyrics: "[00:01.00]a" })), { kind: "synced", lines: [{ time: 1, text: "a" }] });
});

test("enhanced LRC: words with their stamps", () => {
  const [line] = parseLrc("[00:01.00]<00:01.00>Hello <00:01.50>big  <00:02.00>world<00:02.80>");
  assert.deepEqual(line, {
    time: 1,
    text: "Hello big world",
    words: [{ time: 1, text: "Hello " }, { time: 1.5, text: "big  " }, { time: 2, text: "world" }],
  });
  // A repeated line moves its words with it; the offset moves them too; a lone space joins the word before.
  const lines = parseLrc("[offset:500]\n[00:10.00][00:30.00]<00:10.00>la<00:10.40> <00:10.50>la");
  assert.deepEqual(lines.map((l) => l.words!.map((w) => w.time)), [[9.5, 10], [29.5, 30]]);
  assert.deepEqual(lines[0].words!.map((w) => w.text), ["la ", "la"]);
  // Text before the first stamp joins the first word; a line without word stamps has no words.
  assert.deepEqual(parseLrc("[00:01.00]Oh <00:01.20>yeah")[0].words, [{ time: 1.2, text: "Oh yeah" }]);
  assert.equal(parseLrc("[00:01.00]plain")[0].words, undefined);
  assert.deepEqual(parseLrc("[00:20.00]<00:20.00> <00:21.00>"), [{ time: 20, text: "" }]);
});

test("translation and romanisation go on the line with the same stamp", () => {
  const found = {
    lrc: "[00:01.43]沈むように\n[00:08.83]夜に\n[00:20.00]",
    instrumental: false,
    translation: "[by:someone]\n[00:01.430]Like sinking\n[00:20.00]",
    roman: "[00:01.40]shizumu youni\n[00:08.83]夜に",
  };
  assert.deepEqual(lyricsOf(found), {
    kind: "synced",
    lines: [
      { time: 1.43, text: "沈むように", translation: "Like sinking", roman: "shizumu youni" },
      { time: 8.83, text: "夜に" },
      { time: 20, text: "" },
    ],
  });
  const plain = [{ time: 1, text: "a" }];
  assert.equal(withExtra(plain, null, "translation"), plain);
  assert.equal(withExtra(plain, "no stamps", "translation"), plain);
});

test("the closed notch shows the line as sung, translated or romanised", () => {
  const off = { roman: false, translation: false }, roman = { roman: true, translation: false }, tr = { roman: false, translation: true };
  const line = { time: 1, text: "夜に駆ける", roman: "yoru ni kakeru", translation: "Racing into the night" };
  assert.equal(closedLine(line, off), "夜に駆ける");
  assert.equal(closedLine(line, roman), "yoru ni kakeru");
  assert.equal(closedLine(line, tr), "Racing into the night");
  // Both on: the translation wins where there is one, the romanisation where there is not.
  assert.equal(closedLine(line, { roman: true, translation: true }), "Racing into the night");
  assert.equal(closedLine({ time: 1, text: "夜", roman: "yoru" }, { roman: true, translation: true }), "yoru");
  // Neither available (yet): the line as sung; a gap or no line: nothing.
  assert.equal(closedLine({ time: 1, text: "Hello" }, tr), "Hello");
  assert.equal(closedLine({ time: 1, text: "" }, roman), null);
  assert.equal(closedLine(null, tr), null);
});

test("closedLinePair pairs the translation with the smaller original underneath when enabled (#211)", () => {
  const line = { time: 1, text: "夜に駆ける", roman: "yoru ni kakeru", translation: "Racing into the night" };
  // Off: single line only.
  assert.deepEqual(closedLinePair(line, { roman: false, translation: true, both: false }), { main: "Racing into the night", sub: null });
  // On with translation: translated on top, original below.
  assert.deepEqual(closedLinePair(line, { roman: false, translation: true, both: true }), { main: "Racing into the night", sub: "夜に駆ける" });
  // On with translation + romanisation: translated on top, romanised original below.
  assert.deepEqual(closedLinePair(line, { roman: true, translation: true, both: true }), { main: "Racing into the night", sub: "yoru ni kakeru" });
  // Without a translation or when translation matches original: no duplicate sub line.
  assert.deepEqual(closedLinePair({ time: 1, text: "Hello" }, { roman: false, translation: true, both: true }), { main: "Hello", sub: null });
  assert.deepEqual(closedLinePair({ time: 1, text: "Hello", translation: "Hello" }, { roman: false, translation: true, both: true }), { main: "Hello", sub: null });
  assert.equal(closedLinePair(null, { roman: false, translation: true, both: true }), null);
});

test("a short pause keeps the line sung before it in the closed notch, a long one does not (issue #37)", () => {
  const lines = [
    { time: 5, text: "First" }, // 0
    { time: 9, text: "" }, // 1: 3 s until Second
    { time: 12, text: "Second" }, // 2
    { time: 15, text: "" }, // 3: 15 s until Third
    { time: 27, text: "" }, // 4: the same pause, 3 s before its end
    { time: 30, text: "Third" }, // 5
    { time: 34, text: "" }, // 6: two empty lines, 6 s in all
    { time: 37, text: "" }, // 7
    { time: 40, text: "Fourth" }, // 8
    { time: 45, text: "" }, // 9: the end of the song
  ];
  assert.equal(closedIndex(lines, -1), -1);
  assert.equal(closedIndex(lines, 0), 0);
  assert.equal(closedIndex(lines, 1), 0);
  assert.equal(closedIndex(lines, 3), 3);
  // Measured from the pause's first empty line: the old line does not come back just before the next one.
  assert.equal(closedIndex(lines, 4), 4);
  assert.equal(closedIndex(lines, 6), 5);
  assert.equal(closedIndex(lines, 7), 5);
  assert.equal(closedIndex(lines, 9), 9);
  // The intro has no line before it to keep.
  assert.equal(closedIndex([{ time: 0, text: "" }, { time: 2, text: "First" }], 0), 0);
  // A pause of exactly SHORT_GAP is a long one.
  assert.equal(closedIndex([{ time: 0, text: "A" }, { time: 1, text: "" }, { time: 1 + SHORT_GAP, text: "B" }], 1), 1);
  assert.equal(closedIndex([{ time: 0, text: "A" }, { time: 1, text: "" }, { time: SHORT_GAP, text: "B" }], 1), 0);
});

test("manual lyrics accept synced LRC and plain text, and normalize storage safely (#255)", () => {
  assert.equal(parseManualLyrics("   \n\t "), null);
  assert.deepEqual(parseManualLyrics("[00:05.00]First\n[00:10.00]Second"), {
    kind: "synced",
    lines: [{ time: 5, text: "First" }, { time: 10, text: "Second" }],
    manual: true,
  });
  assert.deepEqual(parseManualLyrics("\n  Line one  \n\n\n  Line two\n\n"), {
    kind: "plain",
    lines: ["Line one", "", "Line two"],
    manual: true,
  });
  // Normalize drops non-string or blank values and caps length and song count.
  assert.deepEqual(normalizeManualLyrics(null), {});
  assert.deepEqual(normalizeManualLyrics(["bad"]), {});
  assert.deepEqual(normalizeManualLyrics({ a: "  ok  ", b: "   ", c: 42 }), { a: "ok" });
  const long = "x".repeat(MANUAL_LYRICS_MAX_CHARS + 50);
  assert.equal(normalizeManualLyrics({ a: long }).a.length, MANUAL_LYRICS_MAX_CHARS);

  // Setting, updating LRU order, deleting and capping entries.
  let map = setManualLyricsEntry({}, "k1", "first");
  map = setManualLyricsEntry(map, "k2", "second");
  map = setManualLyricsEntry(map, "k1", "updated");
  assert.deepEqual(Object.keys(map), ["k2", "k1"]);
  assert.equal(map.k1, "updated");
  assert.equal(setManualLyricsEntry(map, "missing", ""), map);
  assert.deepEqual(setManualLyricsEntry(map, "k1", "   "), { k2: "second" });

  let full: Record<string, string> = {};
  for (let i = 0; i < MANUAL_LYRICS_MAX_SONGS + 5; i++) full = setManualLyricsEntry(full, `s${i}`, `line ${i}`);
  assert.equal(Object.keys(full).length, MANUAL_LYRICS_MAX_SONGS);
  assert.equal("s0" in full, false);
  assert.equal(`s${MANUAL_LYRICS_MAX_SONGS + 4}` in full, true);

  // Total character budget caps storage at 1 million characters even with max-length tracks.
  const big = "a".repeat(MANUAL_LYRICS_MAX_CHARS);
  let heavy: Record<string, string> = {};
  for (let i = 0; i < 60; i++) heavy = setManualLyricsEntry(heavy, `t${i}`, big);
  const totalChars = Object.entries(heavy).reduce((n, [k, v]) => n + k.length + v.length, 0);
  assert.ok(totalChars <= MANUAL_LYRICS_MAX_TOTAL_CHARS);
  assert.equal("t0" in heavy, false);
  assert.equal("t59" in heavy, true);
  const normalized = normalizeManualLyrics(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`n${i}`, big])));
  const normChars = Object.entries(normalized).reduce((n, [k, v]) => n + k.length + v.length, 0);
  assert.ok(normChars <= MANUAL_LYRICS_MAX_TOTAL_CHARS);
  assert.equal("n59" in normalized, true);
});

test("a typed line without a stamp goes on with the stamped one above it (#255)", () => {
  const rows = (raw: string) => {
    const lyrics = parseManualLyrics(raw);
    return lyrics?.kind === "synced" ? lyrics.lines.map((l) => [l.time, l.text]) : lyrics;
  };
  assert.deepEqual(rows("[00:05.00]First half\r\nsecond half\r\n\r\n[00:10.00]Next"), [[5, "First half second half"], [10, "Next"]]);
  // The offset still moves the lines when a credit follows it, and a section name does not take the line under it along.
  assert.deepEqual(rows("[offset:2000]\nWords by someone\n[00:05.00]First\n[Chorus]\nand on\n[Both] again"), [[3, "First and on [Both] again"]]);
});

test("typed lyrics are found again when a crossfade changes the length, either way (#255)", () => {
  const key = (duration: number) => cacheKey("Foto kita blur", "Someone", duration);
  assert.equal(manualEntryKey({ [key(271)]: "a" }, key(264)), key(271));
  assert.equal(manualEntryKey({ [key(264)]: "a" }, key(271)), key(264));
  // Its own text first, then the closest one, at most 14 s away; never another song's.
  assert.equal(manualEntryKey({ [key(264)]: "a", [key(265)]: "b" }, key(264)), key(264));
  assert.equal(manualEntryKey({ [key(268)]: "a", [key(276)]: "b" }, key(264)), key(268));
  assert.equal(manualEntryKey({ [key(264)]: "a" }, key(250)), key(264));
  assert.equal(manualEntryKey({ [key(264)]: "a" }, key(249)), key(249));
  assert.equal(manualEntryKey({ [cacheKey("Bintang 5", "Someone", 264)]: "a" }, key(265)), key(265));
});

test("lyrics typed before the player tells the song's length are found once it does, and the other way round (#255)", () => {
  const key = (duration: number) => cacheKey("Foto kita blur", "Someone", duration);
  assert.equal(manualEntryKey({ [key(0)]: "a" }, key(264)), key(0));
  assert.equal(manualEntryKey({ [key(264)]: "a" }, key(0)), key(264));
  // A text whose length is known and fits goes first, in any order.
  assert.equal(manualEntryKey({ [key(0)]: "a", [key(268)]: "b" }, key(264)), key(268));
  assert.equal(manualEntryKey({ [key(268)]: "b", [key(0)]: "a" }, key(264)), key(268));
  // The empty editor stays while the length arrives.
  assert.equal(draftShows({ key: key(0), opened: "", text: "" }, key(264)), true);
  assert.equal(draftShows({ key: key(0), opened: "", text: "" }, cacheKey("Bintang 5", "Someone", 264)), false);
});

test("the sung line is never looked up with another song's index (#255)", () => {
  const long = parseLrc(Array.from({ length: 60 }, (_, i) => `[${String(Math.floor((i * 3) / 60)).padStart(2, "0")}:${String((i * 3) % 60).padStart(2, "0")}]a${i}`).join("\n"));
  const short = parseLrc("[00:01]b0\n[00:04]b1");
  assert.equal(sungIndex({ lines: long, index: 56 }, long, 0), 56);
  // The draw that brings the next song's typed text still has the index of the last one's.
  assert.equal(sungIndex({ lines: long, index: 56 }, short, 5), 1);
  assert.equal(sungIndex({ lines: long, index: 56 }, short, 0), -1);
  assert.equal(sungIndex(null, short, 2), 0);
  assert.equal(sungIndex({ lines: long, index: 56 }, null, 5), -1);
});

test("an editor with nothing new to save shows only over its own song (#255)", () => {
  // A saved text cut at the limit can end in a space.
  const empty = { key: "a", opened: "", text: "" }, edit = { key: "a", opened: "Saved ", text: "Saved " };
  assert.equal(draftShows(empty, "a"), true);
  assert.equal(draftShows(empty, "b"), false);
  assert.equal(draftShows(edit, "b"), false);
  assert.equal(draftShows({ ...empty, text: "Typed" }, "b"), true);
  assert.equal(draftShows({ ...edit, text: "Saved, and more" }, "b"), true);
  // A stray space, or a saved text cleared and left: neither can be saved.
  assert.equal(draftShows({ ...empty, text: " \n" }, "b"), false);
  assert.equal(draftShows({ ...edit, text: "" }, "b"), false);
});
