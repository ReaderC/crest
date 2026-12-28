// Translated from BrimDeck (Apache-2.0, github.com/MoFeng2223/BrimDeck), src/BrimDeck.Core/PanelThemes.cs, PanelThemes.Build.cs,
// PanelThemes.Derive.cs and Themes/*.json (the palettes of One Dark Pro, GitHub, Dracula and Night Owl, all MIT, see docs/themes.md).

import { BLACK, WHITE, contrast, contrastScore, ensureContrast, formatColor, isDark, luminance, mix, over, parseColor, toHex, withAlpha, type ContrastNeed, type Rgba } from "./color.ts";
import type { Design } from "../../design/design.ts";

/**
 * Panel themes. A theme names a few colours (THEME_KEYS); the rest of Crest's tokens follow from
 * them. Readability never depends on the theme: every colour with a minimum is held to it on the
 * backgrounds it is drawn on, and a colour that misses is moved along its own hue just far enough.
 */
export const THEME_KEYS = ["background", "foreground", "secondary", "tertiary", "accent", "link", "warning", "critical", "success", "elevated"] as const;
export type ThemeKey = (typeof THEME_KEYS)[number];
/** The colours the settings editor offers. */
export const EDITOR_KEYS = ["background", "foreground", "accent", "warning", "critical"] as const satisfies readonly ThemeKey[];
/** The editor's colours in a style: Material's scheme takes only the accent as its seed and the background's side, and works out the rest. */
export const editorKeys = (design: Design): readonly (typeof EDITOR_KEYS)[number][] => (design === "material" ? ["accent", "background"] : EDITOR_KEYS);

export interface ThemeFile {
  format: 1;
  id: string;
  name: string;
  description?: string;
  author?: string;
  license?: string;
  homepage?: string;
  colors: Partial<Record<ThemeKey, string>>;
  /** "black" (default): the closed notch stays black and keeps the dark text. "background": it takes the theme. */
  closedNotch?: "black" | "background";
}

export interface ThemeSettings {
  /** The chosen theme (the day theme's place is `schedule.day` while the schedule is on). */
  id: string;
  custom: ThemeFile[];
  /** Day and night: two themes switched by the local clock, at the two set times or, with `sun`, at sunrise and sunset at the Weather place (daynight.ts). */
  schedule: { on: boolean; day: string; night: string; dayStart: string; nightStart: string; sun: boolean };
  /** Tool bar, settings pages, weather and closed-row readings with icons in colours of their own (hues.ts). */
  iconColors: boolean;
  /** The open panel takes a soft glow of the cover colour while a song shows (themes.css, [data-ambience]). */
  coverTint: boolean;
  /** The open panel drawn as glass over a copy of the screen behind it (Windows, src/notch/glass); resolveTheme gives its --glass-* tokens. */
  glass: boolean;
  /** Transparency, under Glass: 0 is the theme's safe veil, -100 opaque, 100 the clearest (glassVeilAt); src/notch/glass reads it each frame. */
  glassTransparency: number;
  /** Refraction, Frost and Rim light, in % of their default. */
  glassRefraction: number;
  glassFrost: number;
  glassRim: number;
  /** The live copy's frames a second, for the notch and every bar (capture/glass_live.rs `interval`). */
  glassFps: number;
  /** The closed notch and the capsule drawn as glass too, over a live copy of the screen around them (Windows 11, src/notch/glass/live.ts). */
  glassLive: boolean;
  /** Status alerts (volume, brightness, a copy and the others) drawn as clear glass over a live copy of the screen, while Glass is on (src/notch/Notch.tsx). */
  glassAlerts: boolean;
  /** The style of every window and of the copies on other monitors: Crest's own, or Material 3 seeded by the theme's accent (material.ts). */
  design: Design;
  /** The settings window's contour lines under the Material style (src/features/settings/contours.ts); the Crest style never draws them. */
  contours: boolean;
  /** Under the Material style, a dark theme keeps a black background instead of Material's dark grey surface (material.ts). */
  materialBlack: boolean;
  /** Under the Material style, the shapes behind the CPU and GPU loads and in the settings window's mark: Material's wavy ones (hero.ts), a circle or a rounded square. */
  materialShape: MaterialShape;
  /** The whole app's font (FONTS, or "auto" for the style's own: fontStack), set as --font-sans; the terminal and the timer looks keep their monospace. */
  font: FontId;
}

export type MaterialShape = "wavy" | "circle" | "square";
export const MATERIAL_SHAPES: readonly MaterialShape[] = ["wavy", "circle", "square"];

/** Inter ships with Crest, the others with Windows itself (not Office); the second name is a Mac font of the same kind. Fonts whose digits differ in width
 *  take Inter's digits first ("Crest Digits", global.css). */
export const FONTS = {
  inter: '"Inter Variable", "Segoe UI Variable Text", system-ui, sans-serif',
  segoe: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  bahnschrift: 'Bahnschrift, "DIN Alternate", system-ui, sans-serif',
  franklin: '"Franklin Gothic Medium", "Avenir Next Condensed", "Arial Narrow", system-ui, sans-serif',
  impact: 'Impact, "Arial Black", system-ui, sans-serif',
  georgia: 'Georgia, "Times New Roman", serif',
  sitka: '"Sitka Text", "Iowan Old Style", Georgia, serif',
  palatino: '"Palatino Linotype", Palatino, Georgia, serif',
  cascadia: '"Cascadia Code", Consolas, "SF Mono", Menlo, ui-monospace, monospace',
  courier: '"Courier New", Courier, monospace',
  comic: '"Comic Sans MS", "Segoe UI", sans-serif',
  inkfree: '"Crest Digits", "Ink Free", "Marker Felt", cursive',
  print: '"Segoe Print", "Chalkboard SE", cursive',
  script: '"Segoe Script", "Snell Roundhand", cursive',
  mvboli: '"Crest Digits", "MV Boli", Noteworthy, cursive',
  gabriola: '"Crest Digits", Gabriola, "Apple Chancery", cursive',
} as const;
export type FontId = keyof typeof FONTS | "auto";
/** Names in the menu: font names, never translated; "auto" under the font it draws in the Crest style. */
export const FONT_NAMES: Record<FontId, string> = {
  auto: "Inter", inter: "Inter", segoe: "Segoe UI", bahnschrift: "Bahnschrift", franklin: "Franklin Gothic", impact: "Impact", georgia: "Georgia",
  sitka: "Sitka", palatino: "Palatino", cascadia: "Cascadia", courier: "Courier New", comic: "Comic Sans MS", inkfree: "Ink Free",
  print: "Segoe Print", script: "Segoe Script", mvboli: "MV Boli", gabriola: "Gabriola",
};

