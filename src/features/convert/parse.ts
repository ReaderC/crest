/**
 * A typed number in either convention: "1,000.50", "1.234,5", "1,5" or "1 000". With both marks the last one is the
 * decimal; a lone mark before exactly three digits groups thousands unless it is the interface language's decimal mark
 * ("1,000" in English, "1.000" in German), any other lone mark is the decimal ("1,5", "0,500"). null when nothing
 * readable is left.
 */
export function parseAmount(input: string, locale?: string): number | null {
  const local = locale && new Intl.NumberFormat(locale).formatToParts(1.1).some((p) => p.type === "decimal" && p.value === ",") ? "," : ".";
  let s = input.replace(/[\s  ']/g, "");
  if (!/\d/.test(s) || !/^-?[\d.,]+$/.test(s)) return null;
  const count = (c: string) => s.split(c).length - 1;
  const dots = count("."), commas = count(",");
  if (dots && commas) {
    const decimal = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    if (count(decimal) > 1) return null;
    s = s.replaceAll(decimal === "." ? "," : ".", "").replace(decimal, ".");
  } else if (commas > 1 || dots > 1) {
    s = s.replaceAll(commas ? "," : ".", "");
  } else if (commas || dots) {
    const mark = commas ? "," : ".";
    const [whole, part] = s.split(mark);
    s = part.length === 3 && mark !== local && !/^-?0?$/.test(whole) ? whole + part : `${whole}.${part}`;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * A converted value as the amount field shows it once its currency goes to the top: two decimals at most, no grouping, Latin
 * digits, and the interface language's decimal mark when it is a comma, so parseAmount reads it back the same. Arabic's own digits
 * and mark would not read back.
 */
export function amountText(value: number, locale?: string): string {
  const comma = !!locale && new Intl.NumberFormat(locale).formatToParts(1.1).some((p) => p.type === "decimal" && p.value === ",");
  const text = String(Math.round(value * 100) / 100);
  return comma ? text.replace(".", ",") : text;
}

/** The amount a converter opens on: the text typed last while it reads as a number, else 100. */
export function openingAmount(saved: unknown): string {
  return typeof saved === "string" && parseAmount(saved) !== null ? saved : "100";
}
