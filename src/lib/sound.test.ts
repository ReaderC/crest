// The cut a closed settings window makes in a notice's test sound (reopen.ts). Node has no WebAudio: here a context knows which of
// its nodes reach the speakers, and the rest of a node takes anything.

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { playNotice, stopNotices } from "./sound.ts";

const speakers = {};
const heard = new Set<object>();
let state = "";
const anything: unknown = new Proxy(() => anything, { get: () => anything, set: () => true });
class Context {
  currentTime = 0;
  destination = speakers;
  createOscillator = () => anything;
  createGain() {
    const node = { gain: anything, connect: (to: object) => void (to === speakers && heard.add(node)), disconnect: () => void heard.delete(node) };
    return node;
  }
  resume() {
    state = "running";
  }
  suspend() {
    state = "suspended";
  }
}

test("a cut ends the notice sound playing at once, and the next one plays to its end", () => {
  Object.assign(globalThis, { window: globalThis, AudioContext: Context, AudioBuffer: class {} });
  mock.timers.enable({ apis: ["setTimeout"] });
  playNotice("ding"); // done after 650 ms
  assert.equal(heard.size, 1);
  stopNotices();
  assert.equal(heard.size, 0);
  mock.timers.tick(100);
  playNotice("ding");
  mock.timers.tick(600); // the time of the one cut off is up
  assert.deepEqual([heard.size, state], [1, "running"]);
  mock.timers.tick(100);
  assert.deepEqual([heard.size, state], [0, "suspended"]);
});