/** The stack a font id draws in a style: "auto" is Inter in Crest's, and in Material Google Sans Flex with Inter after it for what it lacks (Cyrillic). */
export function fontStack(id: FontId, design: Design): string {
  if (id !== "auto") return FONTS[id];
  return design === "material" ? `"Google Sans Flex", ${FONTS.inter}` : FONTS.inter;
}

/** The caption's tracking in px, which measure.ts adds since the canvas leaves it out: text-caption's 0.01em of 11 px, none in Material (global.css). */
export const captionSpacing = (design: Design): number => (design === "material" ? 0 : 0.11);

export const TEXT = 4.5, STRONG_TEXT = 7, GRAPHIC = 3;
/** Tertiary text (hints, inactive icons): Crest's own dark tertiary, white at 34 %, is 2.9:1 on black. */
export const TERTIARY = 2.8;
/**
 * The glass's veil in the bands along the panel's sides, where Crest writes nothing, and under the tool bar: 35 %, the dimming Apple asks
 * for under clear glass over bright content.
 */
export const GLASS_EDGE = 0.35;
/** The glass's sliders' ends (Settings › Themes, under Glass); saved values are held to them. */
export const GLASS_RANGE = { glassTransparency: [-100, 100], glassRefraction: [0, 200], glassFrost: [0, 200], glassRim: [0, 200], glassFps: [10, 30] } as const;
export const MAX_FILE_BYTES = 64 * 1024;
export const DEFAULT_THEME = "dark";

/** Defaults of a dark and a light surface: what a file leaves out, and the alphas of the derived tokens. */
export const MODES = {
  dark: {
    foreground: "rgb(255 255 255 / 0.96)",
    accent: "#0a84ff",
    warning: "#ff9f0a",
    critical: "#ff453a",
    success: "#30d158",
    yellow: "#ffd60a",
    alpha: { secondary: 0.58, tertiary: 0.34, label4: 0.18, fill1: 0.06, fill2: 0.1, fill3: 0.16, separator: 0.08 },
  },
  light: {
    foreground: "#1d1d1f",
    accent: "#0066cc",
    warning: "#9c6a00",
    critical: "#d1343b",
    success: "#23843b",
    yellow: "#8a6d00",
    alpha: { secondary: 0.68, tertiary: 0.56, label4: 0.3, fill1: 0.04, fill2: 0.07, fill3: 0.12, separator: 0.1 },
  },
};

const builtIn = (id: string, name: string, colors: ThemeFile["colors"], extra: Partial<ThemeFile> = {}): ThemeFile => ({ format: 1, id, name, colors, ...extra });

