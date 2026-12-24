import { ArrowClockwise, Bed, HardDrives, Lock, Monitor, Power } from "../../ui/iconset";
import { t } from "../../i18n";
import type { OverviewPowerAction } from "./powerActions";
import type { PowerRefusal } from "./store";

const icons = { lock: Lock, displayOff: Monitor, sleep: Bed, hibernate: HardDrives, restart: ArrowClockwise, shutdown: Power };

export function powerButtonInfo(id: OverviewPowerAction) {
  const label = {
    lock: () => t("Sperren"),
    displayOff: () => t("Bildschirme ausschalten"),
    sleep: () => t("Energie sparen"),
    hibernate: () => t("Ruhezustand"),
    restart: () => t("Neu starten"),
    shutdown: () => t("Herunterfahren"),
  };
  return { icon: icons[id], label: label[id](), confirm: id !== "lock" && id !== "displayOff" };
}

/** What a rejected command says, by the codes of services.ts and quick.rs. */
export function failure(e: unknown): string {
  const code = String(e);
  if (code === "denied") return t("Vom System nicht erlaubt");
  if (code === "settings") return t("In den Windows-Einstellungen ändern");
  return t("Das hat nicht geklappt");
}

/** A refused action on one line: "Shut down: Not allowed by the system". */
export function refusedText({ action, error }: PowerRefusal): string {
  return `${powerButtonInfo(action).label}: ${failure(error)}`;
}
