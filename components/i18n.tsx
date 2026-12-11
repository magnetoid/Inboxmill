"use client";

import { createContext, use, useMemo } from "react";
import { formatFor } from "@/lib/format";
import type { Locale } from "@/lib/i18n/locales";
import { makeT, type Catalog } from "@/lib/i18n/translate";

const I18nContext = createContext<{ locale: Locale; catalog: Catalog }>({ locale: "en", catalog: {} });

/** Gives the client components under it the reader's language. The root layout puts it around everything. */
export function I18nProvider({ locale, catalog, children }: { locale: Locale; catalog: Catalog; children: React.ReactNode }) {
  const value = useMemo(() => ({ locale, catalog }), [locale, catalog]);
  return <I18nContext value={value}>{children}</I18nContext>;
}

export function useT() {
  const { locale, catalog } = use(I18nContext);
  return useMemo(() => makeT(locale, catalog), [locale, catalog]);
}

export function useFormat() {
  const { locale } = use(I18nContext);
  return useMemo(() => formatFor(locale), [locale]);
}

export const useLocale = () => use(I18nContext).locale;