/** Dark first (Crest's own look, equal to tokens.css), then Light, then the ported editor themes. */
export const BUILT_IN_THEMES: readonly ThemeFile[] = [
  builtIn("dark", "Dark", {
    background: "#000000",
    foreground: "rgb(255 255 255 / 0.96)",
    secondary: "rgb(255 255 255 / 0.58)",
    tertiary: "rgb(255 255 255 / 0.34)",
    accent: "#0a84ff",
    link: "#419cff",
    warning: "#ff9f0a",
    critical: "#ff453a",
    success: "#30d158",
    elevated: "#1c1c1e",
  }),
  builtIn("light", "Light", {
    background: "#fafafc",
    foreground: "#1d1d1f",
    accent: "#0066cc",
    warning: "#9c6a00",
    critical: "#d1343b",
    success: "#23843b",
    elevated: "#ffffff",
  }),
  builtIn(
    "one-dark-pro",
    "One Dark Pro",
    { background: "#21252b", foreground: "#d7dae0", secondary: "#abb2bf", tertiary: "#8e939b", accent: "#61afef", warning: "#e5c07b", critical: "#e06c75", success: "#98c379", elevated: "#282c34" },
    { author: "Binaryify", license: "MIT", homepage: "https://github.com/Binaryify/OneDark-Pro" },
  ),
  builtIn(
    "github-dark",
    "GitHub Dark",
    { background: "#0d1117", foreground: "#e6edf3", secondary: "#9198a1", tertiary: "#7a838e", accent: "#4493f8", warning: "#d29922", critical: "#f85149", success: "#3fb950", elevated: "#161b22" },
    { author: "GitHub (Primer)", license: "MIT", homepage: "https://github.com/primer/github-vscode-theme" },
  ),
  builtIn(
    "github-light",
    "GitHub Light",
    { background: "#ffffff", foreground: "#1f2328", secondary: "#59636e", tertiary: "#6d7785", accent: "#0969da", warning: "#9a6700", critical: "#d1242f", success: "#1a7f37", elevated: "#ffffff" },
    { author: "GitHub (Primer)", license: "MIT", homepage: "https://github.com/primer/github-vscode-theme" },
  ),
  builtIn(
    "dracula",
    "Dracula",
    { background: "#21222c", foreground: "#f8f8f2", secondary: "#bdbfd0", tertiary: "#858fbb", accent: "#bd93f9", warning: "#f1fa8c", critical: "#ff5555", success: "#50fa7b", elevated: "#282a36" },
    { author: "Dracula Theme", license: "MIT", homepage: "https://github.com/dracula/visual-studio-code" },
  ),
  builtIn(
    "night-owl",
    "Night Owl",
    { background: "#011627", foreground: "#d6deeb", secondary: "#a1b3c8", tertiary: "#6e8da7", accent: "#82aaff", warning: "#ecc48d", critical: "#ef5350", success: "#addb67", elevated: "#0b253a" },
    { author: "Sarah Drasner", license: "MIT", homepage: "https://github.com/sdras/night-owl-vscode-theme" },
  ),
  builtIn(
    "catppuccin-mocha",
    "Catppuccin Mocha",
    { background: "#181825", foreground: "#cdd6f4", secondary: "#bac2de", tertiary: "#7f849c", accent: "#cba6f7", link: "#89b4fa", warning: "#f9e2af", critical: "#f38ba8", success: "#a6e3a1", elevated: "#1e1e2e" },
    { author: "Catppuccin", license: "MIT", homepage: "https://github.com/catppuccin/catppuccin" },
  ),
  builtIn(
    "catppuccin-latte",
    "Catppuccin Latte",
    { background: "#e6e9ef", foreground: "#484b64", secondary: "#5c5f77", tertiary: "#6c6f85", accent: "#8839ef", link: "#1e66f5", warning: "#935d13", critical: "#d00f39", success: "#307821", elevated: "#eff1f5" },
    { author: "Catppuccin", license: "MIT", homepage: "https://github.com/catppuccin/catppuccin" },
  ),
  builtIn(
    "nord",
    "Nord",
    { background: "#2e3440", foreground: "#eceff4", secondary: "#d8dee9", tertiary: "#7b88a1", accent: "#88c0d0", link: "#81a1c1", warning: "#ebcb8b", critical: "#cf888f", success: "#a3be8c", elevated: "#3b4252" },
    { author: "Sven Greb", license: "MIT", homepage: "https://github.com/nordtheme/nord" },
  ),
  builtIn(
    "rose-pine",
    "Rosé Pine",
    { background: "#191724", foreground: "#e0def4", secondary: "#9390ad", tertiary: "#6e6a86", accent: "#ebbcba", link: "#c4a7e7", warning: "#f6c177", critical: "#eb6f92", success: "#9ccfd8", elevated: "#1f1d2e" },
    { author: "Rosé Pine", license: "MIT", homepage: "https://github.com/rose-pine/rose-pine-theme" },
  ),
  builtIn(
    "rose-pine-dawn",
    "Rosé Pine Dawn",
    { background: "#faf4ed", foreground: "#534f74", secondary: "#6a6683", tertiary: "#918c9f", accent: "#d2726e", link: "#286983", warning: "#9f6310", critical: "#ad546e", success: "#467881", elevated: "#fffaf3" },
    { author: "Rosé Pine", license: "MIT", homepage: "https://github.com/rose-pine/rose-pine-theme" },
  ),
  builtIn(
    "gruvbox-dark",
    "Gruvbox Dark",
    { background: "#282828", foreground: "#ebdbb2", secondary: "#d5c4a1", tertiary: "#a89984", accent: "#fe8019", link: "#83a598", warning: "#fabd2f", critical: "#fb533f", success: "#b8bb26", elevated: "#32302f" },
    { author: "Pavel Pertsev", license: "MIT", homepage: "https://github.com/gruvbox-community/gruvbox" },
  ),
  builtIn(
    "solarized-light",
    "Solarized Light",
    { background: "#fdf6e3", foreground: "#3f4e53", secondary: "#586c73", tertiary: "#7d8d8d", accent: "#268bd2", link: "#6c71c4", warning: "#8f6c00", critical: "#da2925", success: "#697800", elevated: "#eee8d5" },
    { author: "Ethan Schoonover", license: "MIT", homepage: "https://github.com/altercation/solarized" },
  ),
  builtIn(
    "everforest",
    "Everforest",
    { background: "#2d353b", foreground: "#dacfb7", secondary: "#a7b2a9", tertiary: "#859289", accent: "#a7c080", link: "#7fbbb3", warning: "#dbbc7f", critical: "#e67e80", success: "#83c092", elevated: "#343f44" },
    { author: "sainnhe", license: "MIT", homepage: "https://github.com/sainnhe/everforest" },
  ),
];

/** The System card's id: Dark or Light by the system's side, with the system's accent (systemTheme). */
export const SYSTEM_THEME = "system";

export const isBuiltIn = (id: string) => id === SYSTEM_THEME || BUILT_IN_THEMES.some((t) => t.id === id);

/** The ids a new theme cannot take: the built-ins, the System card's and the custom themes'. */
export const takenIds = (custom: readonly ThemeFile[]): Set<string> => new Set([...BUILT_IN_THEMES.map((t) => t.id), SYSTEM_THEME, ...custom.map((t) => t.id)]);

/** The System card from the system's reading; null without one, and then there is no card. */
export function systemTheme(a: { accent: string; dark: boolean } | null): ThemeFile | null {
  // The reading may come back from storage, written by an older version or by hand.
  if (!a || !parseColor(a.accent)) return null;
  const side = BUILT_IN_THEMES[a.dark ? 0 : 1];
  return { format: 1, id: SYSTEM_THEME, name: "System", colors: { ...side.colors, accent: a.accent } };
}

/** The themes to pick from, in the order of their cards: the System card first when the system was read, the built-ins, one's own. */
export const themeChoices = (system: ThemeFile | null, custom: readonly ThemeFile[]): ThemeFile[] => [...(system ? [system] : []), ...BUILT_IN_THEMES, ...custom];

