import { settings, updateSettings } from "../../settings/store";
import { Group, Row, Select, Switch, TextField } from "../../ui/controls";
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
