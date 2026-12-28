import { useEffect, useRef, useState, type ReactNode } from "react";
import { settings, updateSettings } from "../../settings/store";
import { Button, Group, Row, Segmented, Select, Switch, TextField } from "../../ui/controls";
import { capture } from "../../platform/services";
import { SecretRow } from "../settings/SettingsView";
import { lang, locale, t } from "../../i18n";
import { modelCode } from "../now-playing/offline";
import { noWinApis } from "../../platform/native";
import { HotkeyField } from "../window/WindowSettings";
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
      {!noWinApis && <OcrSection nameOf={nameOf} enabled={s.translate.ocrEnhanced} onEnabled={(ocrEnhanced) => set({ ocrEnhanced })} model={s.translate.ocrModel} onModel={(ocrModel) => set({ ocrModel })} />}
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

/**
 * The OCR packs on offer: capability tag, the tags Windows reports once installed, the name to show, and the
 * pack's rough download size in MB (Windows reports no size for these, so these are known approximations).
 */
const OCR_PACKS: { tag: string; installed: string[]; name: string; mb: number }[] = [
  { tag: "en-US", installed: ["en"], name: "en", mb: 1 },
  { tag: "ja-JP", installed: ["ja"], name: "ja", mb: 2 },
  { tag: "ko-KR", installed: ["ko"], name: "ko", mb: 4 },
  { tag: "de-DE", installed: ["de"], name: "de", mb: 1 },
  { tag: "fr-FR", installed: ["fr"], name: "fr", mb: 1 },
  { tag: "es-ES", installed: ["es"], name: "es", mb: 1 },
  { tag: "ru-RU", installed: ["ru"], name: "ru", mb: 1 },
  { tag: "zh-CN", installed: ["zh-hans", "zh-cn", "zh-sg"], name: "zh-Hans", mb: 4 },
  { tag: "zh-TW", installed: ["zh-hant", "zh-tw", "zh-hk", "zh-mo"], name: "zh-Hant", mb: 4 },
];

/**
 * Which OCR reads the screen region: Windows' own, with its language packs, or the enhanced component.
 * One row picks, the row below it is whichever was picked; picking Windows turns the component off.
 */
function OcrSection({ nameOf, enabled, onEnabled, model, onModel }: { nameOf: (code: string) => string; enabled: boolean; onEnabled: (v: boolean) => void; model: "v5" | "v6"; onModel: (v: "v5" | "v6") => void }) {
  const [view, setView] = useState<"windows" | "enhanced">(enabled ? "enhanced" : "windows");
  // The setting can change elsewhere (another window, a restore): the switch follows it.
  useEffect(() => setView(enabled ? "enhanced" : "windows"), [enabled]);
  return (
    <>
      <Row icon="screen_search_desktop" label={t("Texterkennung")}>
        <Segmented
          id="ocr-engine"
          label={t("Texterkennung")}
          value={view}
          options={[
            { value: "windows", label: "Windows" },
            { value: "enhanced", label: t("Erweitert") },
          ]}
          onChange={(v) => {
            setView(v);
            onEnabled(v === "enhanced");
          }}
        />
      </Row>
      {view === "windows" ? <OcrPacks nameOf={nameOf} /> : <EnhancedOcr model={model} onModel={onModel} />}
    </>
  );
}

/** Windows' OCR language packs: which of the common ones are installed, a download for the rest, and a removal. */
// The last known pack list, kept across mounts: switching back to Windows OCR shows it at once instead of
// an empty row that pops in when the query answers.
let packsCache: string[] | null = null;
/** A pack change or component change already running, across remounts of these rows. */
let ocrBusy = false;

