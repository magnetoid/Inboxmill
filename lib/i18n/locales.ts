// The languages Inboxmill speaks. Safe for the browser.

export const LOCALES = ["en", "sr", "de"] as const;
export type Locale = (typeof LOCALES)[number];
export const isLocale = (x: unknown): x is Locale => typeof x === "string" && (LOCALES as readonly string[]).includes(x);

/** Each language's own name, as people look for it. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", sr: "Srpski", de: "Deutsch" };

/** What dates and numbers follow. English keeps the formats Inboxmill always had. */
export const INTL_LOCALE: Record<Locale, string> = { en: "en-IE", sr: "sr-Latn-RS", de: "de-DE" };

/** A language's name in the reader's language, for sentences ("auf Serbisch"). The pickers show each in its own (LOCALE_NAMES). */
export function languageName(of: Locale, reader: Locale): string {
  try {
    return new Intl.DisplayNames([INTL_LOCALE[reader]], { type: "language" }).of(of) ?? LOCALE_NAMES[of];
  } catch {
    return LOCALE_NAMES[of];
  }
}

/** The best match for a browser's Accept-Language header, or English. Serbian in Cyrillic, Croatian and Bosnian read the Latin Serbian best. */
export function fromAcceptLanguage(header: string | null | undefined): Locale {
  const wanted = (header ?? "")
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { tag: tag.toLowerCase(), q: q ? Number(q.slice(2)) || 0 : 1 };
    })
    .filter((x) => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const base = tag.split("-")[0];
    if (base === "en" || base === "de") return base;
    if (base === "sr" || base === "hr" || base === "bs" || base === "sh" || base === "cnr") return "sr";
  }
  return "en";
}
