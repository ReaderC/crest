import { test } from "node:test";
import assert from "node:assert/strict";
import { aiKey, detectAi, fetchIcons, iconsAhead, launcherCell, mergeApps, moveFavorite, normalizeFavorites, normalizeIconSize, searchApps, toggleFavorite, withRedrawn, type AppIcons, type LauncherApp } from "./apps.ts";

const start = (name: string, id = `shell:AppsFolder\\${name}`): LauncherApp => ({ id, name, source: "start" });
const path = (name: string, id: string): LauncherApp => ({ id, name, source: "apppaths" });

test("a few initials find an app after the names that contain the text", () => {
  const apps = [start("Notepad"), start("Visio"), start("Visual Studio Code")];
  assert.equal(searchApps(apps, "vsc")[0]?.name, "Visual Studio Code");
  assert.deepEqual(searchApps(apps, "vis").map((a) => a.name), ["Visio", "Visual Studio Code"]);
  assert.deepEqual(searchApps(apps, "xyz"), []);
});

test("ai detection by name", () => {
  for (const n of ["Claude", "ChatGPT", "Copilot", "Microsoft Copilot", "Cursor", "Codex", "Perplexity", "Gemini", "Windsurf", "LM Studio", "Ollama", "Jan"]) assert.ok(aiKey({ name: n }), n);
  for (const n of ["Uninstall Claude", "Cursor Help", "Notepad", "January Planner", "GitHub Copilot Chat Extension", "Visual Studio Code"]) assert.equal(aiKey({ name: n }), null, n);
  assert.equal(aiKey({ name: "Microsoft Copilot" }), "copilot");
  assert.equal(aiKey({ name: "  claude  " }), "claude");
});

test("merge keeps start entries and adds AI apps only found in App Paths", () => {
  const list = mergeApps([
    start("Notepad"),
    start("Uninstall Cursor"),
    start("Claude"),
    path("Claude", "C:\\Claude\\claude.exe"),
    path("Cursor", "C:\\Cursor\\cursor.exe"),
    path("Excel", "C:\\Office\\excel.exe"),
    start(" "),
    start("Notepad"),
  ]);
  assert.deepEqual(
    list.map((a) => [a.name, a.source]),
    [
      ["Claude", "start"],
      ["Cursor", "apppaths"],
      ["Notepad", "start"],
    ],
  );
});

test("clutter is told by its position, accents do not matter in search", () => {
  const list = mergeApps([start("Help Scout"), start("Uninstall Foo"), start("Foo Readme"), start("Café Timer")]);
  assert.deepEqual(list.map((a) => a.name), ["Café Timer", "Help Scout"]);
  assert.deepEqual(searchApps(list, "cafe").map((a) => a.name), ["Café Timer"]);
});

test("detect one entry per app", () => {
  const apps = mergeApps([start("ChatGPT"), start("ChatGPT Classic", "x"), start("Gemini"), start("Paint")]);
  assert.deepEqual(detectAi(apps).map((a) => a.name), ["ChatGPT", "Gemini"]);
});

test("search ranks AI apps and name starts first", () => {
  const apps = [start("Paint"), start("Paint 3D"), start("Snipping Tool"), start("Perplexity"), start("Claude")];
  assert.deepEqual(searchApps(apps, "").map((a) => a.name), ["Perplexity", "Claude", "Paint", "Paint 3D", "Snipping Tool"]);
  assert.deepEqual(searchApps(apps, "pai").map((a) => a.name), ["Paint", "Paint 3D"]);
  assert.deepEqual(searchApps(apps, "3d paint").map((a) => a.name), ["Paint 3D"]);
  assert.deepEqual(searchApps(apps, "t", 2).map((a) => a.name), ["Perplexity", "Paint"]);
});

test("saved favourites are repaired", () => {
  assert.equal(normalizeFavorites(undefined), null);
  assert.equal(normalizeFavorites("x"), null);
  assert.deepEqual(normalizeFavorites([]), []);
  assert.deepEqual(
    normalizeFavorites([{ id: "a", name: "A", extra: 1 }, null, { id: 3, name: "B" }, { id: "a", name: "A again" }, { id: "", name: "C" }, { id: "d", name: "D" }]),
    [
      { id: "a", name: "A" },
      { id: "d", name: "D" },
    ],
  );
});

test("move favourite", () => {
  const favs = ["a", "b", "c"].map((id) => ({ id, name: id }));
  const ids = (f: { id: string }[]) => f.map((x) => x.id).join("");
  assert.equal(ids(moveFavorite(favs, 0, 1)), "bac");
  assert.equal(ids(moveFavorite(favs, 2, -1)), "acb");
  assert.equal(ids(moveFavorite(favs, 0, -1)), "abc");
  assert.equal(ids(moveFavorite(favs, 2, 1)), "abc");
  assert.equal(ids(moveFavorite(favs, 5, -1)), "abc");
  assert.equal(ids(favs), "abc");
});

test("toggle favourite", () => {
  const a = start("Claude"), b = start("Cursor");
  let favs = toggleFavorite([], a);
  favs = toggleFavorite(favs, b);
  assert.deepEqual(favs.map((f) => f.name), ["Claude", "Cursor"]);
  assert.deepEqual(toggleFavorite(favs, a).map((f) => f.name), ["Cursor"]);
});

