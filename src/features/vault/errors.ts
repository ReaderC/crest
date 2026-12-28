import { t } from "../../i18n";

/** Rust error code → short sentence. */
export function errorText(code: string): string {
  switch (code) {
    case "missing":
      return t("Name und Passwort fehlen");
    case "secret":
      return t("Schlüssel ungültig");
    case "not-otp":
      return t("Kein 2FA-QR-Code");
    case "no-image":
      return t("Kein Bild in der Zwischenablage");
    case "no-qr":
      return t("Kein QR-Code erkannt");
    case "no-scan":
      return t("Erst QR-Code einfügen oder Schlüssel eingeben");
    case "clipboard":
      return t("Zwischenablage belegt, nochmal versuchen");
    case "hello-cancel":
      return t("Abgebrochen");
    case "hello-failed":
      return t("Windows Hello hat nicht geklappt");
    case "hello-missing":
      return t("Windows-Hello-Schlüssel fehlt");
    case "unreadable":
      return t("Tresor nicht lesbar");
    case "busy":
      return t("Tresor gerade belegt");
    case "passphrase-short":
      return t("Passwort muss mindestens 12 Zeichen haben");
    case "wrong-passphrase":
      return t("Falsches Passwort");
    case "nothing-to-export":
      return t("Nichts zum Exportieren");
    case "import-format":
      return t("Dateiformat nicht erkannt");
    case "import-encrypted-unsupported":
      return t("Verschlüsselte Dateien anderer Apps werden nicht unterstützt");
    case "import-too-many":
      return t("Zu viele Einträge in der Datei");
    case "import-empty":
      return t("Keine Einträge in der Datei gefunden");
    case "import-unreadable":
      return t("Datei konnte nicht gelesen werden");
    case "import-too-big":
      return t("Datei ist zu groß");
    case "write":
      return t("Datei konnte nicht gespeichert werden");
    default:
      return code;
  }
}
