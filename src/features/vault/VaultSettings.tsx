import { useContext, useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { content } from "../../design/motion";
import { navigate } from "../../notch/nav";
import { refreshVault, vault, vaultError, vaultStatus, type VaultImportResult } from "../../platform/vault";
import { updateSettings } from "../../settings/store";
import { Button, Group, Row, Switch } from "../../ui/controls";
import { SearchIndexContext } from "../settings/searchIndex";
import { PinEntry, unlockResult } from "./PinEntry";
import { HelloPrompt } from "./HelloPrompt";
import { errorText } from "./errors";
import { t } from "../../i18n";

const MIN_PASSPHRASE_LEN = 12;

type Flow =
  | null
  | { step: "unlock"; then: () => Promise<void> }
  | { step: "new" }
  | { step: "confirm"; first: string }
  | { step: "export" }
  | { step: "import-pass" };

/**
 * Settings → Tools → Vault. Weakening the protection (PIN off, new PIN), importing and exporting need an
 * unlocked vault, which Rust checks. Only startExport asks for the PIN or Windows Hello again before each export.
 */
export function VaultSettings() {
  const status = vaultStatus.use();
  const [flow, setFlow] = useState<Flow>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<{ text: string; sub?: string; tone: "ok" | "warn" | "err" } | null>(null);
  const [helloSupported, setHelloSupported] = useState(false);
  // Kept across re-authentication so locking mid-flow never discards a typed backup passphrase.
  const [exportDraft, setExportDraft] = useState({ pass: "", confirm: "" });
  const [importDraft, setImportDraft] = useState("");
  const indexed = useContext(SearchIndexContext);

  useEffect(() => {
    // The vault may have been set up or filled in the notch meanwhile: read again when this window comes back.
    const read = () => void refreshVault();
    read();
    window.addEventListener("focus", read);
    void vault.helloSupported().then(setHelloSupported, () => setHelloSupported(false));
    return () => {
      window.removeEventListener("focus", read);
      // The search's hidden copy goes when its field loses the focus: that is not leaving the page.
      if (indexed) return;
      void vault.importCancel();
      void vault.lock();
    };
  }, []);

  useEffect(() => {
    if (!confirmReset) return;
    const id = window.setTimeout(() => setConfirmReset(false), 3000);
    return () => window.clearTimeout(id);
  }, [confirmReset]);

  const run = async (action: () => Promise<void>) => {
    setNotice(null);
    try {
      await action();
    } catch (e) {
      if (vaultError(e) === "locked") setFlow({ step: "unlock", then: action });
      else setNotice({ text: errorText(vaultError(e)), tone: "err" });
    }
  };

  if (!status) return null;
  if (!status.hasPin) {
    return (
      <Group title={t("Tresor")} id="settings-vault">
        <Row icon="lock" label={t("Passwörter & 2FA")} hint={t("Noch nicht eingerichtet")}>
          <Button
            onClick={() => {
              updateSettings((s) => ({ tools: s.tools.map((x) => (x.id === "vault" ? { ...x, enabled: true } : x)) }));
              navigate("vault");
            }}
          >
            {t("Einrichten")}
          </Button>
        </Row>
      </Group>
    );
  }

  const reportImport = (res: VaultImportResult) => {
    const parts = [t("Importiert: {p} Passwörter, {c} 2FA", { p: res.addedPasswords, c: res.addedTotp })];
    if (res.skipped > 0) parts.push(t("{n} übersprungen", { n: res.skipped }));
    if (res.notImported > 0) parts.push(t("{n} nicht importiert (nicht unterstützt oder ungültig)", { n: res.notImported }));
    setNotice({
      text: parts.join(" · "),
      // Not for a file nothing came from: deleting it would lose everything in it.
      sub: res.plaintext && res.addedPasswords + res.addedTotp + res.skipped > 0
        ? t("Importiert werden nur Namen, Benutzernamen, Passwörter und 2FA-Codes. Notizen, Webadressen und andere Felder bleiben nur in der Datei. Lösche die unverschlüsselte Datei, wenn du sie nicht mehr brauchst.")
        : undefined,
      tone: res.notImported > 0 ? "warn" : "ok",
    });
  };

  // Always require a fresh PIN or Windows Hello check before exporting, even if the vault is already unlocked.
  const startExport = () => {
    setNotice(null);
    setExportDraft({ pass: "", confirm: "" });
    void vault.lock().finally(() => {
      setFlow({ step: "unlock", then: async () => setFlow({ step: "export" }) });
    });
  };

  const startImport = () => {
    setImportDraft("");
    void run(async () => {
      const res = await vault.importPick();
      if (!res) return;
      if (res.needsPassphrase) {
        setFlow({ step: "import-pass" });
        return;
      }
      reportImport(res);
    });
  };

  const activeFlow =
    flow?.step === "unlock" && status.hello ? (
      <HelloPrompt
        key="hello"
        compact
        onCancel={() => {
          setExportDraft({ pass: "", confirm: "" });
          setImportDraft("");
          setFlow(null);
        }}
        onUnlocked={async () => {
          const then = flow.then;
          setFlow(null);
          await run(then);
        }}
      />
    ) : flow?.step === "unlock" ? (
      <PinEntry
        key="unlock"
        compact
        title={t("Aktuellen PIN eingeben")}
        lockedFor={status.lockedFor}
        onCancel={() => {
          setExportDraft({ pass: "", confirm: "" });
          setImportDraft("");
          setFlow(null);
        }}
        onSubmit={async (pin) => {
          try {
            await vault.unlock(pin);
          } catch (e) {
            return unlockResult(vaultError(e));
          }
          const then = flow.then;
          setFlow(null);
          await run(then);
          return null;
        }}
      />
    ) : flow?.step === "new" ? (
      <PinEntry key="new" compact title={t("Neuer PIN")} onCancel={() => setFlow(null)} onSubmit={async (pin) => (setFlow({ step: "confirm", first: pin }), null)} />
    ) : flow?.step === "confirm" ? (
      <PinEntry
        key="confirm"
        compact
        title={t("Neuen PIN bestätigen")}
        onCancel={() => setFlow(null)}
        onSubmit={async (pin) => {
          if (pin !== flow.first) return t("PINs stimmen nicht überein");
          setFlow(null);
          await run(async () => {
            await vault.changePin(pin);
            setNotice({ text: t("PIN geändert"), tone: "ok" });
          });
          return null;
        }}
      />
    ) : flow?.step === "export" ? (
      <ExportPanel
        key="export"
        draft={exportDraft}
        onDraft={setExportDraft}
        onCancel={() => {
          setExportDraft({ pass: "", confirm: "" });
          setFlow(null);
        }}
        onDone={(res) => {
          setExportDraft({ pass: "", confirm: "" });
          setFlow(null);
          setNotice({ text: t("Exportiert: {p} Passwörter, {c} 2FA", { p: res.passwords, c: res.totp }), tone: "ok" });
        }}
        onLocked={() => setFlow({ step: "unlock", then: async () => setFlow({ step: "export" }) })}
      />
    ) : flow?.step === "import-pass" ? (
      <ImportPassPanel
        key="import-pass"
        pass={importDraft}
        onPass={setImportDraft}
        onCancel={() => {
          setImportDraft("");
          void vault.importCancel();
          setFlow(null);
        }}
        onDone={(res) => {
          setImportDraft("");
          setFlow(null);
          reportImport(res);
        }}
        onLocked={() => setFlow({ step: "unlock", then: async () => setFlow({ step: "import-pass" }) })}
      />
    ) : null;

  return (
    <Group title={t("Tresor")} id="settings-vault">
      {helloSupported && (
        <Row
          icon="fingerprint"
          label={t("Windows Hello")}
          hint={
            status.hello
              ? t("Ersetzt den PIN. Wird Windows Hello zurückgesetzt, sind die Einträge verloren.")
              : t("Gesicht, Finger oder Windows-PIN statt des eigenen PINs")
          }
        >
          <Switch label={t("Windows Hello")} checked={status.hello} onChange={(on) => void run(() => (on ? vault.helloEnable() : vault.helloDisable()))} />
        </Row>
      )}
      {!status.hello && (
        <>
          <Row icon="password" label={t("PIN für Passwörter")} hint={t("Vor Anzeigen und Kopieren")}>
            <Switch label={t("PIN für Passwörter")} checked={status.pinPasswords} onChange={(on) => void run(() => vault.options(on, status.pinTotp))} />
          </Row>
          <Row icon="shield_lock" label={t("PIN für 2FA-Codes")} hint={t("Vor Anzeigen und Kopieren")}>
            <Switch label={t("PIN für 2FA-Codes")} checked={status.pinTotp} onChange={(on) => void run(() => vault.options(status.pinPasswords, on))} />
          </Row>
          <Row icon="pin" label={t("PIN ändern")}>
            <Button onClick={() => setFlow({ step: "unlock", then: async () => setFlow({ step: "new" }) })}>{t("Ändern")}</Button>
          </Row>
        </>
      )}
      <Row icon="backup" label={t("Exportieren")} hint={t("Verschlüsselte Sicherung (Passwörter & 2FA)")}>
        <Button onClick={startExport} disabled={status.items.length === 0}>{t("Exportieren")}</Button>
      </Row>
      <Row icon="download" label={t("Importieren")} hint={t("Tresor-Sicherung (.crestvault), Passwort-CSV, 2FA-Links oder Bitwarden/Aegis-JSON")}>
        <Button onClick={startImport}>{t("Importieren")}</Button>
      </Row>
      <Row icon="lock_reset" label={t("Tresor zurücksetzen")} hint={status.hello ? t("Löscht alle Einträge.") : t("PIN vergessen? Löscht alle Einträge.")}>
        <Button onClick={() => (confirmReset ? void run(() => vault.reset().then(() => setFlow(null))) : setConfirmReset(true))}>
          <span className={confirmReset ? "text-red" : undefined}>{confirmReset ? t("Wirklich alles löschen?") : t("Zurücksetzen")}</span>
        </Button>
      </Row>
      {notice && (
        <div className="flex flex-col gap-0.5 px-3 pb-2.5 text-caption">
          <span className={notice.tone === "ok" ? "text-green" : "text-orange"}>{notice.text}</span>
          {notice.sub && <span className="text-orange">{notice.sub}</span>}
        </div>
      )}
      <AnimatePresence initial={false}>
        {activeFlow && (
          <motion.div
            key="flow"
            className="overflow-hidden"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto", transition: content.enter }}
            exit={{ opacity: 0, height: 0, transition: content.exit }}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              {activeFlow}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </Group>
  );
}

const INPUT_CLS = "h-8 w-full rounded-[8px] bg-fill-1 px-2.5 text-footnote text-label outline-none focus:bg-fill-2 placeholder:text-label-4";

function ExportPanel(props: {
  draft: { pass: string; confirm: string };
  onDraft: (next: { pass: string; confirm: string }) => void;
  onCancel: () => void;
  onDone: (res: { passwords: number; totp: number }) => void;
  onLocked: () => void;
}) {
  const { pass, confirm } = props.draft;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setErr(null);
    if (pass.length < MIN_PASSPHRASE_LEN) {
      setErr(t("Passwort muss mindestens 12 Zeichen haben"));
      return;
    }
    if (pass !== confirm) {
      setErr(t("Passwörter stimmen nicht überein"));
      return;
    }
    setBusy(true);
    try {
      const res = await vault.exportFile(pass);
      // Save dialog cancelled: the panel stays, with what was typed.
      if (res) props.onDone(res);
    } catch (e) {
      const code = vaultError(e);
      if (code === "locked") props.onLocked();
      else setErr(errorText(code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-3 mb-3 flex flex-col gap-2.5 rounded-[10px] bg-fill-2 p-3">
      <span className="text-footnote font-medium text-label">{t("Exportieren")}</span>
      <div className="flex flex-col gap-2">
        <p className="text-caption text-label-3">{t("Enthält Passwörter und 2FA-Codes, verschlüsselt mit diesem Passwort.")}</p>
        <input
          type="password"
          value={pass}
          onChange={(e) => props.onDraft({ pass: e.target.value, confirm })}
          placeholder={t("Backup-Passwort (mind. 12 Zeichen)")}
          autoComplete="new-password"
          autoFocus
          className={INPUT_CLS}
        />
        <input
          type="password"
          value={confirm}
          onChange={(e) => props.onDraft({ pass, confirm: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && !busy && void submit()}
          placeholder={t("Backup-Passwort bestätigen")}
          autoComplete="new-password"
          className={INPUT_CLS}
        />
      </div>
      {err && <p className="text-caption text-orange">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={props.onCancel} disabled={busy}>{t("Abbrechen")}</Button>
        <Button primary onClick={() => void submit()} disabled={busy}>{t("Exportieren")}</Button>
      </div>
    </div>
  );
}

function ImportPassPanel(props: {
  pass: string;
  onPass: (next: string) => void;
  onCancel: () => void;
  onDone: (res: VaultImportResult) => void;
  onLocked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!props.pass) return;
    setErr(null);
    setBusy(true);
    try {
      const res = await vault.importDecrypt(props.pass);
      props.onDone(res);
    } catch (e) {
      const code = vaultError(e);
      if (code === "locked") props.onLocked();
      else setErr(errorText(code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-3 mb-3 flex flex-col gap-2.5 rounded-[10px] bg-fill-2 p-3">
      <span className="text-footnote font-medium text-label">{t("Verschlüsselte Sicherung entsperren")}</span>
      <input
        type="password"
        value={props.pass}
        onChange={(e) => props.onPass(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && !busy && void submit()}
        placeholder={t("Backup-Passwort eingeben")}
        autoComplete="current-password"
        autoFocus
        className={INPUT_CLS}
      />
      {err && <p className="text-caption text-orange">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={props.onCancel} disabled={busy}>{t("Abbrechen")}</Button>
        <Button primary onClick={() => void submit()} disabled={busy || !props.pass}>{t("Importieren")}</Button>
      </div>
    </div>
  );
}