test("the Launcher's cells follow the icon size, and without the names are a square around the icon (#87, #150)", () => {
  // Medium with names is the Launcher as it was.
  assert.deepEqual(launcherCell("medium", true), { icon: 32, width: 76 });
  assert.deepEqual(launcherCell("small", true), { icon: 24, width: 68 });
  assert.deepEqual(launcherCell("large", true), { icon: 44, width: 88 });
  assert.deepEqual(launcherCell("small", false), { icon: 24, width: 40 });
  assert.deepEqual(launcherCell("medium", false), { icon: 32, width: 48 });
  assert.deepEqual(launcherCell("large", false), { icon: 44, width: 60 });
  assert.equal(normalizeIconSize("large"), "large");
  for (const bad of [undefined, "huge", 3]) assert.equal(normalizeIconSize(bad), "medium");
});

const icons = (ids: string[]): AppIcons => Object.fromEntries(ids.map((id) => [id, `png ${id}`]));

test("the icons at hand come in one answer, and the others in groups that do not wait for each other", async () => {
  const ids = Array.from({ length: 16 }, (_, i) => `a${i}`);
  const asked: [string[], boolean][] = [];
  const shown: string[][] = [];
  const ends: (() => void)[] = [];
  const all = fetchIcons(
    ids,
    (group, atHand) => {
      asked.push([group, atHand]);
      return atHand ? Promise.resolve(icons(ids.slice(0, 3))) : new Promise((done) => ends.push(() => done(icons(group))));
    },
    (got) => shown.push(Object.keys(got)),
  );
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(asked, [[ids, true], [ids.slice(3, 9), false], [ids.slice(9, 15), false], [ids.slice(15), false]]);
  assert.deepEqual(shown, [ids.slice(0, 3)]);
  // The first group is the slowest.
  ends[2]();
  ends[1]();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(shown.slice(1), [ids.slice(15), ids.slice(9, 15)]);
  ends[0]();
  await all;
  assert.deepEqual(shown.flat().sort(), [...ids].sort());
});

test("the bar's own pins do not wait for the Start list with its entries", async () => {
  const entry = (n: number) => `shell:AppsFolder\\App${n}`;
  const own = ["C:\\Tools\\tool.exe", "crest-pin:0123456789abcdef"];
  const ids = [entry(1), own[0], entry(2), own[1], entry(3)];
  let listRead = () => {};
  const list = new Promise<void>((done) => (listRead = done));
  const shown: string[] = [];
  const ask = async (group: string[], atHand: boolean) => {
    if (atHand) return {};
    // As Rust does: one entry in a group and all of it waits.
    if (group.some((id) => id.startsWith("shell:"))) await list;
    return icons(group);
  };
  const all = fetchIcons(ids, ask, (got) => shown.push(...Object.keys(got)));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(shown, own);
  listRead();
  await all;
  assert.deepEqual(shown.slice(2), [entry(1), entry(2), entry(3)]);
});

test("with every icon at hand Rust is asked once, and with none nothing is shown for it", async () => {
  let calls = 0;
  const shown: AppIcons[] = [];
  await fetchIcons(["a", "b"], async (ids) => (calls++, icons(ids)), (got) => shown.push(got));
  assert.equal(calls, 1);
  assert.deepEqual(shown, [icons(["a", "b"])]);
  shown.length = 0;
  await fetchIcons(["a"], async (ids, atHand) => (atHand ? {} : icons(ids)), (got) => shown.push(got));
  assert.deepEqual(shown, [icons(["a"])]);
});

test("a group that fails is told once the others are shown", async () => {
  const shown: string[] = [];
  const ids = Array.from({ length: 12 }, (_, i) => `a${i}`);
  const ask = async (group: string[], atHand: boolean) => {
    if (atHand) return {};
    if (group.includes("a0")) throw new Error("empty");
    return icons(group);
  };
  await assert.rejects(fetchIcons(ids, ask, (got) => shown.push(...Object.keys(got))), /empty/);
  assert.deepEqual(shown, ids.slice(6));
});

test("a page's first draw has the icons at hand, and waits for them only briefly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: AppIcons[] = [];
  const show = (got: AppIcons) => void shown.push(got);
  // The clock stands still, so neither an answer nor a failure waits for it.
  await iconsAhead(["a"], async (ids, atHand) => (assert.ok(atHand), icons(ids)), show);
  await iconsAhead(["a"], () => Promise.reject(new Error("no")), show);
  assert.deepEqual(shown, [icons(["a"])]);
  // An answer that comes late holds nothing back, and still shows.
  let answer = (_: AppIcons) => {};
  const drawn = iconsAhead(["b"], () => new Promise((done) => (answer = done)), show);
  t.mock.timers.tick(100);
  await drawn;
  assert.equal(shown.length, 1);
  answer(icons(["b"]));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(shown[1], icons(["b"]));
});

test("a redrawn icon takes the old one's place, and one gone leaves", () => {
  const next = withRedrawn({ a: "old", b: "b", c: "c", none: null }, { a: "new", c: null });
  assert.deepEqual(next, { a: "new", b: "b", none: null });
});
