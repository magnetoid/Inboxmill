// Server code only. It carries no "server-only" import because the worker (plain tsx) loads it too, through lib code that
// translates; outside a request it answers in English.
import { cache } from "react";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { controlDb } from "@/db";
import { user } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { formatFor } from "@/lib/format";
import { CATALOGS, CUSTOMER_CATALOGS } from "@/messages";
import { fromAcceptLanguage, isLocale, type Locale } from "./locales";
import { makeT, type Catalog, type T } from "./translate";

/** The translations for the owner and their team. */
export const catalogFor = (locale: Locale): Catalog => (locale === "en" ? {} : CATALOGS[locale]);
/** The translations for the shop's customers. */
export const customerCatalog = (locale: Locale): Catalog => (locale === "en" ? {} : CUSTOMER_CATALOGS[locale]);

/** Outside a request (the worker, tests) there are no headers: English then. */
async function requestHeaders(): Promise<Headers | null> {
  try {
    return await headers();
  } catch {
    return null;
  }
}

/** The language of the person reading the app: the one they chose, else their browser's, else English. Once per request. */
export const getLocale = cache(async (): Promise<Locale> => {
  const h = await requestHeaders();
  if (!h) return "en";
  try {
    const s = await getAuth().api.getSession({ headers: h });
    if (s) {
      const [row] = await controlDb.select({ locale: user.locale }).from(user).where(eq(user.id, s.user.id));
      if (isLocale(row?.locale)) return row.locale;
    }
  } catch {
    // No session to be had: the browser decides.
  }
  return fromAcceptLanguage(h.get("accept-language"));
});

/** Translates for the person reading the app. */
export const getT = cache(async (): Promise<T> => {
  const locale = await getLocale();
  return makeT(locale, catalogFor(locale));
});

export const getFormat = cache(async () => formatFor(await getLocale()));

export async function setMyLocale(userId: string, locale: Locale | null): Promise<void> {
  await controlDb.update(user).set({ locale }).where(eq(user.id, userId));
}

type Languages = { customer: Locale };
/** The language of this workspace's customers: pages, popups and email footers they see. Works in the worker too. */
export async function customerLocale(): Promise<Locale> {
  const s = await readSetting<Partial<Languages>>("languages");
  return isLocale(s?.customer) ? s.customer : "en";
}
export async function setCustomerLocale(locale: Locale): Promise<void> {
  await writeSetting("languages", { customer: locale });
}
export async function customerT(): Promise<T> {
  const locale = await customerLocale();
  return makeT(locale, customerCatalog(locale));
}
export async function customerFormat() {
  return formatFor(await customerLocale());
}
