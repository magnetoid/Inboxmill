// Who is looking at the customer page. Only signs and reads; the cookie itself is set in app/a and app/account.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { signToken, verifyToken } from "@/lib/crypto";
import { usesAccount } from "@/lib/email/merge";
import { baseUrl } from "@/lib/workspace/context";
import { getHubSettings } from "./settings";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;
export const COOKIE = "im_hub";
export const SESSION_DAYS = 30;
export const LINK_DAYS = 7;

/** "link" came from an email, which may have been forwarded: it never shows orders. "code" proved that the inbox is theirs. */
export type Level = "link" | "code";
export type Session = { contactId: string; level: Level };

const age = (at: string | undefined, now: number) => now - parseInt(at ?? "", 36);
const fresh = (at: string | undefined, days: number, now: number) => age(at, now) >= -60_000 && age(at, now) <= days * DAY;

/** The page's address for an email. Shows no orders, and works for a week. */
export const accountUrl = (base: string, contactId: string, now = Date.now()): string => `${base}/a/${signToken({ k: "a", s: contactId, l: now.toString(36) })}`;
/** What {{account_url}} says in one person's message. Null when nothing asks for it, or the page is off. */
export const accountFor = async (contactId: string, ...words: string[]): Promise<string | null> => (usesAccount(...words) && (await getHubSettings()).on ? accountUrl(await baseUrl(), contactId) : null);
export function readAccountLink(token: string, now = Date.now()): string | null {
  const t = verifyToken(token);
  return t?.k === "a" && UUID.test(t.s) && fresh(t.l, LINK_DAYS, now) ? t.s : null;
}

export const sessionCookie = (s: Session, now = Date.now()): string => signToken({ k: "h", s: s.contactId, l: `${s.level}.${now.toString(36)}` });
/** What the cookie says, if it is still good. Whether the person still exists is looked at in `signedIn`. */
export function readSession(cookie: string | undefined, now = Date.now()): Session | null {
  const t = cookie ? verifyToken(cookie) : null;
  if (t?.k !== "h" || !UUID.test(t.s)) return null;
  const [level, at] = (t.l ?? "").split(".");
  return (level === "link" || level === "code") && fresh(at, SESSION_DAYS, now) ? { contactId: t.s, level } : null;
}

export type Person = Session & { email: string; firstName: string | null; status: string };
/** Whose page this is, or null. Asked on every request, so a deleted contact, or turning the page off, ends it at once. */
export async function signedIn(cookie: string | undefined): Promise<Person | null> {
  const s = readSession(cookie);
  if (!s || !(await getHubSettings()).on) return null;
  const [c] = await db.select({ email: contacts.email, firstName: contacts.firstName, status: contacts.status }).from(contacts).where(eq(contacts.id, s.contactId));
  return c ? { ...s, ...c } : null;
}

/** The session a link from an email gives. Someone who signed in with a code stays who they are: the link may be someone else's, forwarded. */
export async function openLink(token: string, cookie: string | undefined): Promise<Session | null> {
  const contactId = readAccountLink(token);
  if (!contactId || (await signedIn(cookie))?.level === "code") return null;
  return { contactId, level: "link" };
}

/** "an…@example.com": enough to recognise, not enough to learn it from a forwarded email. */
export function hiddenEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return `${email.slice(0, Math.min(2, Math.max(0, at - 1)))}…${email.slice(at)}`;
}