/**
 * The theme an id names, among the built-ins, the System card (`system`, the card's theme when the system was read) and the
 * custom themes; a missing one (a deleted file, a System card never read) falls back to Dark.
 */
export function findTheme(id: string, custom: readonly ThemeFile[], system: ThemeFile | null = null): ThemeFile {
  if (id === SYSTEM_THEME) return system ?? BUILT_IN_THEMES[0];
  return BUILT_IN_THEMES.find((t) => t.id === id) ?? custom.find((t) => t.id === id) ?? BUILT_IN_THEMES[0];
}

/** A colour that missed its minimum and was moved. `met` is false when no lightness could reach it. */
export interface Adjustment {
  key: ThemeKey | "yellow";
  from: string;
  to: string;
  ratio: number;
  minimum: number;
  met: boolean;
}

export interface ResolvedTheme {
  id: string;
  dark: boolean;
  /** CSS custom properties to set on the document. */
  vars: Record<string, string>;
  /** Material's other roles, which only plugin pages read (plugins/model.ts): apart from `vars`, so <html> and the copies on other monitors do not carry them. */
  roles: Record<string, string>;
  /** Final colours of the theme keys, as drawn. */
  colors: Record<ThemeKey, Rgba>;
  adjustments: Adjustment[];
  closedNotch: boolean;
  /** Material's tertiary role, for what draws its colours outside CSS (the contour lines); colors.tertiary is the third text level. */
  m3Tertiary?: string;
}

/** From a theme file to Crest's tokens. `override.yellow` replaces the side's yellow, which no theme file writes: the Material style brings its own. */
export function resolveTheme(file: ThemeFile, override: { yellow?: string } = {}): ResolvedTheme {
  const written = (k: ThemeKey) => parseColor(file.colors[k]);
  const bg = over(written("background") ?? BLACK, BLACK);
  const dark = isDark(bg);
  const mode = { ...(dark ? MODES.dark : MODES.light), ...override };
  const ink = written("foreground") ?? parseColor(mode.foreground)!;
  const elevated = over(written("elevated") ?? (dark ? mix(bg, over(ink, bg), 0.11) : mix(bg, WHITE, 0.8)), bg);

  const needs = (minimum: number, ...backgrounds: Rgba[]): ContrastNeed[] => backgrounds.map((background) => ({ background, minimum }));
  const adjustments: Adjustment[] = [];
  const ensure = (key: Adjustment["key"], c: Rgba, list: ContrastNeed[]): Rgba => {
    const after = ensureContrast(c, list);
    if (after === c) return c;
    const worst = list.reduce((a, b) => (contrast(c, a.background) / a.minimum <= contrast(c, b.background) / b.minimum ? a : b));
    const met = list.every((n) => contrast(after, n.background) >= n.minimum);
    adjustments.push({ key, from: formatColor(c), to: formatColor(after), ratio: contrast(c, worst.background), minimum: worst.minimum, met });
    return after;
  };
  const pick = (k: ThemeKey, fallback: string | Rgba) => written(k) ?? (typeof fallback === "string" ? parseColor(fallback)! : fallback);

  // The foreground first (its fill-3 check uses the written ink), then every tint from the foreground as drawn.
  const foreground = ensure("foreground", ink, [...needs(STRONG_TEXT, bg, elevated), ...needs(TEXT, over(withAlpha(ink, mode.alpha.fill3), bg))]);
  const tint = (a: number) => withAlpha(foreground, a);
  const fill = [tint(mode.alpha.fill1), tint(mode.alpha.fill2), tint(mode.alpha.fill3)];
  const [fill1, fill2] = fill.map((f) => over(f, bg));
  const accent = ensure("accent", pick("accent", mode.accent), needs(GRAPHIC, bg, elevated));

  const colors: Record<ThemeKey, Rgba> = {
    background: bg,
    elevated,
    foreground,
    secondary: ensure("secondary", pick("secondary", tint(mode.alpha.secondary)), needs(TEXT, bg, elevated, fill1, fill2)),
    tertiary: ensure("tertiary", pick("tertiary", tint(mode.alpha.tertiary)), needs(TERTIARY, bg, elevated, fill1)),
    accent,
    link: ensure("link", pick("link", accent), needs(GRAPHIC, bg, elevated)),
    warning: ensure("warning", pick("warning", mode.warning), needs(TEXT, bg)),
    critical: ensure("critical", pick("critical", mode.critical), needs(TEXT, bg)),
    success: ensure("success", pick("success", mode.success), needs(TEXT, bg)),
  };
  const veil = withAlpha(bg, glassVeil(bg, [[colors.foreground, STRONG_TEXT], [colors.secondary, TEXT], [colors.tertiary, TERTIARY]]));
  // The clearest Transparency: 4.5:1 for the main text, 3:1 for labels (WCAG's minimum for large text and graphics); clearer, a label
  // can meet its backdrop at 1:1.
  const clearest = glassVeil(bg, [[colors.foreground, TEXT], [colors.secondary, GRAPHIC]]);
  // The side bands' veil, and the tool bar's (src/notch/glass/bar.ts), which Transparency leaves as it is: its icons take glassInk.
  const edge = formatColor(withAlpha(bg, Math.min(GLASS_EDGE, veil.a)));
  // The veil holds the three text levels only: under the glass, status text gets colours of its own, held to 4.5:1 over the veil's
  // darkest and lightest ends (Dark's red would drop to 3.4:1 over white), so neither the veil nor the panel's colours have to move.
  const glassStatus = (c: Rgba) => formatColor(ensureContrast(c, needs(TEXT, over(veil, BLACK), over(veil, WHITE))));
  const yellow = ensure("yellow", parseColor(mode.yellow)!, needs(GRAPHIC, bg));
  // The yellow warning under Glass (ThemeSettings.tsx GlassLive) is text: 4.5:1 on the panel and on the settings group's fill, and,
  // under the glass, over the veil's darkest and lightest ends with and without that fill. Not through `ensure`, which would list it
  // among the corrections the editor shows: no theme writes it.
  const caution = ensureContrast(parseColor(mode.yellow)!, needs(TEXT, bg, fill1));
  const glassCaution = ensureContrast(caution, needs(TEXT, ...[BLACK, WHITE].flatMap((x) => [over(veil, x), over(fill[0], over(veil, x))])));
  // Ink on label-coloured fills and on scrims (Tailwind's `black`): whichever of black and white reads better on the foreground.
  const label = over(colors.foreground, bg);
  const onLabel = contrast(WHITE, label) > contrast(BLACK, label) ? WHITE : BLACK;
  const closedNotch = file.closedNotch === "background";

  const vars: Record<string, string> = {
    "--color-notch": formatColor(bg),
    "--color-label": formatColor(colors.foreground),
    "--color-label-2": formatColor(colors.secondary),
    "--color-label-3": formatColor(colors.tertiary),
    "--color-label-4": formatColor(tint(mode.alpha.label4)),
    "--color-fill-1": formatColor(fill[0]),
    "--color-fill-2": formatColor(fill[1]),
    "--color-fill-3": formatColor(fill[2]),
    "--color-separator": formatColor(tint(mode.alpha.separator)),
    "--color-elevated": formatColor(elevated),
    "--color-green": formatColor(colors.success),
    "--color-red": formatColor(colors.critical),
    "--color-orange": formatColor(colors.warning),
    "--color-yellow": formatColor(yellow),
    "--color-caution": formatColor(caution),
    "--color-link": formatColor(colors.link),
    "--color-black": formatColor(onLabel),
    // The roles Material components paint; the Crest style repeats today's colours, so a class can move to its role without a change on screen.
    "--color-primary": formatColor(colors.foreground),
    "--color-on-primary": formatColor(onLabel),
    "--color-secondary-container": formatColor(fill[2]),
    "--color-on-secondary-container": formatColor(colors.foreground),
    "--color-tertiary": formatColor(colors.foreground),
    "--theme-accent": formatColor(colors.accent),
    "--notch-closed": closedNotch ? formatColor(bg) : "#000000",
    "--glass-tint": formatColor(veil),
    "--glass-tint-edge": edge,
    "--glass-tint-clear": formatColor(withAlpha(bg, clearest)),
    "--glass-rim": dark ? "rgb(255 255 255 / 0.7)" : "rgb(255 255 255 / 0.9)",
    "--glass-orange": glassStatus(colors.warning),
    "--glass-red": glassStatus(colors.critical),
    "--glass-green": glassStatus(colors.success),
    "--glass-caution": formatColor(glassCaution),
  };
  // Coloured icons sit on the panel, the elevated cards, the Hardware rows and the active dock pill.
  const hueGrounds = needs(GRAPHIC, bg, elevated, fill1, over(fill[2], bg));
  for (const [hue, [onDark, onLight]] of Object.entries(HUE_PALETTE)) {
    vars[`--hue-${hue}`] = formatColor(ensureContrast(parseColor(dark ? onDark : onLight)!, hueGrounds));
  }
  const roles = {
    "--color-primary-container": formatColor(fill[2]),
    "--color-on-primary-container": formatColor(colors.foreground),
    "--color-secondary": formatColor(colors.secondary),
    "--color-tertiary-container": formatColor(fill[2]),
    "--color-on-tertiary-container": formatColor(colors.foreground),
    "--color-surface-container": formatColor(fill[0]),
    "--color-outline": formatColor(colors.tertiary),
  };
  return { id: file.id, dark, vars, roles, colors, adjustments, closedNotch };
}

