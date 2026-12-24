import { Robot } from "../../../ui/iconset";
import { t } from "../../../i18n";
import { measureText } from "../measure";
import type { AgentsPartState } from "./agents-part-state";
import type { Phase } from "../../../features/agents/sessions";

const ICON = 14, GAP = 4, MAX = 150;

/** The panel's state words (AgentsView), for the phases the part shows. */
const LABEL: Partial<Record<Phase, string>> = { waiting: "Braucht dich", failed: "Fehlgeschlagen", working: "Arbeitet", idle: "Leerlauf" };
const TONE: Partial<Record<Phase, string>> = { waiting: "text-orange", failed: "text-red", working: "text-link", idle: "text-label-2" };

/** "Muse · Needs you", with a count when more sessions share the state. */
export function agentsCaption(state: AgentsPartState): string {
  const base = `${state.title} · ${t(LABEL[state.phase] ?? "Unbekannt")}`;
  return state.count > 1 ? `${base} (${state.count})` : base;
}

/** Room for the icon and the caption. */
export const agentsWidth = (caption: string) => ICON + GAP + Math.min(MAX, measureText(caption));

/** The most urgent agent session in the closed row; a click opens the Agents tool (parts.ts partTool). */
export function AgentsPart({ state, caption }: { state: AgentsPartState; caption: string }) {
  return (
    <span className="flex items-center whitespace-nowrap text-footnote font-medium text-label" style={{ gap: GAP, width: agentsWidth(caption) }} title={caption}>
      <Robot size={ICON} weight="bold" className={`shrink-0 ${TONE[state.phase] ?? "text-label-2"}`} />
      <span className="truncate" style={{ maxWidth: MAX }}>
        {caption}
      </span>
    </span>
  );
}
