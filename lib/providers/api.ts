// What the mail services reached over HTTPS (Postmark, Resend, Mailgun, SendGrid) have in common.
import type { SendResult } from "./types";
import { m } from "@/lib/i18n/translate";

export type Reply = { status: number; headers: Headers; data: unknown; readable: boolean };
type Failure = Extract<SendResult, { ok: false }>;

const NEVER_LEFT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

/** A request whose answer we may not have heard. `null` reply: see `lost`. */
export async function call(url: string, init: { method?: string; headers: Record<string, string>; body?: string }): Promise<Reply | { lost: boolean; error: string }> {
  let res: Response;
  try {
    res = await fetch(url, { method: init.method ?? "POST", headers: { accept: "application/json", ...init.headers }, body: init.body, signal: AbortSignal.timeout(30_000), cache: "no-store", redirect: "error" });
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code ?? "";
    // Refused or unknown host: the email never left. Anything else may have died after it was handed over.
    if (NEVER_LEFT.has(code)) return { lost: false, error: m("Could not reach the mail service.") };
    return { lost: true, error: e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? m("The mail service took too long to answer.") : m("The line to the mail service broke.") };
  }
  const text = await res.text().catch(() => null);
  let data: unknown = null;
  let readable = text !== null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    readable = false;
  }
  return { status: res.status, headers: res.headers, data, readable };
}

/** Words from a service's error answer, whatever shape it has. */
export function errorWords(data: unknown): string {
  const d = data as { Message?: string; message?: string; errors?: { message?: string }[] } | null;
  return String(d?.Message ?? d?.message ?? d?.errors?.map((e) => e.message).join(" ") ?? "").slice(0, 300);
}

/**
 * What a failed send means. `accountWhen` says which other answers mean the service refuses us as a sender.
 * A refused key is always that; too many at once and the service's own errors are temporary; anything else is about this email.
 */
export function failure(service: string, r: Reply | { lost: boolean; error: string }, accountWhen: (r: Reply) => boolean = () => false): Failure {
  if ("lost" in r) return r.lost ? { ok: false, permanent: false, error: r.error, scope: "unknown" } : { ok: false, permanent: false, error: r.error };
  const said = errorWords(r.data);
  const error = `${service} said ${r.status}${said ? `: ${said}` : "."}`;
  if (r.status >= 200 && r.status < 300) return { ok: false, permanent: false, error: `${service} accepted the email but its answer could not be read.`, scope: "unknown" };
  if (r.status === 401 || r.status === 403 || accountWhen(r)) return { ok: false, permanent: false, error, scope: "account" };
  if (r.status === 408) return { ok: false, permanent: false, error, scope: "unknown" };
  if (r.status === 429 || r.status >= 500) return { ok: false, permanent: false, error };
  return { ok: false, permanent: true, error };
}

/** "Name" <address>, with the name quoted so commas and quotes in it are safe. */
export const fromLine = (name: string, email: string) => (name ? `"${name.replace(/["\\]/g, "\\$&")}" <${email}>` : email);

export const base = (envName: string, fallback: string) => (process.env[envName] || fallback).replace(/\/+$/, "");

export type Verify = { ok: true } | { ok: false; error: string };
export async function verifyWith(service: string, url: string, headers: Record<string, string>, good: (r: Reply) => boolean = (r) => r.status >= 200 && r.status < 300): Promise<Verify> {
  const r = await call(url, { method: "GET", headers });
  if ("lost" in r) return { ok: false, error: `Could not reach ${service}.` };
  return good(r) ? { ok: true } : { ok: false, error: r.status === 401 || r.status === 403 ? `${service} did not accept that key.` : `${service} said ${r.status}${errorWords(r.data) ? `: ${errorWords(r.data)}` : "."}` };
}