/**
 * The glass lays the panel's background over the screen as a veil (src/notch/glass): the least opacity, in hundredths, at which every
 * text keeps its minimum over any backdrop. Grey backdrops from black to white span every luminance the veil can sit on; a text that
 * stays on one side of the veiled backdrop at both ends is at its worst at one of them, and one that changes side meets 1:1 in between.
 */
export function glassVeil(background: Rgba, texts: readonly (readonly [Rgba, number])[]): number {
  const side = (t: Rgba, under: Rgba) => Math.sign(luminance(over(t, under)) - luminance(under));
  for (let i = 0; i <= 100; i++) {
    const veil = withAlpha(background, i / 100);
    const low = over(veil, BLACK), high = over(veil, WHITE);
    if (texts.every(([t, min]) => contrast(t, low) >= min && contrast(t, high) >= min && side(t, low) === side(t, high))) return i / 100;
  }
  return 1;
}

/**
 * The veil the Transparency slider gives (ThemeSettings.glassTransparency): 0 is `safe`, the theme's least readable veil; towards -100
 * it thickens to opaque, towards 100 it thins to `clearest`. The side bands pass only their own veil: never clearer.
 */
export function glassVeilAt(safe: number, transparency: number, clearest = safe): number {
  const t = Math.max(-100, Math.min(100, transparency)) / 100;
  return t <= 0 ? safe - t * (1 - safe) : safe - t * (safe - clearest);
}

