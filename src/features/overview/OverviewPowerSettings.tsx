import { useContext, useState } from "react";
import { Reorder } from "motion/react";
import { springs } from "../../design/motion";
import { settings, updateSettings } from "../../settings/store";
import { SearchIndexContext } from "../settings/searchIndex";
import { Row, Switch } from "../../ui/controls";
import { DotsSixVertical } from "../../ui/iconset";
import { t } from "../../i18n";
import { noWinApis } from "../../platform/native";
import { useQuick } from "./QuickControls";
import { reorderOverviewPowerButtons, supportsOverviewPowerButton, type OverviewPowerAction, type OverviewPowerButton } from "./powerActions";
import { powerButtonInfo } from "./powerButtonInfo";

export function OverviewPowerSettings() {
  const { overview, overviewPowerButtons } = settings.use().productivity;
  const [dragging, setDragging] = useState<OverviewPowerAction | null>(null);
  // The search's hidden copy reads the heading alone, so it does not ask every 4 seconds which buttons there are.
  const indexed = useContext(SearchIndexContext);
  const [quick] = useQuick(overview.controls && !noWinApis && !indexed);
  const hibernateAvailable = quick?.hibernate === true;
  if (!overview.controls) return null;

  const shown = overviewPowerButtons.filter(({ id }) => supportsOverviewPowerButton(id, !noWinApis, hibernateAvailable));
  const change = (edit: (buttons: OverviewPowerButton[]) => OverviewPowerButton[]) =>
    updateSettings(({ productivity }) => ({
      productivity: { ...productivity, overviewPowerButtons: edit(productivity.overviewPowerButtons) },
    }));
  const reorder = (ids: OverviewPowerAction[]) => change((buttons) =>
    reorderOverviewPowerButtons(buttons, ids, !noWinApis, hibernateAvailable),
  );

  return (
    <div>
      <Row icon="power_settings_new" label={t("Ein-/Aus-Schaltflächen")} />
      <Reorder.Group as="div" axis="y" values={shown.map(({ id }) => id)} onReorder={reorder} className="divide-y divide-separator">
        {shown.map(({ id, visible }) => {
          const { icon: Icon, label } = powerButtonInfo(id);
          return (
            <Reorder.Item
              key={id}
              value={id}
              as="div"
              transition={springs.snappy}
              onDragStart={() => setDragging(id)}
              onDragEnd={() => setDragging(null)}
              whileDrag={{ scale: 1.02 }}
              className={`group relative flex h-9 cursor-grab items-center gap-2.5 px-3 active:cursor-grabbing ${
                dragging === id ? "z-10 rounded-[10px] bg-elevated shadow-[0_6px_18px_rgb(0_0_0/0.45)] material:shadow-level4 m3-dragged" : ""
              }`}
            >
              <DotsSixVertical size={13} weight="bold" className="-ms-1 text-label-4 transition-colors group-hover:text-label-3" />
              <Icon size={15} weight="bold" className={visible ? "text-label-2" : "text-label-4"} />
              <span className={`flex-1 select-none text-body ${visible ? "text-label" : "text-label-3"}`}>{label}</span>
              <div onPointerDown={(e) => e.stopPropagation()}>
                <Switch label={label} checked={visible} onChange={(on) => change((buttons) =>
                  buttons.map((button) => button.id === id ? { ...button, visible: on } : button)
                )} />
              </div>
            </Reorder.Item>
          );
        })}
      </Reorder.Group>
    </div>
  );
}
