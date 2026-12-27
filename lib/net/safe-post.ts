// Posting to an address the owner typed in. The address must lead to the public internet: never to this
// server, the local network, or a cloud's metadata service. The check runs on the address the connection
// actually uses, so a name that resolves to a public address when saved and a private one later is caught.
import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { Readable, type Transform } from "node:stream";
import { constants as zlib, createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { m } from "@/lib/i18n/translate";

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["2001:db8::", 32]] as const) blocked.addSubnet(net, bits, "ipv6");

/** Tests and a local setup post to this machine. Never set on a public server. */
const allowPrivate = () => process.env.WEBHOOK_ALLOW_PRIVATE === "1";

export function isPrivateAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 0) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return blocked.check(mapped[1], "ipv4");
  return blocked.check(address, v === 4 ? "ipv4" : "ipv6");
}

/** Why this address cannot be used, or null when it can. Looks the name up. */
export async function checkUrl(raw: string): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return m("Enter a full address, starting with https://");
  }
  if (u.protocol !== "https:" && !(allowPrivate() && u.protocol === "http:")) return m("The address must start with https://");
  if (u.username || u.password) return m("Leave the user name and password out of the address.");
  if (raw.length > 2000) return m("The address is too long.");
  if (allowPrivate()) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const found = await new Promise<LookupAddress[] | null>((r) => dnsLookup(host, { all: true }, (e, a) => r(e ? null : a)));
  if (!found?.length) return m("That address cannot be found.");
  if (found.some((a) => isPrivateAddress(a.address))) return m("That address leads to a private network. Use an address on the public internet.");
  return null;
}

const lookupOnly = (allowed: (address: string) => boolean): typeof dnsLookup => ((host: string, opts: object, cb: (e: Error | null, a: string | LookupAddress[], f?: number) => void) => {
  dnsLookup(host, { ...opts, all: true }, (e, list) => {
    if (e) return cb(e, []);
    const ok = (list as LookupAddress[]).filter((a) => allowed(a.address));
    if (!ok.length) return cb(Object.assign(new Error(m("That address leads to a private network.")), { code: "EPRIVATE" }), []);
    if ((opts as { all?: boolean }).all) cb(null, ok);
    else cb(null, ok[0].address, ok[0].family);
  });
}) as typeof dnsLookup;
/** Only connects to public addresses, whatever the name says when it is looked up again. */
const guardedLookup = lookupOnly((a) => allowPrivate() || !isPrivateAddress(a));

export type PostResult = { status: number | null; body: string; error?: string };

/** Posts JSON. Never follows a redirect. Reads at most 4 KB of the answer. */
export function postJson(url: string, body: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<PostResult> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return resolve({ status: null, body: "", error: m("Not a valid address.") });
    }
    const literal = u.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && !allowPrivate() && isPrivateAddress(literal)) return resolve({ status: null, body: "", error: m("That address leads to a private network.") });
    const mod = u.protocol === "https:" ? https : http;
    let settled = false;
    const finish = (r: PostResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(r);
    };
    const req = mod.request(
      u,
      { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body).toString(), ...headers }, lookup: guardedLookup, timeout: timeoutMs },
      (res) => {
        let got = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          got += c;
          // Enough to show what went wrong; the rest is not read.
          if (got.length >= 4096) {
            finish({ status: res.statusCode ?? null, body: got.slice(0, 4096) });
            res.destroy();
          }
        });
        res.on("end", () => finish({ status: res.statusCode ?? null, body: got.slice(0, 4096) }));
        res.on("error", (e) => finish({ status: res.statusCode ?? null, body: got.slice(0, 4096), error: e.message }));
      },
    );
    const late = `No answer within ${Math.round(timeoutMs / 1000)} seconds.`;
    // One deadline for the whole exchange: an address that answers a byte at a time is cut off too.
    const deadline = setTimeout(() => {
      finish({ status: null, body: "", error: late });
      req.destroy(new Error(late));
    }, timeoutMs);
    req.on("timeout", () => req.destroy(new Error(late)));
    req.on("error", (e) => finish({ status: null, body: "", error: e.message }));
    req.end(body);
  });
}

/**
 * Asks a web page whether it is there, reading nothing of it. "gone" only when the site says so (404 or 410) or its name
 * does not exist. Anything else, also no answer, is "unsure". Never asks an address inside a private network.
 */
