// The build's Phosphor transform (vite.config.ts), here so iconset.test.ts can run it on every icon.

/** `code` without the `["<weight>", ...]` entry of a Phosphor defs Map (found by bracket matching), or unchanged when it has none. */
export function dropWeight(code: string, weight: string): string {
  const start = code.search(new RegExp(`\\[\\s*"${weight}",`));
  if (start < 0) return code;
  let depth = 0;
  let quote = "";
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return code.slice(0, start) + code.slice(i + 1).replace(/^\s*,/, "");
  }
  return code;
}

/** A Phosphor defs module without the thin and light drawings, which Crest never draws. */
export const dropThinAndLight = (code: string) => dropWeight(dropWeight(code, "thin"), "light");
