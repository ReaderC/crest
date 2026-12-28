import { test } from "node:test";
import assert from "node:assert/strict";
import { DISCORD_SPEAKERS_WIDTH, DISCORD_WIDTH, discordEqualizer, discordPartWidth, speakerView, type SpeakerView } from "./speakers.ts";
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
  speakerView(previous?.slots ?? [], members, now, 2000, side, previous?.extras ?? []);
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

test("overflow badge holds each extra speaker for two seconds and clears when they mute, leave or take a slot", () => {
  const c = member("c", true, 3), d = member("d", true, 4);
  const crowd = view([a, b, c, d], 0, view([a, b]));
  assert.equal(crowd.extra, 2);
  assert.equal(crowd.next, null);
  // Pausing c keeps +2 for two seconds and schedules its expiry.
  const pausedC = view([a, b, quiet(c), d], 100, crowd);
  assert.equal(pausedC.extra, 2);
  assert.equal(pausedC.next, 2100);
  // Pausing d later gets its own deadline.
  const pausedBoth = view([a, b, quiet(c), quiet(d)], 400, pausedC);
  assert.equal(pausedBoth.extra, 2);
  assert.equal(pausedBoth.next, 2100);
  // At 2100 c expires while d stays held until 2400.
  const oneLeft = view([a, b, quiet(c), quiet(d)], 2100, pausedBoth);
  assert.equal(oneLeft.extra, 1);
  assert.equal(oneLeft.next, 2400);
  // Resuming speech clears d's deadline.
  const resumed = view([a, b, quiet(c), d], 2200, oneLeft);
  assert.equal(resumed.extra, 1);
  assert.equal(resumed.next, null);
  // Muting or leaving clears an extra immediately.
  const muted = view([a, b, { ...d, muted: true }], 2300, resumed);
  assert.equal(muted.extra, 0);
  assert.equal(muted.next, null);
  // Moving into an open face slot drops the speaker from the badge without double-counting.
  const waiting = view([quiet(a), b, c], 50, view([a, b]));
  assert.equal(waiting.extra, 1);
  const promoted = view([quiet(a), b, c], 2050, waiting);
  assert.deepEqual(ids(promoted), ["c", "b"]);
  assert.equal(promoted.extra, 0);
});

test("the badge counts only while both faces are taken: a quiet extra goes as a place empties", () => {
  const c = member("c", true, 1500);
  const talked = view([quiet(a), b, c], 1500, view([quiet(a), b], 1000, view([a, b])));
  const held = view([quiet(a), b, quiet(c)], 2500, talked);
  assert.equal(held.extra, 1);
  const freed = view([quiet(a), b, quiet(c)], 3000, held);
  assert.deepEqual(ids(freed), [null, "b"]);
  assert.equal(freed.extra, 0);
});

test("discordPartWidth reserves two faces and measures the badge on eights", () => {
  const seen: string[] = [];
  const measure = (text: string) => {
    seen.push(text);
    return text.length * 7;
  };
  // Speakers off keeps the original 40 px server-icon width (4 px gap).
  assert.equal(discordPartWidth(false, view([a, b, member("c", true, 3)]), measure), DISCORD_WIDTH);
  // Speakers on keeps 68 px for 0, 1 (either slot) or 2 faces so nothing jumps.
  assert.equal(discordPartWidth(true, view([]), measure), DISCORD_SPEAKERS_WIDTH);
  assert.equal(discordPartWidth(true, view([a]), measure), DISCORD_SPEAKERS_WIDTH);
  const secondOnly = view([quiet(a), quiet(b)], 2010, view([quiet(a), quiet(b)], 300, view([quiet(a), b], 10, view([a, b]))));
  assert.deepEqual(ids(secondOnly), [null, "b"]);
  assert.equal(discordPartWidth(true, secondOnly, measure), DISCORD_SPEAKERS_WIDTH);
  assert.equal(discordPartWidth(true, view([a, b]), measure), DISCORD_SPEAKERS_WIDTH);
  assert.deepEqual(seen, []);
  // Extra speakers add only the gap, pill padding and badge width measured on eights.
  assert.equal(discordPartWidth(true, view([a, b, member("c", true, 3)]), measure), DISCORD_SPEAKERS_WIDTH + 4 + "+8".length * 7 + 8);
  assert.equal(
    discordPartWidth(true, view([a, b, ...Array.from({ length: 10 }, (_, i) => member(String(i), true))]), measure),
    DISCORD_SPEAKERS_WIDTH + 4 + "+88".length * 7 + 8,
  );
  assert.deepEqual(seen, ["+8", "+88"]);
});