export async function probeUrl(url: string, timeoutMs = 6000): Promise<"there" | "gone" | "unsure"> {
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return "unsure";
  }
  // A few hops: shops move pages. Each one is checked like the first.
  for (let hop = 0; hop < 4; hop++) {
    let r = await ask(at, "HEAD", timeoutMs);
    // Some servers only know GET.
    if (r.status !== null && r.status >= 400) r = await ask(at, "GET", timeoutMs);
    if (r.code === "ENOTFOUND") return "gone";
    if (r.status === null) return "unsure";
    if (r.status === 404 || r.status === 410) return "gone";
    if (r.status < 300) return "there";
    if (r.status >= 400 || !r.location) return "unsure";
    try {
      at = new URL(r.location, at);
    } catch {
      return "unsure";
    }
  }
  return "unsure";
}

export type Got = { ok: true; url: string; text: string; type: string } | { ok: false; error: string };
const TOO_FAR = m("That address keeps sending us somewhere else.");
/** Reads a web page as text: at most `most` bytes, a few redirects, and never from a private network. `url` is where it was found in the end. */
export async function getText(url: string, opts: { most?: number; timeoutMs?: number } = {}): Promise<Got> {
  const until = Date.now() + (opts.timeoutMs ?? 10_000);
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return { ok: false, error: m("Not a valid address.") };
  }
  for (let hop = 0; hop < 5; hop++) {
    const r = await fetchOnce(at, opts.most ?? 2_000_000, Math.max(1, until - Date.now()));
    if (!("location" in r)) return r;
    try {
      at = new URL(r.location, at);
    } catch {
      break;
    }
  }
  return { ok: false, error: TOO_FAR };
}

function fetchOnce(u: URL, most: number, timeoutMs: number): Promise<Got | { location: string }> {
  return new Promise((resolve) => {
    if (u.protocol !== "https:" && u.protocol !== "http:") return resolve({ ok: false, error: m("Enter a full address, starting with https://") });
    const literal = u.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && !allowPrivate() && isPrivateAddress(literal)) return resolve({ ok: false, error: m("That address leads to a private network.") });
    const fail = (error: string) => {
      clearTimeout(late);
      resolve({ ok: false, error });
      req.destroy();
    };
    const req = (u.protocol === "https:" ? https : http).request(u, { method: "GET", headers: { "user-agent": "Mozilla/5.0 (compatible; feed reader)", accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5", "accept-encoding": "identity" }, lookup: guardedLookup }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        clearTimeout(late);
        resolve({ location: res.headers.location });
        return void res.destroy();
      }
      if (status !== 200) return fail(`The website answered with ${status}.`);
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > most) return fail(m("That page is too big to read."));
        parts.push(c);
      });
      res.on("error", () => fail(m("The website stopped answering.")));
      res.on("end", () => {
        clearTimeout(late);
        const type = String(res.headers["content-type"] ?? "");
        const raw = Buffer.concat(parts);
        const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /^[^>]*encoding=["']([\w-]+)/i.exec(raw.subarray(0, 200).toString("latin1"))?.[1] ?? "utf-8";
        let text: string;
        try {
          text = new TextDecoder(charset).decode(raw);
        } catch {
          text = raw.toString("utf8");
        }
        resolve({ ok: true, url: u.toString(), text, type });
      });
    });
    const late = setTimeout(() => fail(m("The website took too long to answer.")), timeoutMs);
    req.on("error", () => {
      clearTimeout(late);
      resolve({ ok: false, error: m("That website could not be reached.") });
    });
    req.end();
  });
}

function ask(u: URL, method: "HEAD" | "GET", timeoutMs: number): Promise<{ status: number | null; location?: string; code?: string }> {
  return new Promise((resolve) => {
    if (u.protocol !== "https:" && u.protocol !== "http:") return resolve({ status: null });
    const literal = u.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && !allowPrivate() && isPrivateAddress(literal)) return resolve({ status: null });
    const req = (u.protocol === "https:" ? https : http).request(u, { method, headers: { "user-agent": "Mozilla/5.0 (compatible; link check)", accept: "text/html,*/*" }, lookup: guardedLookup }, (res) => {
      clearTimeout(late);
      resolve({ status: res.statusCode ?? null, location: res.headers.location });
      res.destroy();
    });
    const late = setTimeout(() => req.destroy(new Error("late")), timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(late);
      resolve({ status: null, code: e.code });
    });
    req.end();
  });
}

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const isLoopback = (address: string) => address === "::1" || /^127\./.test(address);

