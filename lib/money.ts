// Money formatting with no database import, so browser code can use it too.
import { INTL_LOCALE, type Locale } from "@/lib/i18n/locales";

/** In the reader's language when `locale` is given; English formats otherwise. */
export const money = (cents: number, currency: string, locale: Locale = "en") => {
  try {
    return new Intl.NumberFormat(INTL_LOCALE[locale], { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
};

/** Short form for chart scales: €1.2k, €30k. Whole units, no cents. */
export const moneyShort = (cents: number, currency: string, locale: Locale = "en") => {
  try {
    return new Intl.NumberFormat(INTL_LOCALE[locale], { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(cents / 100);
  } catch {
    return `${Math.round(cents / 100)} ${currency}`;
  }
};
