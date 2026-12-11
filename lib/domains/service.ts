import { asc, eq, isNull, lt, or } from "drizzle-orm";
import { db } from "@/db";
import { sendingDomains } from "@/db/schema";
import { checkDomain, systemResolver, type Resolver } from "./check";
import { m } from "@/lib/i18n/translate";

export type SendingDomain = typeof sendingDomains.$inferSelect;

const HOST = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SELECTOR = /^[a-z0-9]([a-z0-9._-]{0,62})$/;

export const listDomains = (): Promise<SendingDomain[]> => db.select().from(sendingDomains).orderBy(asc(sendingDomains.name));

async function check(row: SendingDomain, dns: Resolver): Promise<SendingDomain> {
  const report = await checkDomain(row.name, row.dkimSelector, dns);
  const [out] = await db.update(sendingDomains).set({ report, status: report.status, checkedAt: new Date() }).where(eq(sendingDomains.id, row.id)).returning();
  return out ?? row;
}

/** Adds a domain and checks it at once. Throws a sentence for the owner when it cannot be added. */
export async function addDomain(input: { name: string; selector?: string | null }, dns: Resolver = systemResolver()): Promise<SendingDomain> {
  const name = input.name.trim().toLowerCase().replace(/\.$/, "");
  if (!HOST.test(name)) throw new Error(m("Enter a domain such as mail.example.com."));
  const selector = input.selector?.trim().toLowerCase().replace(/\._domainkey.*$/, "") || null;
  if (selector && !SELECTOR.test(selector)) throw new Error(m("The DKIM name is the short part before ._domainkey, such as s1."));
  const [row] = await db.insert(sendingDomains).values({ name, dkimSelector: selector }).onConflictDoNothing().returning();
  if (!row) {
    // Imported here: the worker loads this module, and the translations need a request.
    const { getT } = await import("@/lib/i18n/server");
    const t = await getT();
    throw new Error(t("{domain} is already on the list.", { domain: name }));
  }
  return check(row, dns);
}

export async function recheckDomain(id: string, dns: Resolver = systemResolver()): Promise<SendingDomain | null> {
  const [row] = await db.select().from(sendingDomains).where(eq(sendingDomains.id, id));
  return row ? check(row, dns) : null;
}

export async function removeDomain(id: string): Promise<void> {
  await db.delete(sendingDomains).where(eq(sendingDomains.id, id));
}

/** Checks again what was last checked over a day ago. A few at a time: a slow DNS must not hold up the round. */
export async function recheckDue(dns: Resolver = systemResolver(), limit = 10): Promise<number> {
  const due = await db
    .select()
    .from(sendingDomains)
    .where(or(isNull(sendingDomains.checkedAt), lt(sendingDomains.checkedAt, new Date(Date.now() - 20 * 3600_000))))
    .orderBy(asc(sendingDomains.checkedAt))
    .limit(limit);
  for (const row of due) await check(row, dns);
  return due.length;
}
