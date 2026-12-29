import { test } from "node:test";
import assert from "node:assert/strict";
import en from "../../i18n/en.json" with { type: "json" };
import { NEWS, seenAfter, shownNews, unseenNews } from "./news.ts";

const news = { display: ["Augen", "Abstand"], taskbar: ["Maustasten"], "taskbar-widgets": ["Zeitfortschritt"] };

test("a page shows what is new on it until it is left, and leaves the others' dots alone", () => {
  assert.deepEqual(unseenNews(news, null), news);
  const { display, taskbar, ...widgets } = news;
  const seen = seenAfter(news, null, { taskbar });
  assert.deepEqual(unseenNews(news, seen), { display, ...widgets });
  const all = seenAfter(news, seenAfter(news, seen, { display }), widgets);
  assert.deepEqual(unseenNews(news, all), {});
});

test("a row added by a later version is new by itself, and one no longer listed is forgotten", () => {
  const seen = seenAfter(news, null, { display: news.display });
  const later = { display: ["Augen", "Farbe"] };
  assert.deepEqual(unseenNews(later, seen), { display: ["Farbe"] });
  assert.deepEqual(seenAfter(later, seen, later), ["display/Augen", "display/Farbe"]);
});

test("a page whose only news is switched off has no dot, and leaving it is not having seen it", () => {
  const off = shownNews(false, false);
  assert.deepEqual(Object.keys(NEWS).filter((page) => !(page in unseenNews(off, null))), ["notices", "accounts"]);
  const seen = seenAfter(NEWS, seenAfter(NEWS, null, { notices: off.notices }), { accounts: off.accounts });
  assert.deepEqual(unseenNews(shownNews(true, true), seen), NEWS);
});

test("every row named is a text of the interface", () => {
  for (const [page, labels = []] of Object.entries(NEWS)) for (const label of labels) assert.ok(label in en, `${page}: ${label}`);
});
