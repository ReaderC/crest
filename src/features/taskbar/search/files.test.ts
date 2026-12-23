import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { FoundFile } from "../../../platform/services.ts";
import { fileHits, latestSearch, pause } from "./files.ts";

const file = (name: string): FoundFile => ({ path: `C:\\x\\${name}`, name, folder: false });
const flush = () => new Promise((r) => setImmediate(r));

/** A search whose answers are given by hand; `asked` lists the texts asked, `got` those answered with how many files each. */
function byHand() {
  mock.timers.enable({ apis: ["setTimeout"] });
  const answer = new Map<string, (found: FoundFile[]) => void>();
  const asked: string[] = [];
  const got: string[] = [];
  const panel = { closed: false };
  const search = latestSearch(
    (q) => {
      asked.push(q);
      return new Promise((r) => answer.set(q, r));
    },
    (q, found) => got.push(`${q}: ${found.length}`),
    () => panel.closed,
  );
  const wait = async (ms: number) => {
    mock.timers.tick(ms);
    await flush();
  };
  return { search, wait, asked, got, panel, answer: (q: string) => (answer.get(q)?.([file(`${q}.txt`)]), flush()) };
}

test("only the last text is asked, once the typing pauses", async (t) => {
  t.after(() => mock.timers.reset());
  const { search, wait, asked, got, answer } = byHand();
  search("ho");
  await wait(249);
  search("hol");
  await wait(119);
  assert.deepEqual(asked, []);
  await wait(1);
  await answer("hol");
  assert.deepEqual(asked, ["hol"]);
  assert.deepEqual(got, ["hol: 1"]);
});

test("a text Windows answers in seconds waits longer for the next key", () => {
  for (const q of ["holiday", "my cat", "2025 report", "win32", "文档", "2025年"]) assert.equal(pause(q), 120, q);
  for (const q of ["ho", "my ho", "cv 2025", "mp4"]) assert.equal(pause(q), 250, q);
  for (const q of ["h", "a b", "2025", "7z", "12*8.5"]) assert.equal(pause(q), 400, q);
});

test("a search waits for the one before it, and only the newest of those waiting is asked", async (t) => {
  t.after(() => mock.timers.reset());
  const { search, wait, asked, got, answer } = byHand();
  search("rep");
  await wait(120);
  search("repo");
  await wait(120);
  search("repor");
  await wait(120);
  assert.deepEqual(asked, ["rep"]);
  await answer("rep");
  assert.deepEqual(asked, ["rep", "repor"]);
  await answer("repor");
  assert.deepEqual(got, ["repor: 1"]);
});

test("a search that takes seconds holds up the next one for 400 ms at most", async (t) => {
  t.after(() => mock.timers.reset());
  const { search, wait, asked, got, answer } = byHand();
  search("rep");
  await wait(120);
  search("report");
  await wait(399);
  assert.deepEqual(asked, ["rep"]);
  await wait(1);
  assert.deepEqual(asked, ["rep", "report"]);
  await answer("report");
  // The older answer comes last, and is dropped.
  await answer("rep");
  assert.deepEqual(got, ["report: 1"]);
});

test("a search that fails empties the files and holds up nothing", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  const got: [string, number][] = [];
  const find = (q: string) => (q === "bad" ? Promise.reject(new Error("no index")) : Promise.resolve([file(q)]));
  const search = latestSearch(find, (q, found) => got.push([q, found.length]), () => false);
  for (const q of ["bad", "good"]) {
    search(q);
    mock.timers.tick(120);
    await flush();
  }
  assert.deepEqual(got, [["bad", 0], ["good", 1]]);
});

test("no text asks nothing and empties the files at once", async (t) => {
  t.after(() => mock.timers.reset());
  const { search, wait, asked, got } = byHand();
  search("report");
  await wait(50);
  search("  ");
  assert.deepEqual(got, ["  : 0"]);
  await wait(1000);
  assert.deepEqual(asked, []);
});

test("a text still waiting as the panel closes is never asked, on its pause or behind another search", async (t) => {
  t.after(() => mock.timers.reset());
  const { search, wait, asked, got, panel, answer } = byHand();
  search("rep");
  await wait(120);
  search("report");
  await wait(120);
  panel.closed = true;
  await answer("rep");
  search("r");
  await wait(1000);
  assert.deepEqual(asked, ["rep"]);
  assert.deepEqual(got, []);
});

test("a text dropped as the panel closed is asked once it is given again; one asked already is not", async (t) => {
  t.after(() => mock.timers.reset());
  const { search, wait, asked, got, panel, answer } = byHand();
  search("report");
  panel.closed = true;
  await wait(1000);
  assert.deepEqual(asked, []);
  panel.closed = false;
  search("report");
  await wait(120);
  assert.deepEqual(asked, ["report"]);
  // Opened again while it runs, and once it was answered: its rows are kept, not asked for a second time.
  search("report");
  await answer("report");
  search("report");
  await wait(1000);
  assert.deepEqual(asked, ["report"]);
  assert.deepEqual(got, ["report: 1"]);
});

test("names starting with the text come first; Enter opens a file, Ctrl+Enter shows it in its folder", () => {
  const hits = fileHits([file("my holiday.jpg"), file("holiday.mp4")], "holiday");
  assert.deepEqual(hits.map((h) => h.title), ["holiday.mp4", "my holiday.jpg"]);
  assert.equal(hits[0]?.subtitle, "C:\\x");
  assert.deepEqual(hits[0]?.action, { do: "file", path: "C:\\x\\holiday.mp4" });
  assert.deepEqual(hits[0]?.alt, { do: "reveal", path: "C:\\x\\holiday.mp4" });
});
