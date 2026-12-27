import { useEffect, useState } from "react";
import { settings, updateSettings } from "../../settings/store";
import { Button, Group, Row, Select, Switch, TextField } from "../../ui/controls";
import { capture } from "../../platform/services";
import { SecretRow } from "../settings/SettingsView";
import { lang, locale, t } from "../../i18n";
import { modelCode } from "../now-playing/offline";
import { noWinApis } from "../../platform/native";
import { HotkeyRow } from "../window/WindowSettings";
import { CARD_MAXES, CARD_SPEEDS, LANGS } from "./logic";

/**
 * Settings > Tools: the Translate tool's target language, DeepL API key (#207), and the provider set in Ask.
 * Always shown: translating the selection by shortcut uses the same settings with the tool itself off.
 */
export function TranslateSettings() {
  const s = settings.use();
  const names = new Intl.DisplayNames([lang()], { type: "language" });
  const nameOf = (code: string) => {
    const name = names.of(code) ?? code;
    return name.charAt(0).toLocaleUpperCase(locale()) + name.slice(1);
  };
  const own = modelCode(lang());
  const set = (patch: Partial<typeof s.translate>) => updateSettings((cur) => ({ translate: { ...cur.translate, ...patch } }));
  return (
    <Group id="settings-translate" title={t("Übersetzen")}>
      <Row icon="language" label={t("Zielsprache")} hint={t("Wohin das Tool übersetzt, solange du dort keine andere wählst")}>
        <Select
          value={LANGS.includes(s.translate.target) ? s.translate.target : ""}
          options={[
            { value: "", label: t("Sprache von Crest ({name})", { name: nameOf(LANGS.includes(own) ? own : "en") }) },
            ...LANGS.map((code) => ({ value: code, label: nameOf(code) })),
          ]}
          onChange={(target) => set({ target })}
        />
      </Row>
      <Row icon="translate" label={t("DeepL nutzen")} hint={t("Übersetzt mit deinem eigenen DeepL-API-Schlüssel (Free oder Pro). Der Text geht dann an DeepL.")}>
        <Switch label={t("DeepL nutzen")} checked={s.translate.deepl} onChange={(deepl) => set({ deepl })} />
      </Row>
      {s.translate.deepl && (
        <SecretRow
          icon="key"
          name="translate.deepl"
          label={t("DeepL-API-Schlüssel")}
          hint={t("Free-Schlüssel enden auf :fx, Pro-Schlüssel werden automatisch erkannt")}
        />
      )}
      <Row icon="cloud" label={t("Anbieter von Ask nutzen")} hint={t("Fehlt das Modell für zwei Sprachen, übersetzt der in Ask eingestellte Anbieter. Der Text geht dann an ihn.")}>
        <Switch label={t("Anbieter von Ask nutzen")} checked={s.translate.provider} onChange={(provider) => set({ provider })} />
      </Row>
      {s.translate.provider && (
        <Row icon="smart_toy" label={t("Modell zum Übersetzen")} hint={t("Leer gelassen wird das Modell aus Ask verwendet. Ein eigenes Modell hier gilt nur fürs Übersetzen und muss vom selben Anbieter stammen.")}>
          <TextField value={s.translate.model} onChange={(model) => set({ model })} placeholder={t("Modell aus Ask")} width="w-48" />
        </Row>
      )}
      {!noWinApis && <HotkeyRow kind="translateSelection" icon="translate" />}
      {!noWinApis && <HotkeyRow kind="translateOcr" icon="screen_search_desktop" />}
      {!noWinApis && <OcrPacks nameOf={nameOf} />}
      {!noWinApis && (
        <Row icon="visibility" label={t("Auswahl direkt lesen")} hint={t("Liest die markierte Stelle über die Barrierefreiheit von Windows, ohne die Zwischenablage zu verwenden. Schlägt das fehl, wird kopiert und der alte Zwischenablagetext wiederhergestellt.")}>
          <Switch label={t("Auswahl direkt lesen")} checked={s.translate.uia} onChange={(uia) => set({ uia })} />
        </Row>
      )}
      {!noWinApis && (
        <Row icon="content_copy" label={t("Zweimal Strg+C übersetzt")} hint={t("Zweimal hintereinander kopieren löst die Auswahlübersetzung in der Notch aus")}>
          <Switch label={t("Zweimal Strg+C übersetzt")} checked={s.translate.doubleCopy} onChange={(doubleCopy) => set({ doubleCopy })} />
        </Row>
      )}
      <Row icon="keyboard" label={t("Übersetzung in der Notch")} hint={t("Maximale Zeichenzahl der Übersetzung, die in der Notch durchläuft; der ganze Text steht im Werkzeug")}>
        <Select
          value={String(s.translate.cardMax)}
          options={CARD_MAXES.map((n) => ({ value: String(n), label: t("bis {n} Zeichen", { n }) }))}
          onChange={(v) => set({ cardMax: Number(v) })}
        />
      </Row>
      <Row icon="speed" label={t("Laufgeschwindigkeit in der Notch")} hint={t("Wie schnell die Übersetzung durch die geschlossene Notch läuft")}>
        <Select
          value={String(s.translate.cardSpeed)}
          options={CARD_SPEEDS.map((n) => ({ value: String(n), label: t(n === 16 ? "Langsam" : n === 40 ? "Schnell" : "Normal") }))}
          onChange={(v) => set({ cardSpeed: Number(v) })}
        />
      </Row>
    </Group>
  );
}

