// Pure layout and visibility rules for the per-app volume mixer in Overview and in an idle Music tab.

export type OverviewDrawer = "outputs" | "mixer" | null;

/** How many rows the mixer list shows: the system row (when read) plus each app, or one row for its empty note. */
export function mixerRowCount(appsCount: number, hasSystem: boolean): number {
  return (hasSystem ? 1 : 0) + Math.max(1, appsCount);
}

/** Toggles one of Overview's two mutually exclusive volume drawers: opening one closes the other, clicking the open one closes it. */
export function toggleOverviewDrawer(current: OverviewDrawer, target: Exclude<OverviewDrawer, null>): OverviewDrawer {
  return current === target ? null : target;
}

/**
 * Visible row count for Overview's open drawer (output list or volume mixer), capped to fit under `maxH` and at most `maxRows`.
 * Returns 0 when no drawer is open or when the output list has no devices.
 */
export function overviewDrawerRows(opts: {
  drawer: OverviewDrawer;
  outputsCount: number;
  mixerAppsCount: number;
  hasSystem: boolean;
  baseH: number;
  othersH: number;
  maxH: number;
  rowH: number;
  maxRows: number;
}): number {
  if (!opts.drawer) return 0;
  const wanted = opts.drawer === "outputs" ? opts.outputsCount : mixerRowCount(opts.mixerAppsCount, opts.hasSystem);
  if (wanted <= 0) return 0;
  const room = Math.floor((opts.maxH - opts.baseH - opts.othersH - 14) / opts.rowH);
  return Math.max(1, Math.min(opts.maxRows, wanted, room));
}

/**
 * Whether the Music tab shows the volume mixer while nothing is playing.
 * Returns false on macOS (no mixer) and while a track is present (which uses the panel under the controls instead).
 * `toggled` is the user's click in the header for the current idle view, overriding `mixerWhenIdle` until reset.
 */
export function idleMixerVisible(hasTrack: boolean, mac: boolean, mixerWhenIdle: boolean, toggled: boolean | null): boolean {
  if (hasTrack || mac) return false;
  return toggled ?? mixerWhenIdle;
}

/** Extra panel height (px) for the idle Music mixer once it grows past the four rows that fit in the default 232 px panel. */
export function idleMixerExtra(showIdleMixer: boolean, appsCount: number, hasSystem: boolean, maxRows: number, rowH: number): number {
  if (!showIdleMixer) return 0;
  const rows = Math.min(maxRows, mixerRowCount(appsCount, hasSystem));
  return rows > 4 ? (rows - 4) * rowH : 0;
}
