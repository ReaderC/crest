import { useEffect, useState } from "react";
import { ArrowClockwise, LockSimple } from "../../../ui/iconset";
import { t } from "../../../i18n";
import { taskbar } from "../../../platform/services";
import { NetGlyph } from "../../../ui/glyphs";
import { RadioSwitch, type SwitchJob } from "../../overview/QuickControls";
import { panel, panelHeld } from "../panel";
import { PAGE_ROW, PASSWORD_ROW } from "../panelModel";
import { afterConnect, merged, wifiAction, wifiView, type WifiList, type WifiNetwork } from "../quickPages";
import { barsGlyph } from "../statusModel";
import { QuickPageFrame, away } from "./QuickPage";

// Material greys a disabled button out as controls.tsx's buttons do, instead of a tonal one at 40 %.
const BUTTON = "pressable shrink-0 rounded-full px-2.5 py-1 text-footnote font-medium text-label-2 bg-fill-1 hover:bg-fill-2 hover:text-label disabled:opacity-40 material:bg-secondary-container material:text-on-secondary-container material:hover:bg-secondary-container material:hover:text-on-secondary-container material:disabled:bg-fill-2 material:disabled:text-label-4 material:disabled:opacity-100";

/**
 * The scan started as the pointer reaches the Wi-Fi tile's chevron, so the page that opens a moment later finds it under way: a
 * scan takes about 4 s on the radio. Started by the user's gesture only, never on a timer nor on every panel open, as a scan can
 * break up Bluetooth audio (#48).
 */
let pending: Promise<WifiList> | null = null;
/** The last list in this run: the page draws it in its first frame, and its scan then updates the rows in place. */
let last: WifiList | null = null;
export function prescanWifi(): void {
  if (pending) return;
  pending = taskbar.wifiScan(true).then((l) => (last = l)).finally(() => (pending = null));
  pending.catch(() => {});
  // What Windows lists already, for that first frame.
  taskbar.wifiScan(false).then((l) => (last = merged(last, l)), () => {});
}
/** How often the page reads Windows' own list again while a scan runs: it fills within a second, the scan's answer takes about 4 s. */
const REREAD_MS = 600;

/** The network a connect or a disconnect waits on, and which of the two, for its row's caption. */
type Busy = { ssid: string; disconnect: boolean };

