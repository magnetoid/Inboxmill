// What a sending domain's DNS says about SPF, DKIM and DMARC. Gmail and Yahoo ask bulk senders
// for all three; without them mail lands in spam or is refused.
import { Resolver as DnsResolver } from "node:dns/promises";
import { m } from "@/lib/i18n/translate";

export type Resolver = { resolveTxt(name: string): Promise<string[][]> };
export type Status = "pass" | "warn" | "fail" | "unknown";
export type Check = { status: Status; note: string; record?: string };
export type DomainReport = {
  status: Status;
  spf: Check;
  dkim: Check & { selector?: string };
  dmarc: Check & { policy?: string };
};

/** Names providers commonly put their DKIM key under. Postmark and Amazon SES use names of their own: the owner gives those. */
const COMMON_SELECTORS = ["resend", "s1", "s2", "k1", "k2", "k3", "mx", "smtp", "pic", "mte1", "google", "selector1", "selector2", "default", "dkim", "mail"];
const ABSENT = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);
const RANK: Status[] = ["pass", "warn", "unknown", "fail"];

export function systemResolver(): Resolver {
  const r = new DnsResolver({ timeout: 4000, tries: 2 });
  return { resolveTxt: (n) => r.resolveTxt(n) };
}

/** The TXT strings at a name: [] when there are none, null when DNS did not answer. */
async function txt(dns: Resolver, name: string): Promise<string[] | null> {
  try {
    return (await dns.resolveTxt(name)).map((parts) => parts.join(""));
  } catch (e) {
    return ABSENT.has((e as { code?: string }).code ?? "") ? [] : null;
  }
}

const NO_ANSWER: Check = { status: "unknown", note: m("DNS did not answer. Inboxmill tries again later.") };

async function spf(dns: Resolver, domain: string): Promise<Check> {
  const all = await txt(dns, domain);
  if (!all) return NO_ANSWER;
  const found = all.filter((t) => /^v=spf1(\s|$)/i.test(t.trim()));
  if (found.length > 1) return { status: "fail", note: m("There are two SPF records. Mail servers then ignore both: merge them into one."), record: found.join(" | ") };
  if (!found.length) return { status: "warn", note: m("No SPF record. Most providers send from their own return address, so this often does not matter; add the one your provider gives you if it asks.") };
  if (/\s\+all\b/i.test(` ${found[0]}`)) return { status: "warn", note: m("This SPF record lets any server send as you. End it with ~all or -all."), record: found[0] };
  return { status: "pass", note: m("SPF record found."), record: found[0] };
}

const hasKey = (t: string) => /(^|;)\s*p=[A-Za-z0-9+/=]{16,}/.test(t);

async function dkim(dns: Resolver, domain: string, selector: string | null): Promise<DomainReport["dkim"]> {
  if (selector) {
    const all = await txt(dns, `${selector}._domainkey.${domain}`);
    if (!all) return NO_ANSWER;
    const key = all.find(hasKey);
    return key ? { status: "pass", note: `DKIM key found under ${selector}.`, selector, record: key.slice(0, 120) } : { status: "fail", note: `No DKIM key under ${selector}._domainkey.${domain}. Add the record your provider gave you.`, selector };
  }
  // All at once: one by one, a slow DNS server would make this take minutes.
  const found = await Promise.all(COMMON_SELECTORS.map((s) => txt(dns, `${s}._domainkey.${domain}`)));
  for (const [i, all] of found.entries()) {
    const key = all?.find(hasKey);
    if (key) return { status: "pass", note: `DKIM key found under ${COMMON_SELECTORS[i]}.`, selector: COMMON_SELECTORS[i], record: key.slice(0, 120) };
  }
  if (found.some((all) => !all)) return NO_ANSWER;
  return { status: "warn", note: m("No DKIM key found under the common names. Enter the name your provider gave you (the part before ._domainkey).") };
}

async function dmarc(dns: Resolver, domain: string): Promise<DomainReport["dmarc"]> {
  const all = await txt(dns, `_dmarc.${domain}`);
  if (!all) return NO_ANSWER;
  const rec = all.find((t) => /^v=DMARC1/i.test(t.trim()));
  if (!rec) return { status: "fail", note: `No DMARC record. Gmail and Yahoo require one from bulk senders. Add a TXT record at _dmarc.${domain}, for a start: v=DMARC1; p=none` };
  const policy = /(^|;)\s*p=([a-z]+)/i.exec(rec)?.[2]?.toLowerCase() ?? "none";
  return { status: "pass", policy, record: rec, note: policy === "none" ? m("DMARC policy none: it only reports, and does not stop anyone sending as you. Enough to start.") : `DMARC policy ${policy}.` };
}

export async function checkDomain(domain: string, selector: string | null, dns: Resolver = systemResolver()): Promise<DomainReport> {
  const [s, k, d] = await Promise.all([spf(dns, domain), dkim(dns, domain, selector), dmarc(dns, domain)]);
  const status = [s.status, k.status, d.status].reduce((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a), "pass" as Status);
  return { status, spf: s, dkim: k, dmarc: d };
}
