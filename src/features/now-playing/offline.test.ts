import { test } from "node:test";
import assert from "node:assert/strict";
import { afterWorkerTimeout, detectLanguage, lacksPair, lostPair, modelCode, pairsFor, targetOf, translationKey, translationLrc } from "./offline.ts";

test("models go through English unless one side is English", () => {
  assert.deepEqual(pairsFor("ja", "it"), [["ja", "en"], ["en", "it"]]);
  assert.deepEqual(pairsFor("ja", "en"), [["ja", "en"]]);
  assert.deepEqual(pairsFor("en", "it"), [["en", "it"]]);
  assert.deepEqual(pairsFor("fa", "en"), [["fa", "en"]]);
  assert.deepEqual(pairsFor("en", "fa"), [["en", "fa"]]);
  assert.deepEqual(pairsFor("fa", "de"), [["fa", "en"], ["en", "de"]]);
  assert.deepEqual(pairsFor("it", "it"), []);
  assert.equal(modelCode("pt-BR"), "pt");
  assert.equal(modelCode("zh-CN"), "zh");
  // The picked language, else Crest's own.
  assert.equal(targetOf("ja", "it"), "ja");
  assert.equal(targetOf("", "pt-BR"), "pt");
  assert.equal(targetOf("xx", "it"), "it");
});

test("a song's language from its script or its common words", () => {
  assert.equal(detectLanguage(["沈むように溶けてゆくように", "二人だけの空が広がる夜に"]), "ja");
  assert.equal(detectLanguage(["너를 사랑해", "오늘 밤에 baby"]), "ko");
  assert.equal(detectLanguage(["我们的爱情", "在夜里慢慢消失"]), "zh");
  assert.equal(detectLanguage(["Я тебя люблю", "и ты меня"]), "ru");
  assert.equal(detectLanguage(["سلام، حالت چطوره؟", "این یک متن فارسی است"]), "fa");
  assert.equal(detectLanguage(["من در تهران هستم"]), "fa");
  // Arabic must not be misdetected as Persian.
  assert.equal(detectLanguage(["مرحبا كيف حالك اليوم؟"]), null);
  assert.equal(detectLanguage(["السلام عليكم ورحمة الله وبركاته"]), null);
  assert.equal(detectLanguage(["سلام"]), null);
  assert.equal(detectLanguage(["I keep on fallin' in and out", "Of love with you", "I never loved someone the way that I love you", "you make me feel"]), "en");
  assert.equal(detectLanguage(["Yo no sé qué me pasa", "cuando estoy contigo", "te quiero con todo mi amor", "y no puedo vivir sin ti"]), "es");
  assert.equal(detectLanguage(["Je ne sais pas pourquoi", "tu es dans mon cœur", "et c'est pour toi que je chante", "les jours passent"]), "fr");
  // Too little to tell.
  assert.equal(detectLanguage(["Oh oh", "yeah"]), null);
  assert.equal(detectLanguage([""]), null);
});

test("translations as LRC on the lines' stamps", () => {
  const lines = [{ time: 1.43, text: "夜に" }, { time: 65.2, text: "" }, { time: 70, text: "駆ける" }];
  assert.equal(translationLrc(lines, ["At night", null, "Run"]), "[00:01.43]At night\n[01:10.00]Run\n");
  assert.equal(translationLrc(lines, [null, null, null]), null);
});

test("a corrected text gets a translation of its own, and lyrics from a source keep the key they had (#255)", () => {
  assert.notEqual(translationKey("en", "s", "First"), translationKey("en", "s", "Frist"));
  assert.equal(translationKey("en", "s"), "offline:en\ns");
});

test("the notch's translator closes only when a pair it loaded was removed", () => {
  // A download in the settings window must not end a translation running in the notch.
  assert.equal(lostPair(new Set(["ja-en"]), [["ja-en", 1, false], ["en-it", 1, false]]), false);
  assert.equal(lostPair(new Set(["ja-en", "en-it"]), [["ja-en", 1, false]]), true);
  assert.equal(lostPair(new Set<string>(), []), false);
});

test("the translator starts afresh only for a song that needs a pair it lacks", () => {
  // The next song in a language already loaded keeps the worker, the engine and the models.
  assert.equal(lacksPair(new Set(["ja-en", "en-it"]), [["ja", "en"], ["en", "it"]]), false);
  assert.equal(lacksPair(new Set(["ja-en", "en-it"]), [["en", "it"]]), false);
  // Another language: a new worker with only that song's models, so they don't pile up while it lives.
  assert.equal(lacksPair(new Set(["ja-en", "en-it"]), [["ko", "en"], ["en", "it"]]), true);
  assert.equal(lacksPair(new Set<string>(), [["en", "it"]]), true);
});

test("a stuck worker times out only its head task; the queue behind it is reposted once", () => {
  const head = { id: 1, retries: 0 }, queued = { id: 2, retries: 0 }, reposted = { id: 3, retries: 1 };
  assert.deepEqual(afterWorkerTimeout([head, queued, reposted]), { timedOut: head, repost: [queued], drop: [reposted] });
  assert.deepEqual(afterWorkerTimeout([head]), { timedOut: head, repost: [], drop: [] });
  assert.deepEqual(afterWorkerTimeout([]), { timedOut: null, repost: [], drop: [] });
});