/** The OCR packs on offer: capability tag, the tags Windows reports once installed, and the name to show. */
const OCR_PACKS: { tag: string; installed: string[]; name: string }[] = [
  { tag: "en-US", installed: ["en"], name: "en" },
  { tag: "ja-JP", installed: ["ja"], name: "ja" },
  { tag: "ko-KR", installed: ["ko"], name: "ko" },
  { tag: "de-DE", installed: ["de"], name: "de" },
  { tag: "fr-FR", installed: ["fr"], name: "fr" },
  { tag: "es-ES", installed: ["es"], name: "es" },
  { tag: "ru-RU", installed: ["ru"], name: "ru" },
  { tag: "zh-CN", installed: ["zh-hans", "zh-cn", "zh-sg"], name: "zh-Hans" },
  { tag: "zh-TW", installed: ["zh-hant", "zh-tw", "zh-hk", "zh-mo"], name: "zh-Hant" },
];

/** Windows' OCR language packs: which of the common ones are installed, a download for the rest, and a removal. */
function OcrPacks({ nameOf }: { nameOf: (code: string) => string }) {
  const [installed, setInstalled] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [pickedRemove, setPickedRemove] = useState("");
  const load = () => capture.ocrLanguages().then(setInstalled, () => setInstalled([]));
  useEffect(() => {
    void load();
  }, []);
  const has = (pack: (typeof OCR_PACKS)[number]) =>
    installed?.some((tag) => pack.installed.some((prefix) => tag.toLowerCase() === prefix || tag.toLowerCase().startsWith(`${prefix}-`))) ?? false;
  const change = (tag: string, remove: boolean) => {
    setBusy(tag);
    setError(null);
    (remove ? capture.ocrRemove(tag) : capture.ocrInstall(tag))
      .then(load)
      .catch((e: unknown) =>
        setError(
          e === "busy"
            ? t("Ein Sprachpaket wird bereits installiert oder entfernt")
            : e === "cancelled"
              ? t(remove ? "Deinstallation abgebrochen" : "Installation abgebrochen")
            : t(remove ? "Das Sprachpaket wurde nicht entfernt" : "Das Sprachpaket wurde nicht installiert"),
        ),
      )
      .finally(() => setBusy(null));
  };
  const have = installed === null ? [] : OCR_PACKS.filter(has);
  const missing = installed === null ? [] : OCR_PACKS.filter((pack) => !has(pack));
  const choice = missing.some((pack) => pack.tag === picked) ? picked : (missing[0]?.tag ?? "");
  const removeChoice = have.some((pack) => pack.tag === pickedRemove) ? pickedRemove : (have[0]?.tag ?? "");
  return (
    <>
      <Row
        icon="screen_search_desktop"
        label={t("OCR-Sprachpakete")}
        hint={t("Sprachen, die Windows im Bildschirmbereich lesen kann. Ein fehlendes Paket lädt Windows herunter; dafür fragt es nach Administratorrechten.")}
      />
      {installed !== null && (
        <Row
          label={
            <span className="text-label-2" title={have.length > 0 ? have.map((pack) => nameOf(pack.name)).join(", ") : undefined}>
              {t("Installiert: {count}", { count: have.length })}
            </span>
          }
        >
          <div className="flex flex-col items-end gap-2">
            {missing.length > 0 && (
              <div className="flex items-center gap-2">
                <Select
                  value={choice}
                  options={missing.map((pack) => ({ value: pack.tag, label: nameOf(pack.name) }))}
                  onChange={setPicked}
                  disabled={busy !== null}
                />
                <Button disabled={busy !== null || !choice} onClick={() => change(choice, false)}>
                  {busy !== null ? t("Wird geladen …") : t("Laden")}
                </Button>
              </div>
            )}
            {have.length > 0 && (
              <div className="flex items-center gap-2">
                <Select
                  value={removeChoice}
                  options={have.map((pack) => ({ value: pack.tag, label: nameOf(pack.name) }))}
                  onChange={setPickedRemove}
                  disabled={busy !== null}
                />
                <Button disabled={busy !== null || !removeChoice} onClick={() => change(removeChoice, true)}>
                  {busy !== null ? t("Wird geladen …") : t("Entfernen")}
                </Button>
              </div>
            )}
          </div>
        </Row>
      )}
      {error && (
        <Row label="">
          <span className="text-orange">{error}</span>
        </Row>
      )}
    </>
  );
}
