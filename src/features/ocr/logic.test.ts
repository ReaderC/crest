import { test } from "node:test";
import assert from "node:assert/strict";
import { ocrErrorId } from "./logic.ts";

test("an empty read names the engine that actually read", () => {
  assert.equal(ocrErrorId("no-text", "enhanced"), "Kein Text im Bereich erkannt");
  assert.match(ocrErrorId("no-text", "fallback"), /erweiterte Texterkennung ist nicht verfügbar/);
  assert.match(ocrErrorId("no-text", "windows"), /OCR-Sprachpaket/);
  // No engine named (an older backend): Windows' note, as before.
  assert.match(ocrErrorId("no-text"), /OCR-Sprachpaket/);
});

test("no OCR language and a failed read say so", () => {
  assert.equal(ocrErrorId("no-ocr"), "Windows hat keine Texterkennung für deine Sprachen");
  // Both engines out: the enhanced one and the missing pack are both named.
  assert.match(ocrErrorId("no-ocr-fallback"), /erweiterte Texterkennung ist nicht verfügbar, und Windows/);
  assert.equal(ocrErrorId("failed"), "Texterkennung fehlgeschlagen");
  assert.equal(ocrErrorId("anything-else"), "Texterkennung fehlgeschlagen");
});