/** Coloured icons (Settings, Themes; hues.ts), in risograph ink colours: a bright shade for dark themes and a darker one for light themes, then held to 3:1 like every other colour. */
export const HUE_PALETTE = {
  red: ["#ff665e", "#cc3433"],
  orange: ["#ff7c2f", "#ba5001"],
  amber: ["#ffb511", "#996a00"],
  yellow: ["#ffe800", "#827601"],
  lime: ["#bfe03a", "#6a7f01"],
  green: ["#00c26a", "#038b4b"],
  emerald: ["#00b38f", "#00896d"],
  teal: ["#00a6a6", "#098585"],
  cyan: ["#3ec7ff", "#067fa9"],
  sky: ["#4fa8ff", "#1277ca"],
  blue: ["#3d7bff", "#2d69eb"],
  indigo: ["#6b6bff", "#5e5bed"],
  violet: ["#9d7aff", "#7c56d7"],
  purple: ["#c069ff", "#993fd4"],
  pink: ["#ff48b0", "#cd0387"],
  rose: ["#ff5c87", "#cc285e"],
  slate: ["#9aa3ad", "#6d757f"],
} as const;
export type Hue = keyof typeof HUE_PALETTE;
/** Material's tinted pill under a hue (Dock, chosen settings entry, coloured row icons): at 18 % the Dock's capsule drops to 2.87:1, at 14 % every hue keeps 3:1. */
export const HUE_PILL = 0.14;

/**
 * The closed row's ink over the closed shapes' glass (src/notch/glass/live.ts). The closed veil holds the text levels of `ink` (the black
 * notch's, store.ts inkTheme, or the theme's when it colours the closed notch); the album colour, the link, the readings' yellow and,
 * with coloured icons, every hue are held to 3:1 over that veil on black and on white, and the warning, error and success colours take
 * the glass's.
 */
export function closedGlassInk(ink: ResolvedTheme, accent: string, hues: boolean): Record<string, string> {
  const veil = parseColor(ink.vars["--glass-tint"])!;
  const needs = [BLACK, WHITE].map((x) => ({ background: over(veil, x), minimum: GRAPHIC }));
  const hold = (c: string) => {
    const p = parseColor(c);
    return p ? formatColor(ensureContrast(p, needs)) : c;
  };
  const out: Record<string, string> = {
    "--accent": hold(accent),
    "--color-link": hold(ink.vars["--color-link"]),
    "--color-yellow": hold(ink.vars["--color-yellow"]),
    "--color-orange": ink.vars["--glass-orange"],
    "--color-red": ink.vars["--glass-red"],
    "--color-green": ink.vars["--glass-green"],
  };
  if (hues) for (const hue of Object.keys(HUE_PALETTE)) out[`--hue-${hue}`] = hold(ink.vars[`--hue-${hue}`]);
  return out;
}

/**
 * The tool bar's colours over the glass (src/notch/glass/bar.ts): its veil is thinner than the panel's, so the update dot's link colour
 * and the icons, the current tool's mark and, with coloured icons, every hue take one ink. That veil is the side bands' (--glass-tint-edge),
 * too thin for any colour to keep 3:1 over every backdrop, and a colour as light as some backdrop meets it at 1:1 (ensureContrast, held to
 * the two ends only, would pick one). White, lighter than any backdrop, is at its worst over the lightest, black over the darkest, and no
 * colour does better than the better of the two.
 */
export function glassInk(theme: ResolvedTheme, hues: boolean): Record<string, string> {
  const veil = parseColor(theme.vars["--glass-tint-edge"])!, fill = parseColor(theme.vars["--color-fill-3"])!;
  const needs = [BLACK, WHITE].flatMap((x) => [over(veil, x), over(fill, over(veil, x))]).map((background) => ({ background, minimum: GRAPHIC }));
  const ink = formatColor(contrastScore(WHITE, needs) >= contrastScore(BLACK, needs) ? WHITE : BLACK);
  const out: Record<string, string> = { "--color-label": ink, "--color-label-2": ink, "--color-link": ink };
  if (hues) for (const hue of Object.keys(HUE_PALETTE)) out[`--hue-${hue}`] = ink;
  return out;
}

/**
 * The tool bar's colours over Liquid Glass + (Notch.tsx Dock): the closed notch's ink `vars` (darkInk) with its accent, and the update
 * dot's link colour and, with coloured icons, every hue its label, as glassInk does: the pill's brightness cap is too coarse for a colour
 * to keep 3:1 over a live backdrop seen through so thin a veil. Its second label stays, as on the taskbar.
 */
export function plusInk(vars: Record<string, string>, hues: boolean): Record<string, string> {
  const label = vars["--color-label"];
  const out: Record<string, string> = { ...vars, "--accent": vars["--theme-accent"], "--color-link": label };
  if (hues) for (const hue of Object.keys(HUE_PALETTE)) out[`--hue-${hue}`] = label;
  return out;
}

/** Before 0.3.3 a Hardware switch coloured only the closed-row readings; saved settings that had it on keep coloured icons. */
export const legacyIconColors = (system: unknown) => typeof system === "object" && system !== null && (system as { iconColors?: unknown }).iconColors === true;

/** The cover colour as the open panel draws it: held to 3:1 on the background, unchanged where it already passes. */
export function readableAccent(raw: string, theme: ResolvedTheme): string {
  const c = parseColor(raw);
  if (!c) return raw;
  const after = ensureContrast(c, [{ background: theme.colors.background, minimum: GRAPHIC }]);
  return after === c ? raw : formatColor(after);
}

// ---------- Editing ----------

/** `#rrggbb`, or `#rrggbbaa` for a translucent colour. */
export function hexWithAlpha(c: Rgba): string {
  return c.a >= 1 ? toHex(c) : toHex(c) + Math.round(c.a * 255).toString(16).padStart(2, "0");
}

/**
 * The file after one of the editor's colours changes. A new background or foreground drops the
 * written secondary, tertiary and pop-up colours, so they follow from the new pair again; a
 * background that turns a dark theme light (or back) also brings a foreground that reads on it,
 * unless the written one already does. A translucent colour keeps its opacity.
 */
