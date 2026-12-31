import { test } from "node:test";
import assert from "node:assert/strict";
import { cardLineFraction, cardLineStartFraction, freezeCardLine, resumeCardLine, tailCardLine, type CardLineSegment } from "./cardLine.ts";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 1e-9, `${a} is not near ${b}`);
const monotonic = (segment: CardLineSegment, spanMs: number) => {
  let last = Number.POSITIVE_INFINITY;
  for (let at = 0; at <= spanMs; at += 37) {
    const fraction = cardLineFraction(segment, at);
    assert.ok(fraction <= last + 1e-9, `fraction rose at ${at} ms`);
    last = fraction;
  }
};

test("hovering during the scroll freezes the line, and the tail counts that fraction down", () => {
  const life: CardLineSegment = { fraction: 1, durationMs: 20_000, warningMs: 2000 };
  const frozen = freezeCardLine(life, 5000);
  assert.equal(cardLineFraction(frozen, 0), 1);
  assert.equal(cardLineFraction(frozen, 60_000), 1); // the scroll runs on, the line stands
  const tail = tailCardLine(frozen, 15_000, 4000);
  assert.equal(cardLineFraction(tail, 0), 1);
  near(cardLineFraction(tail, 1000), 0.75);
  near(cardLineFraction(tail, 3000), 0.25);
  assert.equal(cardLineFraction(tail, 4000), 0);
  monotonic(tail, 4000);
});

test("hovering in the closing stretch does not send the line back to full for the tail", () => {
  const life: CardLineSegment = { fraction: 1, durationMs: 20_000, warningMs: 2000 };
  near(cardLineFraction(life, 19_000), 0.5); // already shrinking when the pointer arrives
  const frozen = freezeCardLine(life, 19_000);
  near(cardLineFraction(frozen, 1000), 0.5);
  const tail = tailCardLine(frozen, 1000, 4000);
  near(cardLineFraction(tail, 0), 0.5); // not full again
  near(cardLineFraction(tail, 2000), 0.25);
  assert.equal(cardLineFraction(tail, 4000), 0);
  monotonic(tail, 4000);
});

test("hovering and leaving during the tail replace no segment, so the line only moves one way", () => {
  const tail = tailCardLine(freezeCardLine({ fraction: 1, durationMs: 20_000, warningMs: 2000 }, 19_000), 1000, 4000);
  // The component keeps this one segment through hover and leave alike; sampled across both, the
  // fraction at any later moment is below every earlier one and reaches nothing at the tail's end.
  let last = cardLineFraction(tail, 0);
  for (const at of [500, 1000, 1500, 2500, 3999]) {
    const fraction = cardLineFraction(tail, at);
    assert.ok(fraction < last, `fraction did not fall at ${at} ms`);
    last = fraction;
  }
  assert.equal(cardLineFraction(tail, 4000), 0);
});

test("leaving before the scroll ends resumes the same fraction over what is left", () => {
  const frozen = freezeCardLine({ fraction: 1, durationMs: 20_000, warningMs: 2000 }, 5000);
  const resumed = resumeCardLine(frozen, 10_000, 5000);
  assert.equal(cardLineFraction(resumed, 0), 1);
  assert.equal(cardLineFraction(resumed, 3000), 1); // held whole until the warning stretch
  near(cardLineFraction(resumed, 4000), 0.5);
  assert.equal(cardLineFraction(resumed, 5000), 0);
  monotonic(resumed, 5000);
});

test("a short text with no scroll is held whole under the pointer and resumes after it", () => {
  const life: CardLineSegment = { fraction: cardLineStartFraction(4000, 0), durationMs: 4000, warningMs: 2000 };
  const frozen = freezeCardLine(life, 1000);
  assert.equal(cardLineFraction(frozen, 30_000), 1);
  const resumed = resumeCardLine(frozen, 30_000, 3000);
  assert.equal(cardLineFraction(resumed, 1000), 1);
  near(cardLineFraction(resumed, 2000), 0.5);
  assert.equal(cardLineFraction(resumed, 3000), 0);
});

test("a mount partway through a life starts from the fraction that life had reached", () => {
  assert.equal(cardLineStartFraction(20_000, 0), 1);
  assert.equal(cardLineStartFraction(20_000, 18_000), 1);
  near(cardLineStartFraction(20_000, 19_000), 0.5);
  assert.equal(cardLineStartFraction(20_000, 20_000), 0);
  assert.equal(cardLineStartFraction(4000, 3000), 0.5);
});
