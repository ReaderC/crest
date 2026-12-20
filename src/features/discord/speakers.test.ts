import { test } from "node:test";
import assert from "node:assert/strict";
import { speakerView, type SpeakerView, discordEqualizer } from "./speakers.ts";
import type { DiscordMember } from "../../platform/services.ts";

const member = (id: string, speaking: boolean, speakingAt = 0): DiscordMember => ({
  id,
  name: id,
  avatar: `https://cdn.discordapp.com/embed/avatars/${id}.png`,
  speaking,
  speakingAt,
  muted: false,
});

const a = member("a", true, 2), b = member("b", true, 1);
const quiet = (m: DiscordMember) => ({ ...m, speaking: false, speakingAt: 0 });
const view = (members: DiscordMember[], now = 0, previous?: SpeakerView, side = false) =>
  speakerView(previous?.slots ?? [], members, now, 2000, side);
const ids = (v: SpeakerView) => v.slots.map((slot) => slot?.member.id ?? null);

test("pausing one speaker while another speaks keeps their places, even on a new start", () => {
  const both = view([b, a]);
  assert.deepEqual(ids(both), ["a", "b"]);
  const paused = view([quiet(a), b], 10, both);
  assert.deepEqual(ids(paused), ["a", "b"]);
  assert.equal(paused.next, 2010);
  const again = view([a, { ...b, speakingAt: 8 }], 100, paused);
  assert.deepEqual(ids(again), ["a", "b"]);
  assert.equal(again.next, null);
});

test("deadlines are independent and an empty first slot never moves the second avatar", () => {
  const first = view([quiet(a), b], 10, view([a, b]));
  const both = view([quiet(a), quiet(b)], 300, first);
  assert.equal(both.next, 2010);
  const one = view([quiet(a), quiet(b)], 2010, both);
  assert.deepEqual(ids(one), [null, "b"]);
  assert.equal(one.next, 2300);
  assert.deepEqual(ids(view([quiet(a), quiet(b)], 2300, one)), [null, null]);
});

test("a third voice fills only a vacancy, leaving or muting clears a slot immediately", () => {
  const c = member("c", true, 3);
  const more = view([quiet(a), b, c], 50, view([a, b]));
  assert.deepEqual(ids(more), ["a", "b"]);
  assert.equal(more.extra, 1);
  const filled = view([quiet(a), b, c], 2050, more);
  assert.deepEqual(ids(filled), ["c", "b"]);
  assert.equal(filled.extra, 0);
  assert.deepEqual(ids(view([b], 2100, filled)), [null, "b"]);
  assert.deepEqual(ids(view([{ ...b, muted: true }], 2100, filled)), [null, null]);
});

test("the row counts double-digit overflow and the side keeps just one face without a badge", () => {
  const crowd = [a, b, ...Array.from({ length: 12 }, (_, i) => member(String(i), true))];
  assert.equal(view(crowd).extra, 12);
  const side = view(crowd, 0, undefined, true);
  assert.deepEqual(ids(side), ["a"]);
  assert.equal(side.extra, 0);
  const paused = view([quiet(a), b], 5, side, true);
  assert.deepEqual(ids(paused), ["a"]);
  assert.deepEqual(ids(view([quiet(a), b], 2005, paused, true)), ["b"]);
});

test("discordEqualizer turns gray in push-to-talk when idle and green when you speak", () => {
  const otherTalking = [member("2", true)];
  const silent = [member("2", false)];

  // Voice activity stays green.
  assert.deepEqual(discordEqualizer({ speaking: false, pushToTalk: false, members: silent }, false, true), { playing: false, tint: "bg-green" });
  assert.deepEqual(discordEqualizer({ speaking: false, pushToTalk: false, members: otherTalking }, false, true), { playing: true, tint: "bg-green" });

  // Speakers off, including the taskbar widget, always keeps the original green.
  assert.deepEqual(discordEqualizer({ speaking: false, pushToTalk: true, members: otherTalking }, false, false), { playing: true, tint: "bg-green" });

  // Push-to-talk is gray while you are not speaking, and turns green when you speak.
  assert.deepEqual(discordEqualizer({ speaking: false, pushToTalk: true, members: silent }, false, true), { playing: false, tint: "bg-label-3" });
  assert.deepEqual(discordEqualizer({ speaking: false, pushToTalk: true, members: otherTalking }, false, true), { playing: true, tint: "bg-label-3" });
  assert.deepEqual(discordEqualizer({ speaking: true, pushToTalk: true, members: silent }, false, true), { playing: true, tint: "bg-green" });
  assert.deepEqual(discordEqualizer({ speaking: true, pushToTalk: true, members: silent }, true, true), { playing: false, tint: "bg-green" });
});
