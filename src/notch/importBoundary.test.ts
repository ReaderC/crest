import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The files `file` imports at load: relative static imports and re-exports, not `import type` and not import(). */
function staticImports(file: string): string[] {
  const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*(import|export)\s+(?!type\s)(?:[^;"']*?\sfrom\s+)?["'](\.[^"']+)["']/gm)) {
    const base = resolve(dirname(file), m[2]);
    const hit = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((p) => existsSync(p) && statSync(p).isFile());
    if (hit) out.push(hit);
  }
  return out;
}

/** Every file `entries` load, under src. */
function reach(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    stack.push(...staticImports(f));
  }
  return new Set([...seen].map((f) => relative(src, f).replaceAll("\\", "/")));
}

/** The one tool view the bar and the closed row's parts load by themselves: the Discord part draws its server icon (GuildIcon). */
const ALLOWED_VIEWS = ["features/discord/DiscordView.tsx"];

test("the bar and the closed row's parts never load the notch's tool registry or the other tools' views", () => {
  const parts = join(src, "notch", "row", "parts");
  const entries = [join(src, "features", "taskbar", "window", "main.tsx"), ...readdirSync(parts).filter((f) => /\.tsx?$/.test(f) && !f.includes(".test.")).map((f) => join(parts, f))];
  const files = reach(entries);
  // The walk itself works: the bar's window and the rings are in it.
  assert.ok(files.has("features/taskbar/window/TaskbarWindow.tsx") && files.has("notch/row/parts/Rings.tsx"));
  assert.equal(files.has("notch/tabs.ts"), false, "notch/tabs.ts");
  const views = [...files].filter((f) => /View\.tsx$/.test(f) && !ALLOWED_VIEWS.includes(f));
  assert.deepEqual(views, []);
});

test("the tool registry loads every built-in view on demand, so a window that lists the tools does not get their code", () => {
  const files = reach([join(src, "notch", "tabs.ts")]);
  // The plugins' frame, which a plugin's tab is built around as it is installed (plugins/tabs.tsx).
  assert.deepEqual([...files].filter((f) => /View\.tsx$/.test(f) && f !== "features/plugins/PluginView.tsx"), []);
});
