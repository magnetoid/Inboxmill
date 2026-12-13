// Signing in on the customer page with a code by email. Nothing here tells the caller whether an address is a customer's.
import { randomInt } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, hubCodes, suppressions } from "@/db/schema";
import { mayGetOrderEmail } from "@/lib/channels/consent";
import { normalizeEmail } from "@/lib/contacts/service";
import { keyedHash, sameHash } from "@/lib/crypto";
import { escapeHtml } from "@/lib/email/merge";
import { customerT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { getActiveProvider } from "@/lib/providers";
import { enqueue, JOBS } from "@/lib/queue";
import { getHubSettings } from "./settings";

export const CODE_MINUTES = 10;
const TRIES = 5;
/** Together with the tries: 50 guesses a day at one address, in a million. */
const PER_QUARTER = 3;
const PER_DAY = 10;
const PER_HOUR_IN_ALL = 300;
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const hash = (id: string, code: string) => keyedHash("hub-code", `${id}:${code}`);

/** Asks for a code. The answer is the same for every address; the worker looks whose it is. */
export async function askForCode(raw: string): Promise<Result> {
  if (!(await getHubSettings()).on) return { ok: false, error: m("This page is not available.") };
  const email = normalizeEmail(raw);
  if (!email) return { ok: false, error: m("Enter a valid email address.") };
  const kept = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`hub-code:${email}`}, 0))`);
    const [n] = (await tx.execute<{ quarter: number; day: number }>(sql`select count(*) filter (where created_at > now() - interval '15 minutes')::int as quarter, count(*)::int as day from hub_codes where email = ${email} and created_at > now() - interval '1 day'`)).rows;
    if (n.quarter >= PER_QUARTER || n.day >= PER_DAY) return false;
    await tx.insert(hubCodes).values({ email });
    return true;
  });
  // If the queue is down, the worker's own minute round finds it.
  if (kept) await enqueue(JOBS.hubCode, {}).catch(() => {});
  return { ok: true };
}

/** False when it is worth trying again. */
async function sendCode(email: string, code: string): Promise<boolean> {
  const active = await getActiveProvider();
  if (!active) return true;
  const t = await customerT();
  const shop = active.fromName;
  const ignore = t("If this was not you, ignore this email. Nobody gets in without the code.");
  const html =
    `<!doctype html><html lang="${t.locale}"><body style="margin:0;padding:32px 16px;background:#f3f5f8;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#14213d">` +
    `<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px">` +
    `<h1 style="margin:0 0 12px;font-size:20px">${escapeHtml(t("Your code for {shop}", { shop }))}</h1>` +
    `<p style="margin:0 0 20px;font-size:15px;line-height:1.5">${escapeHtml(t("Type it on the page you came from. It works for {n} minutes.", { n: CODE_MINUTES }))}</p>` +
    `<p style="margin:0 0 20px;font-size:32px;font-weight:700;letter-spacing:6px">${code}</p>` +
    `<p style="margin:0;font-size:13px;line-height:1.5;color:#5a6478">${escapeHtml(ignore)}</p></div></body></html>`;
  const text = `${t("Your code for {shop}", { shop })}: ${code}\n${t("Type it on the page you came from. It works for {n} minutes.", { n: CODE_MINUTES })}\n\n${ignore}`;
  const r = await active.provider.send({ to: email, subject: t("{code} is your code for {shop}", { code, shop }), html, text, headers: {} });
  if (!r.ok) console.error("[hub] the email with a code was not accepted", r.error);
  return r.ok || r.permanent;
}

/** The worker's part: makes and sends the codes that were asked for. Returns how many went out. */
export async function deliverCodes(max = 50): Promise<number> {
  const waiting = await db.select().from(hubCodes).where(and(isNull(hubCodes.sentAt), gt(hubCodes.createdAt, sql`now() - make_interval(mins => ${CODE_MINUTES})`))).orderBy(hubCodes.createdAt).limit(max);
  let sent = 0;
  for (const row of waiting) {
    const [{ n }] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from hub_codes where code is not null and sent_at > now() - interval '1 hour'`)).rows;
    if (n >= PER_HOUR_IN_ALL) break;
    const [c] = await db.select({ status: contacts.status }).from(contacts).where(eq(contacts.email, row.email));
    const [blocked] = await db.select({ reason: suppressions.reason }).from(suppressions).where(eq(suppressions.email, row.email));
    const code = c && mayGetOrderEmail(c.status, blocked?.reason) ? String(randomInt(1_000_000)).padStart(6, "0") : null;
    const mine = await db.update(hubCodes).set({ sentAt: new Date(), code: code && hash(row.id, code) }).where(and(eq(hubCodes.id, row.id), isNull(hubCodes.sentAt))).returning({ id: hubCodes.id });
    if (!mine.length || !code) continue;
    const settled = await sendCode(row.email, code).catch((e) => {
      console.error("[hub] could not send a code", e instanceof Error ? e.message : e);
      return true;
    });
    // Back in the line: the next round makes a new code, for as long as the person may still be waiting.
    if (!settled) await db.update(hubCodes).set({ sentAt: null, code: null }).where(and(eq(hubCodes.id, row.id), isNull(hubCodes.usedAt)));
    else sent++;
  }
  return sent;
}

/** Whose page the code opens. Only the newest code of an address counts, five tries, once. */
export async function useCode(rawEmail: string, rawCode: string): Promise<Result<{ contactId: string }>> {
  const wrong = { ok: false as const, error: m("That code is wrong or no longer works. Check it, or ask for a new one.") };
  const email = normalizeEmail(rawEmail);
  const code = String(rawCode ?? "").replace(/\s/g, "");
  if (!email || !/^\d{6}$/.test(code) || !(await getHubSettings()).on) return wrong;
  const [newest] = await db.select({ id: hubCodes.id }).from(hubCodes).where(and(eq(hubCodes.email, email), isNotNull(hubCodes.code))).orderBy(desc(hubCodes.createdAt)).limit(1);
  if (!newest) return wrong;
  // Counted before it is compared, so guessing in parallel gets no more tries.
  const [row] = await db
    .update(hubCodes)
    .set({ tries: sql`${hubCodes.tries} + 1` })
    .where(and(eq(hubCodes.id, newest.id), isNull(hubCodes.usedAt), lt(hubCodes.tries, TRIES), gt(hubCodes.sentAt, sql`now() - make_interval(mins => ${CODE_MINUTES})`)))
    .returning();
  if (!row?.code || !sameHash(row.code, hash(row.id, code))) return wrong;
  const used = await db.update(hubCodes).set({ usedAt: new Date() }).where(and(eq(hubCodes.id, row.id), isNull(hubCodes.usedAt))).returning({ id: hubCodes.id });
  const [c] = used.length ? await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, email)) : [];
  return c ? { ok: true, contactId: c.id } : wrong;
}

export async function pruneCodes(): Promise<void> {
  await db.delete(hubCodes).where(lt(hubCodes.createdAt, sql`now() - interval '1 day'`));
}
