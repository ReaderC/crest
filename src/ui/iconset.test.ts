// The Material icon set (iconset.tsx). It re-exports all of Phosphor and redraws the mapped names, so a name nobody mapped or
// redrew stays Phosphor's under the Material style without any error: these tests are what notices.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { LIGHT, PATHS } from "./material-paths.ts";
import { KEEP_PHOSPHOR, MATERIAL_NAMES, REGULAR } from "./materialNames.ts";
import { dropThinAndLight } from "./phosphorWeights.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");

/** The weights a Phosphor defs module's Map holds, sorted, once the module runs with a stand-in for React. */
function weightsOf(code: string): string {
  const body = code.replace(/^import \* as (\w+) from "react";/m, "const $1 = react;").replace(/^export\s*\{\s*(\w+) as default\s*\};?/m, "return $1;");
  const map: Map<string, unknown> = new Function("react", body)({ createElement: () => null });
  return [...map.keys()].sort().join(",");
}

test("the build's Phosphor transform (vite.config.ts) leaves every icon its bold, duotone, fill and regular drawings, and only those", () => {
  const defs = join(import.meta.dirname, "../../node_modules/@phosphor-icons/react/dist/defs");
  const files = readdirSync(defs).filter((f) => f.endsWith(".es.js"));
  assert.ok(files.length > 1000);
  const wrong = files.map((f) => `${f}: ${weightsOf(dropThinAndLight(readFileSync(join(defs, f), "utf8")))}`).filter((s) => !s.endsWith(": bold,duotone,fill,regular"));
  assert.deepEqual(wrong, []);
  // A "]" or an escaped quote inside a string does not end the entry.
  const sample = `import * as e from "react";
const a = new Map([
  ["bold", e.createElement("path", { d: "M0]" })],
  ["light", e.createElement("path", { d: "]]", t: 'a\\'"]' })],
  ["regular", e.createElement("path", { d: "[" })],
  ["thin", e.createElement("path", { d: \`]\` })]
]);
export { a as default };`;
  assert.equal(weightsOf(dropThinAndLight(sample)), "bold,regular");
});

// The build leaves every Phosphor icon's thin and light drawings out (vite.config.ts), so an icon given either would draw nothing,
// though only in the built app. iconset.tsx and icons.tsx build their own weight maps, which do have them.
test("no Phosphor icon is drawn in the thin or light weight", () => {
  const src = join(import.meta.dirname, "..");
  const own = ["ui/iconset.tsx", "ui/icons.tsx"];
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && !own.includes(f));
  assert.ok(files.length > 100);
  const found = files.flatMap((f) =>
    [...readFileSync(join(src, f), "utf8").matchAll(/\bweight\s*[=:]\s*(\{[^}]*\}|"[^"\n]*"|'[^'\n]*')/g)]
      .filter((m) => /["'`](thin|light)["'`]/.test(m[1]))
      .map((m) => `${f}: ${m[0]}`),
  );
  assert.deepEqual(found, []);
});

test("every name src imports from Phosphor or from iconset is mapped to Material, kept on purpose, or a type", () => {
  const src = join(import.meta.dirname, "..");
  // iconset's own components, such as MaterialSymbol, are not Phosphor names.
  const own = new Set([...read("iconset.tsx").matchAll(/^export (?:function (\w+)|const (\w+) = forwardRef)/gm)].map((m) => m[1] ?? m[2]));
  const loose: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f))) {
    const code = readFileSync(join(src, file), "utf8");
    assert.doesNotMatch(code, /import\s+\*\s+as\s+\w+\s+from\s+["'](@phosphor-icons\/react|[^"']*\/iconset)["']/, `${file}: a namespace import bundles every icon`);
    for (const [, typeOnly, names, from] of code.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
      if (from !== "@phosphor-icons/react" && !/\/iconset$/.test(from)) continue;
      for (const spec of names.split(",").map((s) => s.trim())) {
        const name = spec.split(/\s+as\s+/)[0];
        if (!spec || typeOnly || spec.startsWith("type ") || name in MATERIAL_NAMES || KEEP_PHOSPHOR.includes(name)) continue;
        if (from !== "@phosphor-icons/react" && own.has(name)) continue;
        loose.push(`${name} in ${file}`);
      }
    }
  }
  assert.deepEqual(loose, []);
});

