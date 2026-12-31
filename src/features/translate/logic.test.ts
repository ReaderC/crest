import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_CHARS, applyPendingError, applyPendingResult, cardMs, cardMsFor, cardText, charCount, clearPending, editPending, emptyNoteKind, emptySelectionAction, joinLines, linesOf, pendingFromCard, pendingLanguages, plan, providerPrompt, runSelection, selectionPanelClears, sourceOf, swapPending, targetOf } from "./logic.ts";

const none = { engine: false, pairs: [] as [string, number, boolean][] };
const have = (...pairs: string[]) => ({ engine: true, pairs: pairs.map((p) => [p, 40_000_000, false] as [string, number, boolean]) });

test("the target is the tool's pick, then the setting, then Crest's language, then English", () => {
  assert.equal(targetOf("fr", "de", "it"), "fr");
  assert.equal(targetOf("", "de", "it"), "de");
  assert.equal(targetOf("", "", "pt-BR"), "pt");
  assert.equal(targetOf("", "", "zh-CN"), "zh");
  // Arabic and Hindi have no model offered here.
  assert.equal(targetOf("", "", "ar"), "en");
  assert.equal(targetOf("xx", "", "hi"), "en");
});

test("a short sentence is recognised, an unclear one asks for the language", () => {
  assert.equal(sourceOf("auto", "Ich habe heute keine Zeit, und du?"), "de");
  assert.equal(sourceOf("auto", "Non ho tempo per te"), "it");
  assert.equal(sourceOf("auto", "今日は天気がいいですね"), "ja");
  assert.equal(sourceOf("auto", "Привет, как дела?"), "ru");
  assert.equal(sourceOf("auto", "سلام، حالت چطوره؟"), "fa");
  assert.equal(sourceOf("auto", "مرحبا كيف حالك اليوم؟"), null);
  assert.equal(sourceOf("fa", "سلام"), "fa");
  assert.equal(sourceOf("auto", "من در تهران هستم"), "fa");
  // Arabic, Urdu, Kurdish and Pashto share the script, and some short words, with Persian.
  for (const other of ["هل أنت من مصر أم من لبنان؟", "ما هذا؟ من أنت؟", "من هم؟", "میں آپ سے محبت کرتا ہوں", "من کوردم و لە هەولێر دەژیم", "ته څنګه یې؟"]) {
    assert.equal(sourceOf("auto", other), null, other);
  }
  assert.equal(sourceOf("auto", "Ciao"), null);
  assert.equal(sourceOf("auto", "12345 !!"), null);
  // A language picked by hand stands, whatever the text.
  assert.equal(sourceOf("es", "Ciao"), "es");
  assert.equal(sourceOf("xx", "Ciao"), null);
});

test("the local models come first, even with the provider on", () => {
  assert.deepEqual(plan("Hallo Welt", "de", "en", have("de-en"), true), { kind: "local", pairs: [["de", "en"]] });
  // Two languages other than English go through it, with both models.
  assert.deepEqual(plan("Ciao", "it", "de", have("it-en", "en-de"), false), { kind: "local", pairs: [["it", "en"], ["en", "de"]] });
  // Persian to and from English uses the direct Mozilla pairs.
  assert.deepEqual(plan("سلام دنیا", "fa", "en", have("fa-en"), false), { kind: "local", pairs: [["fa", "en"]] });
  assert.deepEqual(plan("Hello world", "en", "fa", have("en-fa"), false), { kind: "local", pairs: [["en", "fa"]] });
  assert.deepEqual(plan("سلام دنیا", "fa", "en", none, false), { kind: "download", pairs: [["fa", "en"]], missing: 1 });
  assert.deepEqual(plan("Hello world", "en", "fa", none, false, true), { kind: "deepl", from: "en" });
});

test("a missing model is offered for download, or the provider translates once it is turned on", () => {
  assert.deepEqual(plan("Ciao", "it", "de", have("it-en"), false), { kind: "download", pairs: [["it", "en"], ["en", "de"]], missing: 1 });
  assert.deepEqual(plan("Ciao", "it", "de", none, false), { kind: "download", pairs: [["it", "en"], ["en", "de"]], missing: 2 });
  // The engine missing with the models there: a download brings it.
  assert.equal(plan("Hallo", "de", "en", { engine: false, pairs: have("de-en").pairs }, false).kind, "download");
  assert.deepEqual(plan("Ciao", "it", "de", none, true), { kind: "provider", from: "it" });
});

