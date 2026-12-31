import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PAGE_MAX_ROWS, pageAfter } from "./panelModel.ts";
import { drawn, inOrder, lastRows, openRows, pageRadios, runSwitch, sameAnswer, type SwitchTarget } from "./quickMemory.ts";
import { btView } from "./quickPages.ts";

test("a quick page opens at the rows it asked for the last time, Wi-Fi at its one size", () => {
  assert.equal(openRows("bluetooth"), 1);
  assert.equal(openRows("mixer"), 1);
  lastRows.bluetooth = 4;
  lastRows.mixer = 3;
  assert.equal(openRows("bluetooth"), 4);
  assert.equal(openRows("mixer"), 3);
  lastRows.wifi = 2;
  assert.equal(openRows("wifi"), PAGE_MAX_ROWS);
});

test("every way into a quick page opens it at openRows, and each page's size is kept for the next open", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.match(read("./window/QuickPanel.tsx"), /quickPage\.set\(\{ page: p, rows: openRows\(p\), extra: 0 \}\)/);
  // The Device batteries widget opens the Bluetooth page.
  assert.match(read("./window/TaskbarWindow.tsx"), /quickPage\.set\(\{ page: "bluetooth", rows: openRows\("bluetooth"\), extra: 0 \}\)/);
  assert.match(read("./panel.ts"), /lastRows\[page\] = rows;/);
});

test("the second click of a double click on what opened a page presses nothing there, and a page keeps its own double clicks (#301)", () => {
  const src = readFileSync(new URL("./window/QuickPanel.tsx", import.meta.url), "utf8");
  const handler = src.match(/onClickCapture=\{(\(e\) => \{.+?\n {8}\})\}/s);
  assert.ok(handler, "the pages' clicks pass QuickPanel first");
  const began = { current: "main" };
  /** Whether a click, the `detail`th in a row, reaches the buttons of that page. */
  const reaches = (shown: string, detail: number) => {
    let through = true;
    new Function("began", "shown", `return ${handler[1]}`)(began, shown)({ detail, stopPropagation: () => (through = false) });
    return through;
  };
  // On the Bluetooth chevron, then on Back.
  assert.deepEqual([reaches("main", 1), reaches("bluetooth", 2), reaches("bluetooth", 3)], [true, false, false]);
  assert.deepEqual([reaches("bluetooth", 1), reaches("main", 2)], [true, false]);
  // An app muted and unmuted; the keyboard, whose clicks count 0.
  assert.deepEqual([reaches("main", 1), reaches("mixer", 1), reaches("mixer", 2), reaches("wifi", 0)], [true, true, true, true]);
});

test("a page opened over the last open's radios takes only one that was on from them, and waits for its own read before it says off or closes", () => {
  // What the Bluetooth page draws, null once it goes back to the main page (QuickPanel).
  const page = (bluetooth: boolean | null, fresh: boolean) => {
    const known = pageRadios({ wifi: true, bluetooth }, fresh);
    return pageAfter("bluetooth", known) && btView(known && known.bluetooth === true, [{ id: "1", name: "Buds", categories: [], connected: true, battery: 80 }], false);
  };
  // The last open's read: on lists at once; off or no radio (its adapter unplugged then) may be over by now.
  assert.equal(page(true, false), "list");
  assert.equal(page(false, false), "loading");
  assert.equal(page(null, false), "loading");
  // This open's own read counts whatever it says, even what the last one said.
  assert.equal(page(true, true), "list");
  assert.equal(page(false, true), "off");
  assert.equal(page(null, true), null);
  // Nothing read yet, or a read that failed.
  assert.equal(pageRadios(null, false), null);
  assert.equal(pageRadios(null, true), null);
});

