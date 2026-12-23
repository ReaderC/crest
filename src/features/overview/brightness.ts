// The brightness slider's wheel step, chosen in Settings > Display (display.brightnessStep, #102), and the level its row starts at.

export const BRIGHTNESS_STEPS = [1, 2, 5, 10] as const;
export type BrightnessStep = (typeof BRIGHTNESS_STEPS)[number];

/** The step the wheel had before it could be chosen. */
export const BRIGHTNESS_STEP_DEFAULT: BrightnessStep = 2;

/** A saved step that is one of the offered ones stays, anything else is the default. */
export const normalizeBrightnessStep = (saved: unknown): BrightnessStep =>
  (BRIGHTNESS_STEPS as readonly unknown[]).includes(saved) ? (saved as BrightnessStep) : BRIGHTNESS_STEP_DEFAULT;

/** The level after one wheel event over the slider: `step` up for a wheel turned away (deltaY < 0), down towards you, held to 0..100. */
export const wheelBrightness = (level: number, deltaY: number, step: number): number =>
  deltaY === 0 ? level : Math.min(100, Math.max(0, level + (deltaY < 0 ? step : -step)));

// The level last shown, null for nothing to set, and its monitor (notch/monitor.ts): the notch may open on another one next, a bar has
// none to tell and stays on its own.
let last: { monitor: object | null; level: number | null } | undefined;

/** The level last shown, across mounts, so the row draws at it in the view's first frame; undefined before `monitor`'s first answer. */
export const lastLevel = (monitor: object | null): number | null | undefined => (last?.monitor === monitor ? last.level : undefined);

export const keepLevel = (monitor: object | null, level: number | null): void => {
  last = { monitor, level };
};
