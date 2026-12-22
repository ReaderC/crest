// What a bar's items can open in its panel, which the bar loads ahead in idle time (window/main.tsx). Pure, so it is tested alone.

import type { TaskbarSettings } from "./model.ts";
import { opensInBar } from "./panelModel.ts";
import { isTool, isWidget, shownZones, toolOf, weatherWanted, widgetPanel, widgetTool, type ToolSwitch } from "./widgets.ts";

/**
 * The tools whose views this bar's panel can show, from the items it draws (TaskbarWindow.tsx): a widget's tool, the clock's Notices
 * and Calendar, the crypto widget's Depot, the weather of the clock or the date, a tool button's tool, the panel's tools only, and
 * whether Stato or Device batteries can open the quick panel. Widgets and tool buttons show on the primary bar only, the clock also
 * on the others with Clock on all screens.
 */
export function barOpens(t: TaskbarSettings, tools: readonly ToolSwitch[], primary: boolean): { tools: string[]; quick: boolean } {
  const zones = shownZones(t.zones, tools);
  const out = new Set<string>();
  let quick = false;
  for (const id of [...zones.left, ...zones.center, ...zones.right]) {
    if (id === "status") quick = true;
    if (isTool(id) && primary) out.add(toolOf(id));
    if (!isWidget(id) || !(primary || (id === "clock" && t.clockAll))) continue;
    const panel = widgetPanel(id);
    if (panel === "clock") out.add("notices").add("calendar");
    if (panel === "crypto") out.add("trading");
    if (panel === "quick") quick = true;
    const tool = widgetTool(id);
    if (tool) out.add(tool);
    if (primary && weatherWanted([id], t.variants)) out.add("weather");
  }
  return { tools: [...out].filter((tool) => opensInBar({ kind: "tool", tool })), quick };
}
