import type { ReactNode } from "react";
import { settings, updateSettings } from "../../settings/store";
import { Group, Row, Select, Switch, TextField } from "../../ui/controls";
import { SecretRow } from "../settings/SettingsView";
import { lang, locale, t } from "../../i18n";
import { modelCode } from "../now-playing/offline";
import { noWinApis } from "../../platform/native";
import { HotkeyField } from "../window/WindowSettings";
import { CARD_MAXES, CARD_SPEEDS, LANGS } from "./logic";

/**
 * Settings > Tools: the Translate tool's target language, DeepL API key (#207), and the provider set in Ask.
 * Always shown: translating the selection by shortcut uses the same settings with the tool itself off.
 * Which OCR reads a screen region is set with the text recognition tool (ocr/OcrSettings.tsx);
 * the two shortcuts here are the selection's and the region translation's.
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
      <Row icon="translate" label={t("Anbieter")} hint={t("DeepL mit deinem eigenen Schlüssel (Free oder Pro) geht vor; sonst übersetzt das lokale Modell, und fehlt es, der in Ask eingestellte Anbieter. Der Text geht dann an ihn.")}>
        <div className="flex items-center gap-4">
          <Captioned caption="DeepL">
            <Switch label={t("DeepL nutzen")} checked={s.translate.deepl} onChange={(deepl) => set({ deepl })} />
          </Captioned>
          <Captioned caption="Ask">
            <Switch label={t("Anbieter von Ask nutzen")} checked={s.translate.provider} onChange={(provider) => set({ provider })} />
          </Captioned>
        </div>
      </Row>
      {s.translate.deepl && (
        <SecretRow
          icon="key"
          name="translate.deepl"
          label={t("DeepL-API-Schlüssel")}
          hint={t("Free-Schlüssel enden auf :fx, Pro-Schlüssel werden automatisch erkannt")}
        />
      )}
      {s.translate.provider && (
        <Row icon="smart_toy" label={t("Modell zum Übersetzen")} hint={t("Leer gelassen wird das Modell aus Ask verwendet. Ein eigenes Modell hier gilt nur fürs Übersetzen und muss vom selben Anbieter stammen.")}>
          <TextField value={s.translate.model} onChange={(model) => set({ model })} placeholder={t("Modell aus Ask")} width="w-48" />
        </Row>
      )}
      {!noWinApis && (
        <Row icon="keyboard" label={t("Tastenkürzel")}>
          <div className="flex items-start gap-4">
            <HotkeyField kind="translateSelection" />
            <HotkeyField kind="translateOcr" />
          </div>
        </Row>
      )}
      {!noWinApis && (
        <Row icon="visibility" label={t("Auswahl lesen")} hint={`${t("Direkt über die Barrierefreiheit von Windows, ohne die Zwischenablage; schlägt das fehl, wird kopiert und der alte Zwischenablagetext wiederhergestellt. Zweimal kopieren löst die Übersetzung ebenfalls aus.")} ${t("Ein solcher Kopiervorgang kann wie jeder andere in der Zwischenablagegeschichte von Windows (Win+V) oder einer Cloud-Zwischenablage landen; ein Bild, Dateien oder Formatierung in der Zwischenablage gehen dabei verloren, und schlägt das Wiederherstellen fehl, bleibt die Auswahl in der Zwischenablage.")}`}>
          <div className="flex items-center gap-4">
            <Captioned caption={t("Direkt")}>
              <Switch label={t("Auswahl direkt lesen")} checked={s.translate.uia} onChange={(uia) => set({ uia })} />
            </Captioned>
            <Captioned caption={t("Zweimal Strg+C")}>
              <Switch label={t("Zweimal Strg+C übersetzt")} checked={s.translate.doubleCopy} onChange={(doubleCopy) => set({ doubleCopy })} />
            </Captioned>
          </div>
        </Row>
      )}
      <Row icon="keyboard" label={t("Übersetzung in der Notch")} hint={t("Maximale Zeichenzahl und Laufgeschwindigkeit der Übersetzung in der geschlossenen Notch; der ganze Text steht im Werkzeug")}>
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
