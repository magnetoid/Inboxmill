// Numbers, money and dates in the reader's language. Safe for the browser.
import { INTL_LOCALE, type Locale } from "@/lib/i18n/locales";

type DateIn = Date | string | number;
const toDate = (d: DateIn) => (d instanceof Date ? d : new Date(d));

export type Format = ReturnType<typeof formatFor>;

export function formatFor(locale: Locale) {
  const tag = INTL_LOCALE[locale];
  const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
  const nf = (o: Intl.NumberFormatOptions) => {
    const k = `n${JSON.stringify(o)}`;
    if (!cache.has(k)) cache.set(k, new Intl.NumberFormat(tag, o));
    return cache.get(k) as Intl.NumberFormat;
  };
  const df = (o: Intl.DateTimeFormatOptions) => {
    const k = `d${JSON.stringify(o)}`;
    if (!cache.has(k)) cache.set(k, new Intl.DateTimeFormat(tag, o));
    return cache.get(k) as Intl.DateTimeFormat;
  };
  return {
    locale,
    /** The tag for Intl and toLocale…String, for the rare case none of these fit. */
    tag,
    number: (n: number, o: Intl.NumberFormatOptions = {}) => nf(o).format(n),
    /** 0.123 → 12.3% */
    percent: (fraction: number, digits = 1) => nf({ style: "percent", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(fraction),
    money: (cents: number, currency: string, o: Intl.NumberFormatOptions = {}) => {
      try {
        return nf({ style: "currency", currency, ...o }).format(cents / 100);
      } catch {
        return `${nf({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100)} ${currency}`;
      }
    },
    /** 11 Dec 2026 */
    date: (d: DateIn, o: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) => df(o).format(toDate(d)),
    /** 11 Dec, 02:42 */
    dateTime: (d: DateIn, o: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) => df(o).format(toDate(d)),
    /** 02:42 */
    time: (d: DateIn, o: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" }) => df(o).format(toDate(d)),
    /** Any other date format: the options as Intl takes them. */
    dateWith: (d: DateIn, o: Intl.DateTimeFormatOptions) => df(o).format(toDate(d)),
    /** "3 days ago", "in 2 hours" */
    relative: (d: DateIn, now: DateIn = Date.now()) => {
      const diff = (toDate(d).getTime() - toDate(now).getTime()) / 1000;
      const rtf = new Intl.RelativeTimeFormat(tag, { numeric: "auto" });
      const abs = Math.abs(diff);
      if (abs < 60) return rtf.format(Math.round(diff), "second");
      if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
      if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
      if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), "day");
      if (abs < 86400 * 365) return rtf.format(Math.round(diff / (86400 * 30)), "month");
      return rtf.format(Math.round(diff / (86400 * 365)), "year");
    },
    /** A list: "a, b and c" */
    list: (items: string[], type: "conjunction" | "disjunction" = "conjunction") => new Intl.ListFormat(tag, { type }).format(items),
  };
}