/** The quick panel's Wi-Fi page: the networks nearby once Windows' location consent is given, joined with a click or a password. */
export function WifiPage({ on, job }: { on: boolean; job: SwitchJob }) {
  // Only a list with networks: a refusal, a missing adapter or an empty scan may be over by now, so after one the page searches.
  const [list, setList] = useState<WifiList | null>(() => (last?.networks.length ? last : null));
  const [failed, setFailed] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  // The network whose password row is open, and the one connecting or disconnecting.
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const view = wifiView(on, list, failed);

  // Resolves once the list or its failure is in, never rejected: `settle` waits on it. A scan joins the one already under way and its
  // list replaces the one shown; without one Windows' own list updates it. Only a scan spins the refresh icon: a reread after a
  // connect may land while one still runs.
  const read = (scan: boolean) => {
    if (scan) setScanning(true);
    return (scan ? (pending ?? taskbar.wifiScan(true)) : taskbar.wifiScan(false))
      .then((l) => {
        last = scan ? l : merged(last, l);
        setList(last);
        setFailed(null);
        setNote(null);
      })
      .catch((e) => {
        const code = String(e);
        setFailed(code);
        // The last list stays on screen (wifiView), so the failure shows as the footer's note.
        if (last?.networks.length && code !== "settings") setNote(afterConnect(code).note);
      })
      .finally(() => {
        if (scan) setScanning(false);
      });
  };

  // Each time the page sees the radio on, as it opens or when it comes on while the page is open, it scans once: a user's action,
  // never a timer (#48).
  useEffect(() => {
    if (!on) return;
    void read(true);
  }, [on]);

  // While a scan runs, the networks Windows already knows show at once and those it finds as they come: reading its list scans nothing.
  useEffect(() => {
    if (!scanning) return;
    let over = false;
    let timer = 0;
    const reread = async () => {
      const l = await taskbar.wifiScan(false).catch(() => null);
      if (over) return;
      if (l) setList((last = merged(last, l)));
      timer = window.setTimeout(reread, REREAD_MS);
    };
    void reread();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [scanning]);

  useEffect(() => () => panelHeld.set(false), []);
  // Held while Windows' prompt is open: a second click would ask again and the first answer would end the hold.
  const asking = panelHeld.use();
  const allow = () => {
    if (panelHeld.get()) return;
    panelHeld.set(true);
    setNote(null);
    taskbar
      .wifiAllow()
      // Not waiting for the scan: the focus comes back as the prompt closes.
      .then((a) => (a === "allowed" ? void read(true) : setList({ state: "denied", networks: [] })))
      // The "ask" list stays on screen, so the failure shows as the footer's note.
      .catch((e) => setNote(afterConnect(String(e)).note))
      .finally(() => {
        // Only while this page still waits in an open panel: closed meanwhile, the keyboard stays where the user put it.
        if (panelHeld.get() && panel.get()) void taskbar.wifiFocus();
        panelHeld.set(false);
      });
  };

  const settle = (n: WifiNetwork, call: Promise<void>, disconnect = false) => {
    setBusy({ ssid: n.ssid, disconnect });
    setNote(null);
    setOpen(null);
    call
      // Busy until the list after the call lands: cleared before it, the row would show its old state for a moment.
      .then(() => read(false))
      .catch((e) => {
        const code = String(e);
        const a = afterConnect(code);
        setNote(a.note);
        // Windows may have left the network in use for the one cancelled: the list says what is joined now.
        if (code === "cancelled") return read(false);
        // Out of time it may have joined another (#301). The row is free without waiting for that read, whose list clears the note.
        if (code === "timeout") void read(false).then(() => setNote(a.note));
        if (a.password) setOpen(n.ssid);
        if (a.settings) away(() => taskbar.settings("wifi"));
      })
      .finally(() => setBusy(null));
  };
  const connect = (n: WifiNetwork, password: string | null) => settle(n, taskbar.wifiConnect(n.ssid, password));

  const line = (text: string) => <p className="px-1 text-footnote text-label-2">{text}</p>;
  return (
    <QuickPageFrame
      title={t("WLAN")}
      actions={
        <>
          <button
            aria-label={t("Aktualisieren")}
            title={t("Aktualisieren")}
            disabled={!on || scanning || (list !== null && list.state !== "allowed")}
            onClick={() => read(true)}
            className="pressable flex size-8 shrink-0 items-center justify-center rounded-full text-label-2 hover:bg-fill-2 hover:text-label disabled:opacity-40"
          >
            <ArrowClockwise size={15} weight="regular" className={scanning ? "animate-spin" : undefined} />
          </button>
          <RadioSwitch kind="wifi" on={on} job={job} />
        </>
      }
      note={note ? t(note) : job.note}
      footer={{ label: t("Weitere WLAN-Einstellungen"), onClick: () => away(() => taskbar.settings("wifi")) }}
    >
      {view === "off" && line(t("WLAN ist ausgeschaltet"))}
      {view === "loading" && line(t("Netzwerke werden gesucht …"))}
      {view === "failed" && line(t("Das hat nicht geklappt"))}
      {view === "ask" && (
        <div className="flex flex-col items-start gap-2">
          {line(t("Windows fragt einmal nach dem Standortzugriff, bevor Crest Netzwerke in der Nähe zeigen kann."))}
          <button disabled={asking} onClick={allow} className={BUTTON}>
            {t("Netzwerke in der Nähe anzeigen")}
          </button>
        </div>
      )}
      {view === "denied" && (
        <div className="flex flex-col items-start gap-2">
          {line(t("Der Standortzugriff ist für Crest aus, daher bleiben die Netzwerke verborgen."))}
          <button onClick={() => away(() => taskbar.settings("location"))} className={BUTTON}>
            {t("In den Einstellungen erlauben")}
          </button>
        </div>
      )}
      {view === "none" && line(t("Kein WLAN-Adapter"))}
      {view === "settings" && line(t("In den Windows-Einstellungen ändern"))}
      {view === "empty" && line(t("Keine Netzwerke gefunden"))}
      {view === "list" &&
        list?.networks.map((n) => (
          <div key={n.ssid}>
            <NetworkRow
              n={n}
              busy={busy}
              onClick={() => {
                const a = wifiAction(n);
                if (a === "connect") connect(n, null);
                else if (a === "password") setOpen(open === n.ssid ? null : n.ssid);
                else if (a === "settings") away(() => taskbar.settings("wifi"));
              }}
              onDisconnect={() => settle(n, taskbar.wifiDisconnect(), true)}
              onCancel={() => void taskbar.wifiCancel().catch(() => {})}
            />
            {open === n.ssid && <PasswordRow onConnect={(p) => connect(n, p)} onCancel={() => setOpen(null)} />}
          </div>
        ))}
    </QuickPageFrame>
  );
}

/** A network: its signal, its name and how it is joined; the one in use with its Disconnect button, the one connecting with its
 * Cancel button (#174), the others a button. */
function NetworkRow({ n, busy, onClick, onDisconnect, onCancel }: { n: WifiNetwork; busy: Busy | null; onClick: () => void; onDisconnect: () => void; onCancel: () => void }) {
  const caption =
    busy?.ssid === n.ssid
      ? busy.disconnect
        ? t("Verbindung wird getrennt …")
        : t("Verbindung wird hergestellt …")
      : n.connected
        ? t("Verbunden")
        : n.kind === "enterprise"
          ? t("In den Windows-Einstellungen verbinden")
          : n.kind === "personal"
            ? t("Gesichert")
            : t("Ungesichert");
  const body = (
    <>
      <NetGlyph glyph={barsGlyph(n.bars)} size={16} className="shrink-0 text-label" />
      <span className="flex min-w-0 flex-1 flex-col items-start">
        <span className="w-full truncate text-start text-footnote font-medium text-label">{n.ssid}</span>
        <span className="flex w-full items-center gap-1 text-caption text-label-3">
          {n.kind !== "open" && <LockSimple size={12} weight="regular" className="shrink-0" />}
          <span className="truncate">{caption}</span>
        </span>
      </span>
    </>
  );
  const row = "flex w-full items-center gap-2.5 rounded-[10px] px-2 material:rounded-full";
  if (busy?.ssid === n.ssid && !busy.disconnect)
    return (
      <div className={row} style={{ height: PAGE_ROW }}>
        {body}
        <button onClick={onCancel} className={BUTTON}>
          {t("Abbrechen")}
        </button>
      </div>
    );
  if (n.connected)
    return (
      <div className={row} style={{ height: PAGE_ROW }}>
        {body}
        <button disabled={busy !== null} onClick={onDisconnect} className={BUTTON}>
          {t("Trennen")}
        </button>
      </div>
    );
  return (
    <button disabled={busy !== null} onClick={onClick} className={`${row} hover:bg-fill-1 disabled:hover:bg-transparent`} style={{ height: PAGE_ROW }}>
      {body}
    </button>
  );
}

/** The password of a new network, typed under its row. `value` is the only place it lives: gone once sent or when the row closes. */
function PasswordRow({ onConnect, onCancel }: { onConnect: (password: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState("");
  const submit = () => {
    const v = value;
    setValue("");
    onConnect(v);
  };
  return (
    <div className="flex items-center gap-2 ps-[34px] pe-2" style={{ height: PASSWORD_ROW }}>
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        autoFocus
        aria-label={t("Passwort")}
        placeholder={t("Passwort")}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && value) submit();
          if (e.key === "Escape") {
            // BarPanel's Esc closes the panel unless the key was taken: here it closes only the row.
            e.preventDefault();
            onCancel();
          }
        }}
        // Material's outlined field: the 2 px border at focus takes a pixel of the padding, so the text stays put.
        className="h-8 min-w-0 flex-1 rounded-[8px] bg-fill-1 px-2.5 text-footnote text-label outline-none focus:ring-1 focus:ring-separator material:bg-transparent material:border material:border-label-3 material:focus:border-2 material:focus:border-primary material:focus:ring-0 material:focus:px-[9px]"
      />
      <button disabled={!value} onClick={submit} className={BUTTON}>
        {t("Verbinden")}
      </button>
    </div>
  );
}
