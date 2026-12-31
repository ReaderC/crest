import type { ReactNode } from "react";
import { settings, updateSettings } from "../../settings/store";
import { Group, Row, Select, Switch } from "../../ui/controls";
import { SecretRow } from "../settings/SettingsView";
import { lang, locale, t } from "../../i18n";
import { modelCode } from "../now-playing/offline";
import { noWinApis } from "../../platform/native";
import { HotkeyField } from "../window/WindowSettings";
import { CARD_MAXES, CARD_SPEEDS } from "./cardLimits";
import { LANGS } from "./logic";

/**
 * Settings > Tools: the Translate tool's target language, DeepL API key (#207), the provider set in
 * Ask, and the selection shortcut. Shown with the tool itself off too, as translating the selection
 * by shortcut uses the same settings; on macOS and Linux there is no shortcut, so with the tool
 * off the group has nothing to do and stays away. The engines keep their order: DeepL first when on with a key,
 * then the local models, then the Ask provider.
 */
export function TranslateSettings() {
  const s = settings.use();
  if (noWinApis && !s.tools.some((x) => x.id === "translate" && x.enabled)) return null;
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
      {!noWinApis && (
        <Row
          icon="keyboard"
          label={t("Tastenkürzel")}
          hint={t("Nicht voreingestellt: erst ein Kürzel wählen, dann übersetzt es die Auswahl in der geschlossenen Notch, auch bei ausgeschaltetem Werkzeug. Löschen schaltet es aus.")}
        >
          <HotkeyField kind="translateSelection" />
        </Row>
      )}
      {!noWinApis && (
        <Row
          icon="visibility"
          label={t("Auswahl lesen")}
          hint={t("Direkt über die Barrierefreiheit von Windows, ohne die Zwischenablage. Schlägt das fehl, wird kopiert und der alte Zwischenablagetext wiederhergestellt. Nicht kopiert wird im Terminal, in einem Passwortfeld oder einem Feld, bei dem sich das nicht sicher feststellen lässt, bei als nicht aufzuzeichnen markiertem Text und wenn die Zwischenablage ein Bild, Dateien, ein Geheimnis aus dem Tresor oder Inhalt enthält, der sich nicht wiederherstellen lässt. In einem Webdokument oder einem eigenen Steuerelement wird einmal kopiert, auch wenn nichts markiert scheint; ist wirklich nichts markiert, meldet die Karte das. Die Auswahl kann dabei in der Windows-Zwischenablagehistorie bleiben, und die Formatierung des bisherigen Inhalts geht verloren. Ein Einmalcode-Feld wird wie ein Passwortfeld behandelt. Enthält die Zwischenablage bereits als nicht aufzuzeichnen markierten Text oder mehr als 8 MiB Text, wird nicht kopiert. Eine Auswahl über mehrere Links wird kopiert statt direkt gelesen; ist Kopieren dort nicht möglich, meldet die Karte das. Reihenfolge der Übersetzer: DeepL, dann die lokalen Modelle, dann der Anbieter von Ask.")}
        >
          <Switch label={t("Auswahl direkt lesen")} checked={s.translate.uia} onChange={(uia) => set({ uia })} />
        </Row>
      )}
      {/* The card only exists where the selection shortcut does: without the Windows APIs there is
          no card whose length or speed could be set. */}
      {!noWinApis && (
        <Row icon="keyboard" label={t("Übersetzung in der Notch")} hint={t("Maximale Zeichenzahl und Laufgeschwindigkeit der Übersetzung in der geschlossenen Notch")}>
          <div className="flex items-start gap-3">
            <Captioned caption={t("Zeichen")}>
              <Select
                value={String(s.translate.cardMax)}
                options={CARD_MAXES.map((n) => ({ value: String(n), label: t("bis {n} Zeichen", { n }) }))}
                onChange={(v) => set({ cardMax: Number(v) })}
              />
            </Captioned>
            <Captioned caption={t("Geschwindigkeit")}>
              <Select
                value={String(s.translate.cardSpeed)}
                options={CARD_SPEEDS.map((n) => ({ value: String(n), label: t(n === 16 ? "Langsam" : n === 40 ? "Schnell" : "Normal") }))}
                onChange={(v) => set({ cardSpeed: Number(v) })}
              />
            </Captioned>
          </div>
        </Row>
      )}
    </Group>
  );
}

/** A control with its name above it, for rows that hold two controls side by side. */
function Captioned({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <span className="text-caption text-label-2">{caption}</span>
      {children}
    </div>
  );
}
