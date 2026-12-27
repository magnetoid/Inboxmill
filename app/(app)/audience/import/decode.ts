import type { Locale } from "@/lib/i18n/locales";

/**
 * The text of a picked CSV file. Excel on Windows saves a plain "CSV" in the country's old code page, not in UTF-8.
 * The file does not say which one, so the reader's language decides.
 */
export function decodeCsv(bytes: ArrayBuffer, locale: Locale): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // One damaged letter in a file that is UTF-8 otherwise: only that letter is lost.
    const loose = new TextDecoder("utf-8").decode(bytes);
    const [b0, b1, b2] = new Uint8Array(bytes.slice(0, 3));
    const marked = b0 === 0xef && b1 === 0xbb && b2 === 0xbf;
    const broken = loose.match(/\ufffd/g)?.length ?? 0;
    if (marked || (loose.match(/[\u0080-\ufffc]/g)?.length ?? 0) > broken) return loose;
    return new TextDecoder(locale === "sr" ? "windows-1250" : "windows-1252").decode(bytes);
  }
}