test("an unclear language goes to the provider when it is on, otherwise the user picks it", () => {
  assert.deepEqual(plan("Ciao", null, "en", have("it-en"), true), { kind: "provider", from: null });
  assert.deepEqual(plan("Ciao", null, "en", have("it-en"), false), { kind: "pick" });
});

test("DeepL takes precedence when enabled, even without local models or detected source", () => {
  assert.deepEqual(plan("Hallo Welt", "de", "en", have("de-en"), true, true), { kind: "deepl", from: "de" });
  assert.deepEqual(plan("Ciao", null, "en", none, false, true), { kind: "deepl", from: null });
  assert.equal(plan("  ", "de", "en", none, false, true).kind, "empty");
  assert.equal(plan("Hello", "en", "en", none, false, true).kind, "same");
  assert.equal(plan("a".repeat(MAX_CHARS + 1), "de", "en", none, false, true).kind, "too-long");
});

test("nothing to do for an empty text, the same language, or a text over the limit", () => {
  assert.equal(plan("  \n ", "de", "en", have("de-en"), true).kind, "empty");
  assert.equal(plan("Hello", "en", "en", have(), true).kind, "same");
  assert.equal(plan("a".repeat(MAX_CHARS), "de", "en", have("de-en"), false).kind, "local");
  assert.equal(plan("a".repeat(MAX_CHARS + 1), "de", "en", have("de-en"), true).kind, "too-long");
});

test("lines go to the models without the empty ones and come back in their place", () => {
  const text = "Hallo\n\n  Wie geht's?  \n";
  const { lines, at } = linesOf(text);
  assert.deepEqual(lines, ["Hallo", "Wie geht's?"]);
  assert.deepEqual(at, [0, 2]);
  assert.equal(joinLines(text, at, ["Hello", "How are you?"]), "Hello\n\nHow are you?\n");
});

test("the provider is told the languages and to answer with the translation only", () => {
  assert.match(providerPrompt("it", "de"), /from Italian into German\./);
  assert.match(providerPrompt(null, "ja"), /message into Japanese\./);
  assert.match(providerPrompt(null, "ja"), /translation only/);
});

test("cardText caps a translation at a word and marks the cut", () => {
  assert.deepEqual(cardText("  hello\n world ", 160), { text: "hello world", truncated: false });
  const long = cardText("one two three four five six seven eight nine ten", 20);
  assert.equal(long.truncated, true);
  assert.ok(long.text.endsWith("…") && long.text.length <= 21);
  assert.equal(cardText("x".repeat(50), 10).text, `${"x".repeat(10)}…`);
});

test("cardMs gives a short text a glance and a long one its whole scroll, capped at 90 s", () => {
  assert.equal(cardMs("hi"), 4000);
  // The defaults (160 characters, normal speed) scroll to the end in either script: 1.5 s rest, the
  // overflow past the card's 300 px at 24 px/s, 1.5 s rest.
  assert.equal(cardMs("x".repeat(160)), 27_167);
  assert.equal(cardMs("译".repeat(160)), 63_833);
  assert.ok(cardMs("x".repeat(80), 40) < cardMs("x".repeat(80), 16));
  // Wide characters are twice a Latin one's width: the same count stays longer, so the scroll finishes.
  assert.ok(cardMs("译".repeat(60)) > cardMs("x".repeat(60)));
  // Only the slowest speed with the longest text runs into the cap.
  assert.equal(cardMs("译".repeat(320), 16), 90_000);
});

