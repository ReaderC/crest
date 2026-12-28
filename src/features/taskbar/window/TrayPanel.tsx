import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useEffect } from "react";
import { t } from "../../../i18n";
import { isNative } from "../../../platform/native";
import { settings } from "../../../settings/store";
import { fitIcon, trayIcon } from "../model";
import { trayFolded, trayState } from "../tray";
import { closePanel, panelHeld } from "../panel";
import { scrollFade } from "../panelModel";
import { splitTray } from "../trayModel";
import { TrayPicture, trayButton, trayEnter, trayLeave } from "./Tray";

/**
 * The tray's hidden icons in the panel above the bar, sized by TRAY_SIZE: five to a row at the bar's icon size, scrolling past four
 * rows, in the order of `trayHidden` first, each taking the clicks as on the bar, dragged onto it to keep it there and among the others
 * to move it; every icon while the bar has folded the tray (trayFolded). A line instead while no icon is hidden. Its box
 * (`data-tray-panel`) is where an icon dragged off the bar is hidden, at the cell (`data-tray-slot`) it is let go on.
 * A right click on an icon holds the panel open while the app's menu has the focus (panelHeld), until the next press in the page or Esc,
 * or until Rust says the menu is over (`taskbar://menu-end`: its last pop-up closed, or another program came to the front), which
 * closes it.
 */
export function TrayPanel() {
  const { icons } = trayState.use();
  const { trayShown, trayHidden, height, iconSize } = settings.use().taskbar;
  const hidden = trayFolded.use() ? icons : splitTray(icons, trayShown, trayHidden).hidden;
  const size = fitIcon(height, iconSize);
  useEffect(() => trayLeave, []);
  useEffect(() => {
    const release = () => panelHeld.set(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && release();
    // The right click's own pointerdown comes before its contextmenu, so it never ends the hold it starts.
    addEventListener("pointerdown", release);
    addEventListener("keydown", onKey);
    // This bar's window only: a right click on another bar's tray waits on its own menu.
    const offEnd = isNative
      ? getCurrentWebviewWindow().listen("taskbar://menu-end", () => {
          if (!panelHeld.get()) return;
          release();
          closePanel();
        })
      : null;
    return () => {
      removeEventListener("pointerdown", release);
      removeEventListener("keydown", onKey);
      void offEnd?.then((off) => off());
      release();
    };
  }, []);
  if (!hidden.length)
    return (
      <p data-tray-panel className="flex h-full items-center justify-center px-5 text-center text-caption text-label-3">
        {t("Keine ausgeblendeten Symbole")}
      </p>
    );
  return (
    <div data-tray-panel className={`grid h-full grid-cols-5 content-start overflow-y-auto p-3 [scrollbar-width:none] ${scrollFade(hidden.length)}`} style={{ gridAutoRows: size + 16 }}>
      {hidden.map((icon, i) => (
        <button
          key={icon.key}
          data-tray-slot={i}
          aria-label={icon.tip || t("Infobereich")}
          title={icon.tip || undefined}
          {...trayButton(icon, "panel")}
          onPointerEnter={(e) => trayEnter(icon, e.currentTarget)}
          onPointerLeave={trayLeave}
          className="flex items-center justify-center rounded-[8px] outline-none hover:bg-fill-2 focus-visible:bg-fill-2 material:rounded-full pressable-wide"
        >
          <TrayPicture img={icon.img} size={trayIcon(size)} />
        </button>
      ))}
    </div>
  );
}