function OcrPacks({ nameOf }: { nameOf: (code: string) => string }) {
  const [installed, setInstalledState] = useState<string[] | null>(packsCache);
  const setInstalled = (list: string[]) => {
    packsCache = list;
    setInstalledState(list);
  };
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const loads = useRef(0);
  const load = () => {
    const mine = ++loads.current;
    return capture.ocrLanguages().then(
      (list) => mine === loads.current && setInstalled(list),
      () => mine === loads.current && setInstalled([]),
    );
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const has = (pack: (typeof OCR_PACKS)[number]) =>
    installed?.some((tag) => pack.installed.some((prefix) => tag.toLowerCase() === prefix || tag.toLowerCase().startsWith(`${prefix}-`))) ?? false;
  const change = (tag: string, remove: boolean) => {
    if (ocrBusy) return;
    ocrBusy = true;
    setBusy(`${remove ? "remove" : "install"}:${tag}`);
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
      .finally(() => {
        ocrBusy = false;
        setBusy(null);
      });
  };
  const have = installed === null ? [] : OCR_PACKS.filter(has);
  const missing = installed === null ? [] : OCR_PACKS.filter((pack) => !has(pack));
  const choice = OCR_PACKS.some((pack) => pack.tag === picked) ? picked : (missing[0]?.tag ?? OCR_PACKS[0].tag);
  const choiceInstalled = have.some((pack) => pack.tag === choice);
  return (
    <>
      {installed !== null && (
        <Row
          icon="screen_search_desktop"
          hint={t("Ein fehlendes Paket lädt Windows herunter; dafür fragt es nach Administratorrechten. Jedes Paket bleibt unter wenigen zehn MB.")}
          label={
            <span className="text-label-2" title={have.length > 0 ? have.map((pack) => nameOf(pack.name)).join(", ") : undefined}>
              {t("Installiert: {count}", { count: have.length })}
            </span>
          }
        >
          <div className="flex flex-col items-end gap-1">
            <span className="text-caption text-label-2">{t("ca. {mb} MB", { mb: OCR_PACKS.find((pack) => pack.tag === choice)?.mb ?? 0 })}</span>
            <div className="flex items-center gap-2">
              <Select
                value={choice}
                options={OCR_PACKS.map((pack) => ({ value: pack.tag, label: nameOf(pack.name) }))}
                onChange={setPicked}
                disabled={busy !== null}
              />
              <Button disabled={busy !== null || choiceInstalled} onClick={() => change(choice, false)}>
                {busy?.startsWith("install:") ? t("Wird geladen …") : t("Laden")}
              </Button>
              <Button disabled={busy !== null || !choiceInstalled} onClick={() => change(choice, true)}>
                {busy?.startsWith("remove:") ? t("Wird geladen …") : t("Entfernen")}
              </Button>
            </div>
          </div>
        </Row>
      )}
      {error && (
        <Row icon="warning" label="">
          <span className="text-orange">{error}</span>
        </Row>
      )}
    </>
  );
}

/**
 * The enhanced OCR component (PP-OCR, capture/ppocr.rs): an optional download that reads
 * mixed-script text in one pass. The Windows/Enhanced switch above is the choice; until the
 * component is downloaded, Windows' OCR reads instead.
 */
function EnhancedOcr({ model, onModel }: { model: "v5" | "v6"; onModel: (v: "v5" | "v6") => void }) {
  const [status, setStatus] = useState<{ state: "absent" | "ready"; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [explain, setExplain] = useState(false);
  const loads = useRef(0);
  const load = () => {
    const mine = ++loads.current;
    return capture.ppocrStatus(model).then(
      (next) => mine === loads.current && setStatus(next),
      () => mine === loads.current && setStatus({ state: "absent", bytes: 0 }),
    );
  };
  useEffect(() => {
    setStatus(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);
  const ready = status?.state === "ready";
  const change = (remove: boolean) => {
    if (ocrBusy) return;
    ocrBusy = true;
    setBusy(true);
    setError(null);
    (remove ? capture.ppocrRemove(model) : capture.ppocrDownload(model))
      .then(load)
      .catch((e: unknown) =>
        setError(
          e === "in-use"
            ? t("Die Komponente ist noch geladen; nach einem Neustart von Crest lässt sie sich entfernen")
            : t(remove ? "Die Komponente wurde nicht entfernt" : "Die Komponente wurde nicht heruntergeladen"),
        ),
      )
      .finally(() => {
        ocrBusy = false;
        setBusy(false);
      });
  };
  return (
    <>
      <Row
        icon="screen_search_desktop"
        label={t("Erweiterte Texterkennung")}
        hint={
          (model === "v6"
            ? t("Optionale Komponente (ca. 38 MB Download, 49 MB auf der Platte): PP-OCRv6 small von PaddlePaddle (Apache-2.0) liest gemischten Text in einem Durchgang und deckt 50 Sprachen ab, darunter Französisch, Deutsch und Vietnamesisch, ganz ohne Sprachpakete oder Administratorrechte. Die Erkennung bleibt auf diesem PC.")
            : t("Optionale Komponente (ca. 28 MB Download, 39 MB auf der Platte): PP-OCRv5 mobile von PaddlePaddle (Apache-2.0) liest gemischten Text in einem Durchgang, ganz ohne Sprachpakete oder Administratorrechte. Die Erkennung bleibt auf diesem PC.")) +
          (status === null ? "" : ` ${ready ? t("Heruntergeladen ({mb} MB)", { mb: Math.round(status.bytes / 1e6) }) : t("Nicht heruntergeladen; bis dahin liest Windows OCR")}.`)
        }
      >
        <div className="flex items-center gap-2">
          <Select
            value={model}
            options={[
              { value: "v5", label: "PP-OCRv5 mobile" },
              { value: "v6", label: "PP-OCRv6 small" },
            ]}
            onChange={(v) => onModel(v as "v5" | "v6")}
            disabled={busy}
          />
          <Button onClick={() => setExplain(true)}>{t("Unterschied")}</Button>
          {status !== null && !ready && (
            <Button disabled={busy} onClick={() => change(false)}>
              {busy ? t("Wird geladen …") : t("Laden")}
            </Button>
          )}
          {ready && (
            <Button disabled={busy} onClick={() => change(true)}>
              {busy ? t("Wird geladen …") : t("Entfernen")}
            </Button>
          )}
        </div>
      </Row>
      {error && (
        <Row icon="warning" label="">
          <span className="text-orange">{error}</span>
        </Row>
      )}
      {explain && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={() => setExplain(false)}>
          <div
            role="dialog"
            aria-label={t("Der Unterschied zwischen Windows-OCR und erweiterter Texterkennung")}
            className="max-h-full w-full max-w-md overflow-y-auto rounded-[16px] bg-elevated p-5 shadow-[0_6px_18px_rgb(0_0_0/0.45)] material:shadow-level3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-3 text-body font-semibold text-label">{t("Der Unterschied zwischen Windows-OCR und erweiterter Texterkennung")}</h3>
            <div className="space-y-3 text-body text-label-2">
              <p>{t("Windows-OCR ist die in Windows eingebaute Texterkennung; die Engine selbst muss nicht heruntergeladen werden, sie erkennt schnell und liest gedruckten Text zuverlässig. Ihre Einschränkung: Ein Durchgang erkennt nur eine Sprache, sodass in gemischtem Text die Teile in anderen Sprachen fehlen oder falsch gelesen werden können. Eine weitere Sprache erfordert das Herunterladen und Installieren eines System-Sprachpakets, wofür Administratorrechte nötig sind.")}</p>
              <p>{t("Die erweiterte Texterkennung ist eine optionale Komponente. Ihr mehrsprachiges Modell erkennt gemischten Text aus Chinesisch, Englisch und Japanisch in einem Durchgang, ohne Sprachpakete oder Administratorrechte, und bleibt bei Text vor unruhigem Hintergrund stabiler. Der Preis dafür ist der Download und eine etwas langsamere Erkennung als bei Windows-OCR. Zwei Modelle stehen zur Wahl: PP-OCRv5 mobile (ca. 28 MB Download, 39 MB auf der Platte) ist kleiner und schneller; PP-OCRv6 small (ca. 38 MB Download, 49 MB auf der Platte) deckt zusätzlich 46 Sprachen mit lateinischer Schrift ab, darunter Französisch, Deutsch, Spanisch und Vietnamesisch, erkennt etwas genauer und braucht dafür etwas länger. Beide lassen sich herunterladen; ein Wechsel lädt nichts erneut. Koreanisch, Russisch und Arabisch deckt keines der beiden ab; dafür bleibt Windows-OCR mit dem passenden Sprachpaket zuständig.")}</p>
              <p>{t("Wer nur Text in einer Sprache erkennt, ist mit Windows-OCR ausreichend versorgt. Wer häufig gemischte Inhalte erkennt, sollte die erweiterte Texterkennung herunterladen. Die Komponente lässt sich jederzeit entfernen; danach liest wieder Windows-OCR.")}</p>
            </div>
            <div className="mt-4 flex justify-end">
              <Button primary onClick={() => setExplain(false)}>
                {t("Schließen")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