export function setThemeColor(file: ThemeFile, key: ThemeKey, value: Rgba): ThemeFile {
  const previous = parseColor(file.colors[key]);
  const next = key === "background" ? withAlpha(value, 1) : withAlpha(value, previous?.a ?? 1);
  const colors: ThemeFile["colors"] = { ...file.colors, [key]: hexWithAlpha(next) };
  if (key === "background" || key === "foreground") {
    delete colors.secondary;
    delete colors.tertiary;
    delete colors.elevated;
  }
  // Links follow a new accent.
  if (key === "accent") delete colors.link;
  if (key === "background") {
    const before = over(parseColor(file.colors.background) ?? BLACK, BLACK);
    const nowDark = isDark(next);
    const fg = parseColor(file.colors.foreground);
    if (nowDark !== isDark(before) && (!fg || contrast(fg, next) < TEXT)) colors.foreground = nowDark ? MODES.dark.foreground : MODES.light.foreground;
  }
  return { ...file, colors };
}

// ---------- Ids, files and validation ----------

export function normalizeId(id: unknown): string {
  const text = String(id ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|[-.]+$/g, "")
    // A name Windows reserves for a device cannot be a file (themes.rs safe_name).
    .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/, "$1-theme");
  return text.slice(0, 64).replace(/[-.]+$/, "");
}

/** `base`, or `base-2`, `base-3` … if that id is taken. */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const id = normalizeId(base) || "theme";
  if (!taken.has(id)) return id;
  for (let n = 2; ; n++) if (!taken.has(`${id}-${n}`)) return `${id}-${n}`;
}

/** A problem with a file, as a German key for t() and its placeholders. */
export interface ThemeProblem {
  key: string;
  vars?: Record<string, string | number>;
}

export type ThemeCheck = { theme: ThemeFile; problems: [] } | { theme: null; problems: ThemeProblem[] };

const OPTIONAL_TEXT = ["description", "author", "license", "homepage"] as const;

/** Checks a parsed theme object and returns a clean copy (unknown top-level fields are dropped). */
export function validateTheme(input: unknown): ThemeCheck {
  const problems: ThemeProblem[] = [];
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { theme: null, problems: [{ key: "Keine Theme-Datei: ein JSON-Objekt erwartet" }] };
  const o = input as Record<string, unknown>;
  if (o.format !== undefined && o.format !== 1) {
    problems.push(typeof o.format === "number" && o.format > 1 ? { key: "Format {n} ist neuer als diese Version von Crest", vars: { n: o.format } } : { key: "Unbekanntes Format" });
  }
  const name = typeof o.name === "string" ? o.name.trim().slice(0, 60) : "";
  // A name with no a-z0-9 at all (ダーク, Тёмная) still has an id.
  const id = normalizeId(o.id || name) || (name ? "theme" : "");
  if (!id) problems.push({ key: "Name oder ID fehlt" });
  const colors: ThemeFile["colors"] = {};
  if (typeof o.colors !== "object" || o.colors === null || Array.isArray(o.colors)) problems.push({ key: "„colors“ fehlt oder ist kein Objekt" });
  else
    for (const [key, value] of Object.entries(o.colors)) {
      if (!(THEME_KEYS as readonly string[]).includes(key)) problems.push({ key: "Unbekannte Farbe „{key}“", vars: { key } });
      else if (!parseColor(value)) problems.push({ key: "„{key}“ ist keine Farbe: {value}", vars: { key, value: String(value).slice(0, 40) } });
      else colors[key as ThemeKey] = String(value).trim();
    }
  if (o.closedNotch !== undefined && o.closedNotch !== "black" && o.closedNotch !== "background") problems.push({ key: "„closedNotch“ muss „black“ oder „background“ sein" });
  if (problems.length) return { theme: null, problems };
  const theme: ThemeFile = { format: 1, id, name: name || id, colors };
  for (const k of OPTIONAL_TEXT) if (typeof o[k] === "string" && o[k]) theme[k] = (o[k] as string).slice(0, 200);
  if (o.closedNotch === "background") theme.closedNotch = "background";
  return { theme, problems: [] };
}

/** A theme file's text: size, JSON, then validateTheme. */
export function parseThemeText(text: string): ThemeCheck {
  if (new TextEncoder().encode(text).length > MAX_FILE_BYTES) return { theme: null, problems: [{ key: "Datei größer als 64 KB" }] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { theme: null, problems: [{ key: "Kein gültiges JSON: {error}", vars: { error: e instanceof Error ? e.message : String(e) } }] };
  }
  return validateTheme(value);
}

/** The file as Crest writes it on export. */
export function themeToText(theme: ThemeFile): string {
  const { format, id, name, description, author, license, homepage, colors, closedNotch } = theme;
  const ordered: Partial<Record<ThemeKey, string>> = {};
  for (const k of THEME_KEYS) if (colors[k]) ordered[k] = colors[k];
  return JSON.stringify({ format, id, name, description, author, license, homepage, colors: ordered, closedNotch }, null, 2) + "\n";
}

export interface ImportResult {
  added: ThemeFile[];
  /** Files that are already there: equal to a custom theme, or an export of a built-in one. */
  unchanged: number;
  failed: { file: string; problems: ThemeProblem[] }[];
}

/** Same colours (compared as colours, so `#FFF` equals `#ffffff`). */
export function sameColors(a: ThemeFile, b: ThemeFile): boolean {
  const same = (x: Rgba | null, y: Rgba | null) => (x && y ? x.r === y.r && x.g === y.g && x.b === y.b && Math.abs(x.a - y.a) < 0.002 : x === y);
  return THEME_KEYS.every((k) => same(parseColor(a.colors[k]), parseColor(b.colors[k]))) && (a.closedNotch ?? "black") === (b.closedNotch ?? "black");
}