export type SafeInit = { method?: string; headers?: Record<string, string>; body?: string; timeoutMs: number };

/**
 * `fetch` for an address someone typed in, with the guard on every connection, also after a redirect. An address inside
 * the network rejects with the code EPRIVATE, an answer that takes too long with a TimeoutError. While developing, an
 * address that names this computer is allowed: a shop to try things on often runs there.
 */
export async function safeFetch(url: string | URL, init: SafeInit): Promise<Response> {
  let at = new URL(url);
  let { method = "GET", headers = {}, body } = init;
  const own = process.env.NODE_ENV !== "production" && LOOPBACK.includes(at.hostname);
  const allowed = (a: string) => allowPrivate() || !isPrivateAddress(a) || (own && isLoopback(a));
  const until = Date.now() + init.timeoutMs;
  for (let hop = 0; hop < 10; hop++) {
    const res = await send(at, { method, headers, body }, allowed, until);
    const to = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
    if (!to) return res;
    await res.body?.cancel();
    const next = new URL(to, at);
    if (next.protocol !== "https:" && next.protocol !== at.protocol) throw new Error("A redirect away from https.");
    // The rest is what fetch does: another address does not get the sign-in, and only 307 and 308 repeat a POST.
    if (next.origin !== at.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== "authorization"));
    if (method === "POST" && res.status < 307) {
      method = "GET";
      body = undefined;
      headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== "content-type"));
    }
    at = next;
  }
  throw new Error("Too many redirects.");
}

function send(u: URL, init: { method: string; headers: Record<string, string>; body?: string }, allowed: (address: string) => boolean, until: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Not a web address.");
    // An address written as numbers is never looked up, so it is checked here.
    const literal = u.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && !allowed(literal)) throw Object.assign(new Error(m("That address leads to a private network.")), { code: "EPRIVATE" });
    const req = (u.protocol === "https:" ? https : http).request(
      u,
      {
        method: init.method,
        // What fetch says about itself: some shops' firewalls refuse a caller that says nothing.
        headers: { accept: "*/*", "accept-language": "*", "user-agent": "node", "accept-encoding": "gzip, br", ...init.headers, ...(init.body === undefined ? {} : { "content-length": Buffer.byteLength(init.body).toString() }) },
        lookup: lookupOnly(allowed),
        // A connection of its own: one opened elsewhere in the app was not checked by this guard.
        agent: false,
      },
      (res) => {
        const coding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
        const unpack: Transform | null = coding === "gzip" || coding === "x-gzip" ? createGunzip({ finishFlush: zlib.Z_SYNC_FLUSH }) : coding === "br" ? createBrotliDecompress() : coding === "deflate" ? createInflate() : null;
        const stream: Readable = unpack ? res.pipe(unpack) : res;
        if (unpack) res.on("error", (e) => unpack.destroy(e));
        halt = (e) => {
          stream.destroy(e);
          res.destroy();
        };
        // Nobody may be reading when it fails: the reader is told through the body.
        stream.on("error", () => {});
        stream.on("close", () => {
          clearTimeout(late);
          res.destroy();
        });
        try {
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === "string") headers.set(k, v);
          const empty = init.method === "HEAD" || [204, 205, 304].includes(res.statusCode ?? 0);
          if (empty) stream.destroy();
          resolve(new Response(empty ? null : (Readable.toWeb(stream) as ReadableStream), { status: res.statusCode, headers }));
        } catch (e) {
          stream.destroy();
          reject(e);
        }
      },
    );
    let halt = (e: Error) => void req.destroy(e);
    // One deadline for the whole exchange, reading the answer included.
    const late = setTimeout(() => halt(new DOMException("The answer took too long.", "TimeoutError")), Math.max(1, until - Date.now()));
    req.on("error", (e) => {
      clearTimeout(late);
      reject(e);
    });
    req.end(init.body);
  });
}
