import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROJECT, completeNextTask, migrate, moveTask, nextTask, sortTasks, todoLine, type Task } from "./model.ts";

test("old flat list moves into the default project, order kept", () => {
  const legacy = [
    { id: "a", text: "Newest", done: false, starred: false },
    { id: "b", text: "Older", done: true, starred: true },
    { id: "c", text: "  ", done: false, starred: false },
    "junk",
  ];
  const s = migrate(null, legacy, 1000);
  assert.deepEqual(s.projects, [DEFAULT_PROJECT]);
  assert.equal(s.active, DEFAULT_PROJECT.id);
  assert.deepEqual(s.tasks.map((t) => [t.id, t.projectId, t.done, t.color, t.due, t.alertAt]), [
    ["a", "personal", false, null, null, null],
    ["b", "personal", true, null, null, null],
  ]);
  assert.ok(s.tasks[0].createdAt > s.tasks[1].createdAt);
  assert.deepEqual(migrate(undefined, undefined, 0).tasks, []);
});

test("saved state is repaired", () => {
  const s = migrate(
    { projects: [{ id: "w", name: "Work" }, { bad: 1 }], active: "gone", tasks: [{ id: "x", projectId: "nope", text: "T", color: "pink", due: 50, done: false }] },
    [{ text: "ignored" }],
    0,
  );
  assert.deepEqual(s.projects, [{ id: "w", name: "Work" }]);
  assert.equal(s.active, "w");
  assert.equal(s.tasks.length, 1);
  assert.equal(s.tasks[0].projectId, "w");
  assert.equal(s.tasks[0].color, null);
  assert.equal(s.tasks[0].alertAt, 50); // no saved alertAt → rings at its due time
  assert.equal(migrate({ projects: [], tasks: [] }, null, 0).projects[0].id, DEFAULT_PROJECT.id);
  // A saved null alertAt (already handled) stays null.
  assert.equal(migrate({ projects: [DEFAULT_PROJECT], tasks: [{ text: "T", due: 50, alertAt: null }] }, null, 0).tasks[0].alertAt, null);
});

const tk = (id: string, p: Partial<Task> = {}): Task => ({ id, projectId: "p", text: id, done: false, starred: false, color: null, due: null, alertAt: null, createdAt: 0, doneAt: null, ...p });

test("order: starred, due soonest, newest; done last", () => {
  const list = [
    tk("plain-old", { createdAt: 1 }),
    tk("done-early", { done: true, doneAt: 1 }),
    tk("due-late", { due: 900 }),
    tk("plain-new", { createdAt: 5 }),
    tk("starred", { starred: true }),
    tk("due-soon", { due: 100 }),
    tk("done-late", { done: true, doneAt: 9 }),
  ];
  assert.deepEqual(sortTasks(list).map((t) => t.id), ["starred", "due-soon", "due-late", "plain-new", "plain-old", "done-late", "done-early"]);
  assert.equal(nextTask(list, "p")?.id, "starred");
  assert.equal(nextTask(list, "other"), null);
  assert.equal(nextTask([tk("d", { done: true })], "p"), null);
});

test("the bar's next to-do: the project's first open task and its share done, null without tasks", () => {
  const list = [tk("old", { createdAt: 1 }), tk("star", { starred: true }), tk("done", { done: true, doneAt: 3 }), tk("elsewhere", { projectId: "q" })];
  assert.deepEqual(todoLine(list, "p"), { id: "star", text: "star", done: 1, total: 3 });
  assert.deepEqual(todoLine(list, "q"), { id: "elsewhere", text: "elsewhere", done: 0, total: 1 });
  assert.equal(todoLine(list, "none"), null);
  assert.deepEqual(todoLine([tk("a", { done: true }), tk("b", { done: true })], "p"), { id: "", text: "", done: 2, total: 2 });
});

test("completeNextTask marks the current next open task done and leaves empty or all-done lists unchanged", () => {
  const list = [
    tk("old", { createdAt: 1, alertAt: 500 }),
    tk("star", { starred: true, alertAt: 900 }),
    tk("other", { projectId: "q" }),
  ];
  const after1 = completeNextTask(list, "p", 1234);
  assert.notEqual(after1, list);
  assert.deepEqual(
    after1.find((t) => t.id === "star"),
    tk("star", { starred: true, done: true, doneAt: 1234, alertAt: null }),
  );
  assert.equal(nextTask(after1, "p")?.id, "old");

  const after2 = completeNextTask(after1, "p", 2000);
  assert.equal(nextTask(after2, "p"), null);
  assert.deepEqual(todoLine(after2, "p"), { id: "", text: "", done: 2, total: 2 });

  const after3 = completeNextTask(after2, "p", 3000);
  assert.equal(after3, after2);
});

test("a moved task keeps everything but its project", () => {
  const { tasks } = migrate(null, [{ id: "a", text: "A", starred: true, color: "red", due: 50 }, { id: "b", text: "B", done: true }], 1000);
  // Snoozed: the reminder is later than the due time.
  tasks[0].alertAt = 90;
  const s = { projects: [DEFAULT_PROJECT, { id: "w", name: "Work" }], active: DEFAULT_PROJECT.id, tasks };
  const moved = moveTask(s, "a", "w");
  assert.deepEqual(moved, { ...s, tasks: [{ ...tasks[0], projectId: "w" }, tasks[1]] });
  assert.equal(nextTask(moved.tasks, "w")?.id, "a");
  assert.equal(nextTask(moved.tasks, DEFAULT_PROJECT.id), null);
  assert.deepEqual(moveTask(s, "b", "w").tasks[1], { ...tasks[1], projectId: "w" });
});

test("a move to nowhere changes nothing", () => {
  const s = migrate(null, [{ id: "a", text: "A" }], 1000);
  assert.equal(moveTask(s, "a", DEFAULT_PROJECT.id), s);
  assert.equal(moveTask(s, "a", "gone"), s);
  assert.equal(moveTask(s, "gone", DEFAULT_PROJECT.id), s);
});
