import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getEnv } from "./env";

const key = (purpose: string) => createHash("sha256").update(`${purpose}:${getEnv().APP_SECRET}`).digest();

/** AES-256-GCM. Output: base64url(iv).base64url(tag).base64url(ciphertext) */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key("secret"), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

export function decryptSecret(stored: string): string {
  const [iv, tag, data] = stored.split(".").map((p) => Buffer.from(p, "base64url"));
  const d = createDecipheriv("aes-256-gcm", key("secret"), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString("utf8");
}

/** f: the second step of a signup form (s is the contact), o: open, c: click, u: unsubscribe, s: confirm a website signup (s is the contact), v: name a website visitor (s is the contact), d: a countdown picture (s is when it ends, l how it looks), q: an answer to a question in an email (s is the email, l the block and which answer), r: the page for reviewing an order (s is the order, l the contact), a: the customer page, from an email (s is the contact, l when it was made), h: who is signed in on the customer page, only ever in its cookie (s is the contact, l how and when). */
export type TokenPayload = { k: "o" | "c" | "u" | "s" | "v" | "f" | "d" | "q" | "r" | "a" | "h"; s: string; l?: string };

const KINDS: unknown[] = ["o", "c", "u", "s", "v", "f", "d", "q", "r", "a", "h"] satisfies TokenPayload["k"][];

/** A hash only this app can make, for keeping something short and secret, such as a code of six digits. */
export const keyedHash = (purpose: string, text: string) => createHmac("sha256", key(`hash:${purpose}`)).update(text).digest("base64url");
/** Compares two such hashes without telling by the time it takes. */
export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const sign = (body: string) => createHmac("sha256", key("token")).update(body).digest().subarray(0, 16).toString("base64url");

/** Signed, URL-safe token: base64url(json).signature */
export function signToken(payload: TokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyToken(token: string): TokenPayload | null {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  // compare the text, not decoded bytes: base64url has several spellings of the same bytes
  const given = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(sign(body));
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (KINDS.includes(p.k) && typeof p.s === "string" && (p.l === undefined || typeof p.l === "string")) {
      return p.l === undefined ? { k: p.k, s: p.s } : { k: p.k, s: p.s, l: p.l };
    }
  } catch {}
  return null;
}
