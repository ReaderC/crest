import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../../i18n";
import { btIcon } from "../../../notch/row/status";
import { STATUS_ICON } from "../../../notch/row/statusIcons";
import { taskbar } from "../../../platform/services";
import { RadioSwitch, type SwitchJob } from "../../overview/QuickControls";
import { sizeQuickPage } from "../panel";
import { PAGE_ROW } from "../panelModel";
import { btLine, btRows, btView, type BtDevice } from "../quickPages";
import { sameAnswer } from "../quickMemory";
import { QuickPageFrame, away } from "./QuickPage";

/** The last list read, across opens: the page draws it (and opens at its size) while it reads again. */
let lastBt: BtDevice[] | null = null;
/** A read started as the pointer nears the chevron (prefetchBt), which the page that opens takes instead of reading again. */
let pending: Promise<BtDevice[]> | null = null;

/** Reads the devices as the pointer nears the Bluetooth chevron, so the page that opens has them, as prescanWifi does for the networks. */
export function prefetchBt(): void {
  if (pending) return;
  pending = taskbar.btDevices().finally(() => (pending = null));
  pending.then((d) => (lastBt = d), () => {});
}

/**
 * The quick panel's Bluetooth page: the paired devices, connected first with their battery, each opening Bluetooth in Settings. `on` is
 * null until the radios are known (pageRadios): opened from the Device batteries widget, the panel mounts fresh and has not read them yet.
 */
export function BluetoothPage({ on, job }: { on: boolean | null; job: SwitchJob }) {
  const [devices, setDevices] = useState<BtDevice[] | null>(lastBt);
  const [failed, setFailed] = useState(false);
  // A failed read keeps the last list.
  const read = (from = taskbar.btDevices()) =>
    void from.then(
      (d) => {
        lastBt = d;
        setDevices((was) => (sameAnswer(was, d) ? was : d));
        setFailed(false);
      },
      () => setFailed(true),
    );
  const view = btView(on, devices, failed);

  // Read when the page opens, whatever the radio (opened from the Device batteries widget, it is not read yet), taking the chevron's
  // read; again when its switch turns the radio on, and on each device the alerts hear: never at intervals.
  useEffect(() => read(pending ?? undefined), []);
  const was = useRef(on);
  useEffect(() => {
    if (on && was.current === false) read();
    was.current = on;
  }, [on]);
  useEffect(() => taskbar.onBluetooth(() => read()), []);

  // While it draws nothing the page keeps the rows it opened at (the last open's), so the panel heads once for its size.
  useLayoutEffect(() => {
    if (view !== "loading") sizeQuickPage("bluetooth", btRows(view, devices?.length ?? 0), 0);
  }, [view, devices]);

  return (
    <QuickPageFrame
      title={t("Bluetooth")}
      actions={<RadioSwitch kind="bluetooth" on={on === true} job={job} />}
      note={job.note}
      footer={{ label: t("Weitere Bluetooth-Geräte"), onClick: () => away(() => taskbar.settings("bluetooth")) }}
    >
      {view === "off" && <p className="px-1 text-footnote text-label-2">{t("Bluetooth ist ausgeschaltet")}</p>}
      {view === "failed" && <p className="px-1 text-footnote text-label-2">{t("Das hat nicht geklappt")}</p>}
      {view === "empty" && <p className="px-1 text-footnote text-label-2">{t("Keine gekoppelten Geräte")}</p>}
      {view === "list" &&
        devices?.map((d) => {
          const Icon = STATUS_ICON[btIcon(d.categories)];
          const line = btLine(d);
          return (
            <button
              key={d.id}
              onClick={() => away(() => taskbar.settings("bluetooth"))}
              className="flex w-full items-center gap-2.5 rounded-[10px] px-2 hover:bg-fill-1 material:rounded-full"
              style={{ height: PAGE_ROW }}
            >
              <Icon size={16} weight="regular" className={`shrink-0 ${d.connected ? "text-label" : "text-label-3"}`} />
              <span className="flex min-w-0 flex-1 flex-col items-start">
                <span className="w-full truncate text-start text-footnote font-medium text-label">{d.name}</span>
                {line && <span className="w-full truncate text-start text-caption text-label-3">{t(...line)}</span>}
              </span>
            </button>
          );
        })}
    </QuickPageFrame>
  );
}
