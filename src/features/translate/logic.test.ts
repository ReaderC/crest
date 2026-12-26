import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_CHARS, cardMs, cardText, joinLines, linesOf, panelCardAction, panelCardOnHide, plan, providerPrompt, runSelection, sourceOf, targetOf } from "./logic.ts";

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

test("cardMs gives a short text a glance and a long one its scroll, capped at 20 s", () => {
  assert.equal(cardMs("hi"), 4000);
  assert.equal(cardMs("x".repeat(160)), 20000);
  assert.ok(cardMs("x".repeat(80), 40) < cardMs("x".repeat(80), 16));
  // Wide characters are twice a Latin one's width: the same count stays longer, so the scroll finishes.
  assert.ok(cardMs("译".repeat(60)) > cardMs("x".repeat(60)));
});

test("a tool translation cards its end only when started by hand and the tool is away", () => {
  assert.equal(panelCardAction(true, false), "show");
  assert.equal(panelCardAction(true, true), "clear");
  assert.equal(panelCardAction(false, false), "none");
  assert.equal(panelCardAction(false, true), "none");
});

test("an outcome the closing panel barely showed cards on hide, one read in the tool does not", () => {
  assert.equal(panelCardOnHide(0), true);
  assert.equal(panelCardOnHide(3000), true);
  assert.equal(panelCardOnHide(3001), false);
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