test("cardMsFor times the measured text in its actual column, narrow columns included", () => {
  // The marquee's own numbers: 160 Latin characters measured at 880 px scroll 580 px past a
  // 300 px column at the normal speed, and 760 px past the narrowest 120 px column, so the
  // narrow card stays the 7.5 s longer its scroll needs instead of closing mid-scroll.
  assert.equal(cardMsFor(880, 300), 27_167);
  assert.equal(cardMsFor(880, 120), 34_667);
  assert.equal(cardMsFor(880, 120, 16), 50_500);
  // Wide-lettered text measured wider than any per-character estimate stays for its whole lap.
  assert.equal(cardMsFor(1490, 300), 52_583);
  // A text that fits its column gets the glance, whatever the column.
  assert.equal(cardMsFor(200, 300), 4000);
  assert.equal(cardMsFor(100, 120), 4000);
  // The estimate stands only until the drawn card reports its measured layout.
  assert.equal(cardMs("x".repeat(160), 24, { textW: 880, column: 120 }), 34_667);
});

test("the character limit counts code points, not UTF-16 units", () => {
  const astral = "\u{1f600}".repeat(MAX_CHARS);
  assert.equal(charCount(astral), MAX_CHARS);
  assert.equal(plan(astral, "de", "en", have("de-en"), false).kind, "local");
  assert.equal(plan(astral + "\u{1f600}", "de", "en", have("de-en"), false).kind, "too-long");
  // The card's cap counts the same way and never halves a surrogate pair.
  assert.deepEqual(cardText("\u{1f600}".repeat(10), 10), { text: "\u{1f600}".repeat(10), truncated: false });
  assert.equal(cardText("\u{1f600}".repeat(11), 10).text, `${"\u{1f600}".repeat(10)}…`);
});

test("each capture error keeps its own note, and an unknown code is a failure, not nothing selected", () => {
  assert.equal(emptyNoteKind(true, undefined), "password");
  assert.equal(emptyNoteKind(true, "foreground"), "password");
  for (const code of ["private", "clipboard-private", "unconfirmed", "terminal", "clipboard", "clipboard-other", "foreground", "vault", "clipboard-busy", "imprecise"] as const)
    assert.equal(emptyNoteKind(false, code), code);
  assert.equal(emptyNoteKind(false, undefined), "nothing");
  assert.equal(emptyNoteKind(false, ""), "nothing");
  assert.equal(emptyNoteKind(false, "some-future-code"), "failed");
});

test("a press that read nothing leaves the card up, a refusal replaces it", () => {
  // Nothing selected is a stray press, whatever card is up; with none up it says so.
  for (const state of ["busy", "done", "error"] as const) assert.equal(emptySelectionAction(state, false), "ignore");
  assert.equal(emptySelectionAction(null, false), "show");
  // A refusal answers this press: it replaces a done or error card, and over a busy one stops its run.
  assert.equal(emptySelectionAction("done", true), "show");
  assert.equal(emptySelectionAction("error", true), "show");
  assert.equal(emptySelectionAction("busy", true), "supersede");
  assert.equal(emptySelectionAction(null, true), "show");
});

/** A deadline the test fires by hand. */
function manualTimers() {
  let fire: (() => void) | null = null;
  return {
    timers: {
      set: (fn: () => void) => {
        fire = fn;
        return 1;
      },
      clear: () => {
        fire = null;
      },
    },
    fire: () => fire?.(),
  };
}

test("runSelection returns the translation when the engine answers in time", async () => {
  const { timers } = manualTimers();
  const run = await runSelection(async () => "Hallo", new AbortController(), 60_000, timers);
  assert.deepEqual(run, { kind: "done", text: "Hallo" });
});

test("runSelection reports a timeout as a timeout, not as a cancellation", async () => {
  const { timers, fire } = manualTimers();
  const stop = new AbortController();
  // An engine that only settles when aborted, like a hung provider read.
  const work = (signal: AbortSignal) =>
    new Promise<string>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const pending = runSelection(work, stop, 60_000, timers);
  fire();
  assert.deepEqual(await pending, { kind: "timeout" });
  assert.equal(stop.signal.aborted, true);
});

test("runSelection stays quiet when the user cancels", async () => {
  const { timers } = manualTimers();
  const stop = new AbortController();
  const work = (signal: AbortSignal) =>
    new Promise<string>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const pending = runSelection(work, stop, 60_000, timers);
  stop.abort();
  assert.deepEqual(await pending, { kind: "cancelled" });
  // Settling with a result after the cancel is still a cancellation.
  const late = new AbortController();
  const settled = runSelection(async () => {
    late.abort();
    return "Hallo";
  }, late, 60_000, timers);
  assert.deepEqual(await settled, { kind: "cancelled" });
});