test("no file under src but iconset.tsx imports @phosphor-icons/react, so every icon follows the style", () => {
  const src = join(import.meta.dirname, "..");
  const direct = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f) && join(src, f) !== join(import.meta.dirname, "iconset.tsx"))
    .filter((f) => /(from|import)\s*\(?\s*["']@phosphor-icons\/react["']/.test(readFileSync(join(src, f), "utf8")));
  assert.deepEqual(direct, []);
});

test("every mapped name has its Material outline, and the ones drawn at the regular weight their weight 300 one too", () => {
  for (const [name, material] of Object.entries(MATERIAL_NAMES)) assert.ok(PATHS[material], `${name}: no path for ${material}`);
  for (const name of REGULAR) assert.ok(LIGHT[MATERIAL_NAMES[name]], `${name}: no weight 300 outline`);
});

test("every tool icon and resting widget the bar draws at the regular weight (TaskbarWindow.tsx, Widget.tsx) is in REGULAR, beside the bar's other glyphs at 300", () => {
  const tools = [...read("../features/taskbar/toolInfo.ts").matchAll(/icon: (\w+)[, ]/g)].map((m) => m[1]);
  assert.ok(tools.length > 20);
  assert.deepEqual(tools.filter((name) => !KEEP_PHOSPHOR.includes(name) && !REGULAR.includes(name)), []);
  // The brands' logos stay Phosphor's, so only mapped names count.
  const parts = [...read("../notch/row/partInfo.ts").matchAll(/icon: (\w+)[, ]/g)].map((m) => m[1]);
  assert.ok(parts.length > 20);
  assert.deepEqual(parts.filter((name) => name in MATERIAL_NAMES && !KEEP_PHOSPHOR.includes(name) && !REGULAR.includes(name)), []);
});

test("material-paths.ts opens with Google's copyright and the Apache-2.0 notice that the outlines were changed", () => {
  const head = read("material-paths.ts").split("*/")[0];
  assert.match(head, /^\/\*/);
  assert.match(head, /Copyright \d{4} Google LLC/);
  assert.match(head, /Apache-2\.0/);
  assert.match(head, /modified: outlines drawn from the font/);
});

test("iconset.tsx redraws every mapped name from the Phosphor icon of that name", () => {
  const code = read("iconset.tsx");
  const drawn = new Set([...code.matchAll(/export const (\w+) = material\(Ph(\w+), "(\w+)"(?:, [^)]*)?\);/g)].filter(([, a, b, c]) => a === b && b === c).map((m) => m[1]));
  const alias = new Map([...code.matchAll(/export const (\w+) = (\w+);/g)].map((m) => [m[1], m[2]]));
  // Crest's own icons (icons.tsx) are redrawn by make(), from their own name.
  const own = new Set([...read("icons.tsx").matchAll(/export const (\w+) = make\("(\w+)"/g)].filter(([, a, b]) => a === b).map((m) => m[1]));
  const missing = Object.keys(MATERIAL_NAMES).filter((name) => !drawn.has(name) && !drawn.has(alias.get(name) ?? "") && !own.has(name));
  assert.deepEqual(missing, []);
});

test("Crest's own icons have a Material Symbol too: memory, a board and a rising line", () => {
  const own = [...read("icons.tsx").matchAll(/export const (\w+) = make\(/g)].map((m) => m[1]);
  assert.deepEqual(Object.fromEntries(own.map((name) => [name, MATERIAL_NAMES[name]])), { RamIcon: "memory_alt", GpuIcon: "developer_board", DepotIcon: "trending_up" });
  assert.match(read("icons.tsx"), /return material\(/);
});

test("the lyrics button draws Material's lyrics symbol, since mic_external_on's looping cord reads as a paperclip at 14 px", () => {
  assert.equal(MATERIAL_NAMES.MicrophoneStage, "lyrics");
});

test("the dim brightness sun is a plain sun like the bright one, lighter and without brightness_5's ring that reads as the settings cog", () => {
  // flare is light_mode's rays round a smaller disc. brightness_7, the ring's bright partner, is the settings cog when filled.
  assert.deepEqual({ Sun: MATERIAL_NAMES.Sun, SunDim: MATERIAL_NAMES.SunDim }, { Sun: "light_mode", SunDim: "flare" });
});
