import { Drop } from "../../../ui/iconset";
import { t } from "../../../i18n";
import { formatTimeAt } from "../../../lib/format";
import { measureText } from "../measure";
import { useHue } from "../../../features/themes/hues";
import { useTides } from "../../../features/tides/store";
import { mainTidePlace } from "../../../features/tides/places";
import { settings } from "../../../settings/store";
import { nextExtreme, tideState, type TideExtreme } from "../../../features/tides/tide";

/** What the closed row and the bar's widget show: the water coming in or going out, and the next turn. */
export interface TidesPartState {
  state: "rising" | "falling" | "still";
  next: TideExtreme;
  /** The place's name, only while several are tracked, so the row says whose tide this is. */
  name?: string;
  /** The place's UTC offset in seconds, so the turn reads on its clock. */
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
  return state && next ? { state, next, offset: data.offset, ...(s.tides.places.length > 1 && place ? { name: place.name } : {}) } : null;
}

/** "Flut · Hochwasser 14:32", with the place first while several are tracked. */
export function tidesCaption(state: TidesPartState): string {
  // Short enough for the capsule in every language: an arrow for the water's direction, the turn in one word,
  // its time on the place's clock. The long form truncated the time away in English ("Low ti…").
  const arrow = state.state === "rising" ? "↑" : state.state === "falling" ? "↓" : "→";
  const turn = state.next.kind === "high" ? t("Hoch") : t("Tief");
  return `${state.name ? `${state.name} ` : ""}${arrow} ${turn} ${formatTimeAt(state.next.at, state.offset)}`;
}

const ICON = 14, GAP = 4, MAX = 190;

/** Room for the icon and the caption. */
export const tidesWidth = (caption: string) => ICON + GAP + Math.min(MAX, measureText(caption));

/** The tide in the closed row; a click opens the Tides tool (parts.ts partTool). */
export function TidesPart({ caption }: { state?: TidesPartState; caption: string }) {
  const color = useHue("blue");
  return (
    <span className="flex items-center whitespace-nowrap text-footnote font-medium text-label" style={{ gap: GAP, width: tidesWidth(caption) }} title={caption}>
      <Drop size={ICON} weight="fill" className="shrink-0" style={color ? { color } : undefined} />
      <span className="truncate" style={{ maxWidth: MAX }}>
        {caption}
      </span>
    </span>
  );
}