/**
 * Adds the valid files to the custom themes and never replaces one: the folder may hold an old
 * export of a theme edited since. A file equal to a theme that is already there is skipped; one
 * that shares a custom theme's id but differs comes in under a new id (`id-2`). A file with a
 * built-in id is skipped when it is that theme's export, refused when its colours differ.
 */
export function importThemes(custom: readonly ThemeFile[], files: { file: string; text?: string | null; error?: string | null }[]): ImportResult & { custom: ThemeFile[] } {
  const next = [...custom];
  const result: ImportResult = { added: [], unchanged: 0, failed: [] };
  for (const f of files) {
    const check: ThemeCheck = f.error || f.text == null ? { theme: null, problems: [{ key: f.error ?? "Datei nicht lesbar" }] } : parseThemeText(f.text);
    if (!check.theme) {
      result.failed.push({ file: f.file, problems: check.problems });
      continue;
    }
    const theme = check.theme;
    const builtIn = BUILT_IN_THEMES.find((t) => t.id === theme.id);
    if (builtIn) {
      if (sameColors(builtIn, theme)) result.unchanged++;
      else result.failed.push({ file: f.file, problems: [{ key: "Die ID „{id}“ gehört zu einem eingebauten Theme", vars: { id: theme.id } }] });
      continue;
    }
    if (next.some((t) => t.name === theme.name && sameColors(t, theme))) {
      result.unchanged++;
      continue;
    }
    const taken = takenIds(next);
    const added = taken.has(theme.id) ? { ...theme, id: uniqueId(theme.id, taken) } : theme;
    next.push(added);
    result.added.push(added);
  }
  return { ...result, custom: next };
}

// ---------- Settings ----------

export const THEME_DEFAULTS: ThemeSettings = {
  id: DEFAULT_THEME,
  custom: [],
  schedule: { on: false, day: "light", night: "dark", dayStart: "07:00", nightStart: "19:00", sun: false },
  iconColors: false,
  coverTint: false,
  glass: false,
  // Glass first switched on: a panel a little more opaque than the mark (5% of the screen through with Dark), a softer bend, no frost.
  glassTransparency: -75,
  glassRefraction: 80,
  glassFrost: 0,
  glassRim: 100,
  glassFps: 10,
  glassLive: false,
  glassAlerts: true,
  design: "crest",
  contours: true,
  materialBlack: false,
  materialShape: "wavy",
  font: "auto",
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Saved settings from any version: invalid custom themes and duplicate ids dropped, times checked.
 * `legacyIconColors`: the Hardware switch that coloured only the closed-row readings before 0.3.3, kept if it was on.
 */
export function normalizeThemeSettings(raw: unknown, legacyIconColors = false): ThemeSettings {
  const s = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<ThemeSettings>;
  const custom: ThemeFile[] = [];
  for (const t of Array.isArray(s.custom) ? s.custom : []) {
    const check = validateTheme(t);
    const id = check.theme?.id ?? "";
    if (check.theme && (id === SYSTEM_THEME || !isBuiltIn(id)) && !custom.some((c) => c.id === id)) custom.push(check.theme);
  }
  // A theme of one's own saved as "system" before the System card took the id: it keeps its colours under a new id, and the
  // choices that named it follow it.
  const clash = custom.findIndex((c) => c.id === SYSTEM_THEME);
  const renamed = clash < 0 ? null : uniqueId(SYSTEM_THEME, takenIds(custom));
  if (renamed) custom[clash] = { ...custom[clash], id: renamed };
  const chosen = (v: string) => (renamed && v === SYSTEM_THEME ? renamed : v);
  const d = THEME_DEFAULTS.schedule;
  const sc = (typeof s.schedule === "object" && s.schedule !== null ? s.schedule : {}) as Partial<ThemeSettings["schedule"]>;
  const text = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);
  const time = (v: unknown, fallback: string) => (typeof v === "string" && TIME.test(v) ? v : fallback);
  // A number held to the slider's ends and made whole; anything else (a string, NaN, a hand edit) is the default.
  const look = (k: keyof typeof GLASS_RANGE) => {
    const v: unknown = s[k], [lo, hi] = GLASS_RANGE[k];
    return typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : THEME_DEFAULTS[k];
  };
  const font = typeof s.font === "string" && Object.hasOwn(FONT_NAMES, s.font) ? s.font : THEME_DEFAULTS.font;
  return {
    id: chosen(text(s.id, THEME_DEFAULTS.id)),
    custom,
    schedule: {
      on: sc.on === true,
      day: chosen(text(sc.day, d.day)),
      night: chosen(text(sc.night, d.night)),
      dayStart: time(sc.dayStart, d.dayStart),
      nightStart: time(sc.nightStart, d.nightStart),
      sun: sc.sun === true,
    },
    iconColors: typeof s.iconColors === "boolean" ? s.iconColors : legacyIconColors,
    coverTint: s.coverTint === true,
    glass: s.glass === true,
    glassTransparency: look("glassTransparency"),
    glassRefraction: look("glassRefraction"),
    glassFrost: look("glassFrost"),
    glassRim: look("glassRim"),
    glassFps: look("glassFps"),
    glassLive: s.glassLive === true,
    glassAlerts: s.glassAlerts !== false,
    design: s.design === "material" ? "material" : "crest",
    contours: s.contours !== false,
    materialBlack: s.materialBlack === true,
    materialShape: MATERIAL_SHAPES.includes(s.materialShape as MaterialShape) ? (s.materialShape as MaterialShape) : THEME_DEFAULTS.materialShape,
    // Saved before the Style setting (no `design`), "inter" was the default nobody picked: it becomes the style's font. Saved beside a
    // style, it was picked, and stays.
    font: font === "inter" && s.design === undefined ? "auto" : font,
  };
}
