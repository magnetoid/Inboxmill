// Turns an English sentence into the reader's language. The English is the key: what has no translation stays English.
import { createElement, Fragment, type ReactNode } from "react";
import { IntlMessageFormat } from "intl-messageformat";
import { INTL_LOCALE, type Locale } from "./locales";

export type Catalog = Record<string, string>;
export type Values = Record<string, string | number | Date | null | undefined>;
type RichValues = Record<string, string | number | Date | null | undefined | ((chunks: ReactNode[]) => ReactNode)>;

/**
 * Marks text that is written in one place and shown in another (a constant, a reason saved in the database, an error a lib
 * function returns), so the checker finds it. It changes nothing: show it with `t(text)`.
 */
export const m = <T extends string>(english: T): T => english;

export type T = {
  (english: string, values?: Values): string;
  /** For sentences with parts in tags: `t.rich("Read <a>the guide</a>.", { a: (c) => <a href="…">{c}</a> })`. */
  rich(english: string, values?: RichValues): ReactNode;
  locale: Locale;
};

const compiled = new Map<string, IntlMessageFormat | null>();
function format(locale: Locale, text: string): IntlMessageFormat | null {
  const key = `${locale}\u0000${text}`;
  let f = compiled.get(key);
  if (f === undefined) {
    try {
      f = new IntlMessageFormat(text, INTL_LOCALE[locale], undefined, { ignoreTag: false });
    } catch {
      f = null;
    }
    if (compiled.size > 20_000) compiled.clear();
    compiled.set(key, f);
  }
  return f;
}

/**
 * "Open##state" is the word "Open" where it means a state and not a button: one English word, two translations. What follows
 * ## is for the translations only and never shown.
 */
const MARK = /##[a-z]+$/;
const english = (text: string) => text.replace(MARK, "");

/** True when the text holds no placeholder, plural or tag, so it can be shown as it is. */
const plain = (text: string) => !/[{<]/.test(text);

export function makeT(locale: Locale, catalog: Catalog): T {
  const pick = (key: string) => (locale === "en" ? english(key) : (catalog[key] ?? english(key)));
  const t = ((key: string, values?: Values) => {
    const text = pick(key);
    if (!values && plain(text)) return text;
    // Text already translated, or not a message at all, comes back as it was.
    const f = format(locale, text) ?? (text !== english(key) ? format("en", english(key)) : null);
    if (!f) return text;
    try {
      const out = f.format(values ?? {});
      return Array.isArray(out) ? out.join("") : String(out);
    } catch {
      return text;
    }
  }) as T;
  t.rich = (key, values) => {
    const text = pick(key);
    const f = format(locale, text);
    if (!f) return text;
    try {
      const out = f.format<ReactNode>(values as Record<string, ReactNode>);
      return Array.isArray(out) ? createElement(Fragment, null, ...out.map((part, i) => createElement(Fragment, { key: i }, part))) : out;
    } catch {
      return text;
    }
  };
  t.locale = locale;
  return t;
}
