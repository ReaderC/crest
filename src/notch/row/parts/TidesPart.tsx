import { Waves } from "../../../ui/iconset";
import { t } from "../../../i18n";
import { formatTimeAt } from "../../../lib/format";
import { measureText } from "../measure";
import { useHue } from "../../../features/themes/hues";
import { useTides } from "../../../features/tides/store";
import { clockOffsetSec, mainTidePlace } from "../../../features/tides/places";
import { settings } from "../../../settings/store";
import { nextExtreme, tideState, type TideExtreme } from "../../../features/tides/tide";

/** What the closed row and the bar's widget show: the water coming in or going out, and the next turn. */
export interface TidesPartState {
  state: "rising" | "falling" | "still";
  next: TideExtreme;
  /** The place's name, so the row says whose tide this is; absent only when the place has none. */
  name?: string;
  /** The UTC offset in seconds the turn reads on: the place's clock, or the system's (settings.tides.clock). */
  offset: number;
}

/** The tide now while the part is on, read again every half hour (the row stays up for hours); none inland or without a place. */
export function useTideNow(on: boolean): TidesPartState | null {
  const s = settings.use();
  const place = mainTidePlace(s);
  const data = useTides(place, 30 * 60_000, on);
  if (!on || !data || data === "none" || data === "error") return null;
  const now = Date.now();
  const state = tideState(data.points, now);
  const next = nextExtreme(data.points, now);
  return state && next ? { state, next, offset: clockOffsetSec(s.tides.clock, data.offset, next.at), ...(place?.name ? { name: place.name } : {}) } : null;
}

/** "Putian ↓ Tief 14:32": the place first, whichever place the row follows. */
export function tidesCaption(state: TidesPartState): string {
  // Short enough for the capsule in every language: an arrow for the water's direction, the turn in one word,
  // its time on the chosen clock. The long form truncated the time away in English ("Low ti…").
  const arrow = state.state === "rising" ? "↑" : state.state === "falling" ? "↓" : "→";
  const turn = state.next.kind === "high" ? t("Hoch") : t("Tief");
  return `${state.name ? `${state.name} ` : ""}${arrow} ${turn} ${formatTimeAt(state.next.at, state.offset)}`;
}

const ICON = 14, GAP = 4, MAX = 190;

/** Room for the icon and the caption. */
export const tidesWidth = (caption: string) => ICON + GAP + Math.min(MAX, measureText(caption));

/** The tide in the closed row; a click opens the Tides tool (parts.ts partTool). */
export function TidesPart({ caption }: { caption: string }) {
  const color = useHue("blue");
  return (
    <span className="flex items-center whitespace-nowrap text-footnote font-medium text-label" style={{ gap: GAP, width: tidesWidth(caption) }} title={caption}>
      <Waves size={ICON} weight="bold" className="shrink-0" style={color ? { color } : undefined} />
      <span className="truncate" style={{ maxWidth: MAX }}>
        {caption}
      </span>
    </span>
  );
}
