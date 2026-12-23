import { t } from "../../i18n";
import type { ReadingKey } from "../../notch/row/parts";
import { settings, updateSettings } from "../../settings/store";
import { Group, Row, Segmented, Select, SubSwitch, Switch } from "../../ui/controls";
import type { RowSymbol } from "../../ui/materialNames";
import { COLOR_SCHEMES, schemeColor, type ColorScheme } from "./levels";
import { gpuList } from "./store";
import { INTERVALS, normalizeRowInterval } from "./interval";
import { intervalLabel } from "./IntervalSwitch";

const schemeLabel: Record<ColorScheme, string> = { calm: "Ruhig", traffic: "Ampel", accent: "Akzent" };

const extras: { key: ReadingKey; label: string; hint: string; symbol: RowSymbol }[] = [
  { key: "power", label: "Leistung", hint: "Ganzer PC; geschätzt, wenn kein Messgerät da ist", symbol: "bolt" },
  { key: "battery", label: "Akku", hint: "Nur bei Laptops", symbol: "battery_full" },
  { key: "temp", label: "Temperatur", hint: "CPU, sonst GPU; erscheint, sobald ein Sensor antwortet", symbol: "thermometer" },
];

/** Hardware tool: colours, the GPU shown, and the opt-in readings of the closed row. */
export function SystemSettings() {
  const s = settings.use();
  const gpus = gpuList.use();
  const set = (patch: Partial<typeof s.system>) => updateSettings((cur) => ({ system: { ...cur.system, ...patch } }));
  // These can come and go with the hardware; the part stays non-empty through CPU, RAM, GPU or the network (Display, Content).
  const setReading = (key: ReadingKey, on: boolean) => updateSettings((cur) => ({ closed: { ...cur.closed, readings: { ...cur.closed.readings, [key]: on } } }));

  return (
    <Group title={t("Hardware")} id="settings-system">
      <Row icon="palette" label={t("Farben")} hint={t("Für die Werte im Tool und in der geschlossenen Notch")}>
        <Segmented
          id="system-colors"
          label={t("Farben")}
          value={s.system.colors}
          onChange={(colors) => set({ colors })}
          options={COLOR_SCHEMES.map((c) => ({
            value: c,
            label: (
              <span className="flex items-center gap-1.5">
                <span className="flex gap-0.5">
                  {([0, 1, 2] as const).map((l) => (
                    <span key={l} className="size-1.5 rounded-full" style={{ background: schemeColor(c, l) }} />
                  ))}
                </span>
                {t(schemeLabel[c])}
              </span>
            ),
          }))}
        />
      </Row>
      {gpus.length > 1 && (
        <Row icon="developer_board" label="GPU" hint={t("Auch per Klick auf die GPU-Zeile im Tool")}>
          <Select
            width="w-36"
            value={s.system.gpu ? `${s.system.gpuIndex}#${s.system.gpu}` : ""}
            onChange={(v) => {
              const at = v.indexOf("#");
              set(at < 0 ? { gpu: "", gpuIndex: 0 } : { gpu: v.slice(at + 1), gpuIndex: Number(v.slice(0, at)) });
            }}
            options={[
              { value: "", label: t("Automatisch") },
              // Two cards of one model are told apart by their order.
              ...gpus.map((g) => {
                const same = gpus.filter((x) => x.name === g.name), n = same.indexOf(g);
                return { value: `${n}#${g.name}`, label: same.length > 1 ? `${g.name} (${n + 1})` : g.name };
              }),
            ]}
          />
        </Row>
      )}
      {gpus.length > 1 && (
        <Row icon="layers" label={t("Alle GPUs zeigen")} hint={t("Eine Zeile pro GPU im Tool, statt per Klick zu wechseln")}>
          <Switch label={t("Alle GPUs zeigen")} checked={s.system.allGpus} onChange={(allGpus) => set({ allGpus })} />
        </Row>
      )}
      <Row icon="update" label={t("Aktualisierung")} hint={t("Werte in der geschlossenen Notch und auf der Leiste; automatisch alle 3 s, mit GPU alle 2 s")}>
        <Select
          width="w-36"
          value={String(s.system.rowInterval)}
          onChange={(v) => set({ rowInterval: normalizeRowInterval(v === "auto" ? v : Number(v)) })}
          options={[{ value: "auto", label: t("Automatisch") }, ...INTERVALS.map((n) => ({ value: String(n), label: intervalLabel(n) }))]}
        />
      </Row>
      {/* The switches below only add readings to the closed notch; the tool's own rows stay (#197). */}
      <Row icon="monitoring" label={t("In der geschlossenen Notch")} hint={t("Zusätzliche Werte im Teil „Auslastung“")} />
      {extras.map((e) => (
        <Row key={e.key} icon={e.symbol} label={t(e.label)} hint={t(e.hint)}>
          <div className="flex items-center gap-2">
            {e.key === "battery" && s.closed.readings.battery && (
              <SubSwitch
                label={t("Akku-Restzeit")}
                checked={s.closed.batteryTime}
                onChange={(batteryTime) => updateSettings((cur) => ({ closed: { ...cur.closed, batteryTime } }))}
              />
            )}
            <Switch label={t(e.label)} checked={s.closed.readings[e.key]} onChange={(on) => setReading(e.key, on)} />
          </div>
        </Row>
      ))}
    </Group>
  );
}