test("runSelection passes an engine failure through as an error", async () => {
  const { timers } = manualTimers();
  const run = await runSelection(async () => {
    throw new Error("no-key");
  }, new AbortController(), 60_000, timers);
  assert.equal(run.kind, "error");
  assert.equal(run.kind === "error" && run.error instanceof Error && run.error.message, "no-key");
});

test("a card expands into a pending state with its whole text and engine, not stale", () => {
  const done = pendingFromCard({ id: 7, state: "done", source: "Ciao", text: "Hel…", full: "Hello there", via: "deepl" });
  assert.deepEqual(done, { id: 7, source: "Ciao", text: "Hello there", via: "deepl", from: "auto", to: "", stale: false });
  const error = pendingFromCard({ id: 8, state: "error", source: "Ciao", text: "failed…", full: "failed: the whole reason" });
  assert.deepEqual(error, { id: 8, source: "Ciao", text: "", error: "failed: the whole reason", via: null, from: "auto", to: "", stale: false });
});

test("editing, picking languages, swapping and clearing a pending state clear what no longer answers it", () => {
  const p = pendingFromCard({ id: 7, state: "done", source: "Ciao", text: "Hello", via: "provider" });
  // The old translation must not stand beside an edited source or new languages as if it answered them.
  assert.deepEqual(editPending(p, "Ciao!"), { ...p, source: "Ciao!", text: "", error: undefined, via: null, stale: true });
  assert.deepEqual(pendingLanguages(p, "it", "de"), { ...p, from: "it", to: "de", text: "", error: undefined, via: null, stale: true });
  assert.deepEqual(swapPending(p, "it", "en"), { ...p, source: "Hello", text: "", error: undefined, via: null, from: "en", to: "it", stale: true });
  // Picking what is already in effect clears nothing: the same raw values, or the detected
  // language outright instead of "auto" / the followed target outright (sameEffective).
  assert.deepEqual(pendingLanguages(p, "auto", ""), p);
  assert.deepEqual(pendingLanguages(p, "it", "", true), { ...p, from: "it" });
  const failed = pendingFromCard({ id: 8, state: "error", source: "Ciao", text: "failed…", full: "failed: the whole reason" });
  assert.deepEqual(pendingLanguages(failed, "auto", "en", true), { ...failed, to: "en" });
  // Clearing empties the pending state alone, so the saved draft behind it is still there at the close.
  assert.deepEqual(clearPending(p), { ...p, source: "", text: "", error: undefined, via: null, stale: false });
  // The state expanded from is untouched by all of it.
  assert.equal(p.text, "Hello");
});

test("translating a pending state again lands only in the state it started from", () => {
  const started = editPending(pendingFromCard({ id: 7, state: "done", source: "Ciao", text: "Hello", via: "local" }), "Buongiorno");
  assert.deepEqual(applyPendingResult(started, started, "Good morning", "provider"), { ...started, text: "Good morning", error: undefined, via: "provider", stale: false });
  // Edited, re-languaged or replaced by another card while the engine answered: the answer is dropped.
  assert.equal(applyPendingResult(editPending(started, "Buonasera"), started, "Good morning", "provider"), null);
  assert.equal(applyPendingResult(pendingLanguages(started, "it", "de"), started, "Good morning", "provider"), null);
  assert.equal(applyPendingResult({ ...started, id: 9 }, started, "Good morning", "provider"), null);
  assert.equal(applyPendingResult(null, started, "Good morning", "provider"), null);
  // A failure lands the same way, and is not left stale for the local models to retry by themselves.
  assert.deepEqual(applyPendingError(started, started, "failed"), { ...started, error: "failed", stale: false });
  assert.equal(applyPendingError(editPending(started, "Buonasera"), started, "failed"), null);
});

test("the expanded card's tool and pending state go only when the panel is not open", () => {
  // Expanding happens while closed and the click then opens: the open panel keeps both, every
  // other status is the close that drops them.
  assert.equal(selectionPanelClears("open"), false);
  for (const status of ["closed", "peek"]) assert.equal(selectionPanelClears(status), true, status);
});
