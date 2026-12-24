import { t } from "../../i18n";
import { isLinux, isMac } from "../../platform/native";

/** A keycap in the interface language: Ctrl is "Strg" and Space "Leertaste" in German; on a Mac the Win key is Cmd and Alt is Option, on Linux it is Super. */
export const keyText = (k: string) =>
  k === "Space" ? t("Leertaste") : isMac ? (k === "Win" ? "Cmd" : k === "Alt" ? "Option" : k) : k === "Ctrl" ? t("Strg") : k === "Alt" ? t("Alt") : isLinux && k === "Win" ? "Super" : k;