test("a mixer poll that finds the same apps and volume is the same answer", () => {
  const app = { id: "spotify.exe", name: "Spotify", icon: "data:image/png;base64,AA", level: 0.5, muted: false, media: true };
  const chrome = { ...app, id: "chrome.exe", name: "Google Chrome", media: false };
  assert.equal(sameAnswer([app, chrome], [{ ...app }, { ...chrome }]), true);
  assert.equal(sameAnswer([app, chrome], [chrome, app]), false);
  assert.equal(sameAnswer([app], [{ ...app, level: 0.51 }]), false);
  assert.equal(sameAnswer([app], [{ ...app, muted: true }]), false);
  assert.equal(sameAnswer([app], [{ ...app, media: false }]), false);
  assert.equal(sameAnswer([app], [{ ...app, icon: null }]), false);
  assert.equal(sameAnswer([app], []), false);
  assert.equal(sameAnswer([], []), true);
  assert.equal(sameAnswer({ level: 0.4, muted: false }, { level: 0.4, muted: false }), true);
  assert.equal(sameAnswer({ level: 0.4, muted: false }, { level: 0.4, muted: true }), false);
  assert.equal(sameAnswer(null, { level: 0.4, muted: false }), false);
  assert.equal(sameAnswer([1], { 0: 1 }), false);
});

test("a quick read with nothing new is the same answer, nulls included", () => {
  const quick = { wifi: true, bluetooth: null, dark: false, micMuted: null, nightLight: false, hibernate: true };
  assert.equal(sameAnswer(quick, { ...quick }), true);
  assert.equal(sameAnswer(quick, { ...quick, bluetooth: false }), false);
  assert.equal(sameAnswer(quick, { ...quick, wifi: false }), false);
});

test("a switch draws the state it asks for from the click until the real state is read again", async () => {
  const log: string[] = [];
  let target: SwitchTarget | null = null;
  let finish!: () => void;
  const job = new Promise<void>((done) => (finish = done));
  const run = runSwitch(
    job,
    { kind: "wifi", on: false },
    async () => void log.push(`reload, drawn ${drawn(target, "wifi", true)}`),
    (e) => log.push(`fail ${e}`),
    (busy, next) => {
      target = next;
      log.push(`busy ${busy}`);
    },
  );
  assert.deepEqual(log, ["busy true"]);
  assert.equal(drawn(target, "wifi", true), false);
  // Only the switch that runs: Bluetooth's stays as read.
  assert.equal(drawn(target, "bluetooth", true), true);
  finish();
  await run;
  assert.deepEqual(log, ["busy true", "reload, drawn false", "busy false"]);
  assert.equal(drawn(target, "wifi", true), true);
});

test("a refused switch notes why, reads the real state, then drops the state it asked for", async () => {
  const log: string[] = [];
  let target: SwitchTarget | null = null;
  await runSwitch(
    Promise.reject("denied"),
    { kind: "bluetooth", on: true },
    async () => void log.push("reload"),
    (e) => log.push(`fail ${e}`),
    (busy, next) => {
      target = next;
      log.push(`busy ${busy}`);
    },
  );
  assert.deepEqual(log, ["busy true", "fail denied", "reload", "busy false"]);
  assert.equal(drawn(target, "bluetooth", false), false);
});

test("a switch's reload that a poll overtakes still lands before the state it asked for goes", async () => {
  const answers: ((wifi: boolean) => void)[] = [];
  const shown: boolean[] = [];
  let wifi = true;
  const reads = inOrder(() => new Promise<boolean>((answer) => answers.push(answer)), (next) => void (wifi = next));
  const run = runSwitch(Promise.resolve(), { kind: "wifi", on: false }, reads.load, (e) => assert.fail(String(e)), (_, target) => shown.push(drawn(target, "wifi", wifi)));
  await new Promise(setImmediate);
  // The reload is out, and the poll starts another read before it answers.
  assert.equal(answers.length, 1);
  void reads.load();
  answers[0](false);
  await run;
  assert.deepEqual(shown, [false, false]);
});

test("a read's answers land in the order asked for, and none that was out when the view went", async () => {
  const answers: ((answer: string) => void)[] = [];
  const landed: string[] = [];
  const reads = inOrder(() => new Promise<string>((answer) => answers.push(answer)), (answer) => void landed.push(answer));
  const early = [reads.load(), reads.load()];
  answers[1]("second");
  answers[0]("first");
  await Promise.all(early);
  assert.deepEqual(landed, ["second"]);
  const late = reads.load();
  reads.drop();
  answers[2]("gone");
  await late;
  assert.deepEqual(landed, ["second"]);
  // The view shows again and reads again.
  const again = reads.load();
  answers[3]("back");
  await again;
  assert.deepEqual(landed, ["second", "back"]);
});
