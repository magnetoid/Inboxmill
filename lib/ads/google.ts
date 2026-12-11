// Google's Data Manager API: a Customer Match list in the owner's Google Ads account, filled with hashed emails.
// Google Ads' own upload service is closed to new developers, so this needs no developer token: a service
// account the owner adds as a user on their Google Ads account is enough.
import { createSign } from "node:crypto";
import { callJson, ServiceError } from "@/lib/connectors/http";
import type { ConnectorDef } from "@/lib/connectors/types";
import { googleHash } from "./hash";
import type { AdsClient, Done } from "./types";
import { m } from "@/lib/i18n/translate";

export const googleBase = () => (process.env.GOOGLE_DATAMANAGER_API_BASE ?? "https://datamanager.googleapis.com/v1").replace(/\/+$/, "");
const tokenUrl = () => process.env.GOOGLE_OAUTH_TOKEN_URL ?? "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/datamanager";

/** "123-456-7890" and "1234567890" name the same Google Ads account. */
export const googleCustomer = (typed: string): string | null => {
  const digits = typed.trim().replace(/[\s-]/g, "");
  return /^\d{10}$/.test(digits) ? digits : null;
};

type Key = { client_email: string; private_key: string };

/** The service account key the owner pasted, or why it is not one. */
export function readKey(secret: string): Key | string {
  let k: unknown;
  try {
    k = JSON.parse(secret);
  } catch {
    return "Paste the whole service account key file: it is JSON and starts with {.";
  }
  const { client_email, private_key, type } = (k ?? {}) as Record<string, unknown>;
  if (type !== "service_account" || typeof client_email !== "string" || typeof private_key !== "string" || !private_key.includes("PRIVATE KEY")) return m("That is not a service account key. In Google Cloud, make a key of type JSON for a service account.");
  return { client_email, private_key };
}

const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");

/** A short-lived token for the service account: a signed request, as Google asks of servers. */
async function token(key: Key): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  let signature: string;
  try {
    signature = b64(createSign("RSA-SHA256").update(`${head}.${claims}`).sign(key.private_key));
  } catch {
    throw new ServiceError(m("The service account key could not be used. Make a new JSON key and paste it again."));
  }
  try {
    const u = new URL(tokenUrl());
    const res = await fetch(u, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claims}.${signature}` }),
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
    const data = (await res.json().catch(() => null)) as { access_token?: string } | null;
    if (!res.ok || typeof data?.access_token !== "string") throw new ServiceError(m("Google refused the service account key. Check that it was not deleted, and that the Data Manager API is turned on in its project."), res.status, data);
    return data.access_token;
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw new ServiceError(m("Could not reach Google."));
  }
}

/** Google's refusals in words the owner can act on. */
export function googleWords(e: ServiceError, email: string): string {
  const g = (e.body as { error?: { message?: string; status?: string } } | null)?.error;
  if (e.status === 401 || e.status === 403 || g?.status === "PERMISSION_DENIED") return `Google refused access. Add ${email} as a user on the Google Ads account, with Standard access.`;
  if (e.status === 429) return m("Google is busy. Inboxmill tries again later.");
  const why = typeof g?.message === "string" ? g.message.trim().slice(0, 300) : "";
  return why && e.status !== null && e.status < 500 ? `Google: ${why}` : e.message;
}

export function googleClient(customer: string, secret: string): AdsClient {
  const key = readKey(secret);
  if (typeof key === "string") throw new ServiceError(key);
  // A token lasts an hour; a long first sync asks for a new one before then.
  let bearer: { at: number; token: Promise<string> } | null = null;
  const call = async <T,>(path: string, o: { method?: string; json?: unknown; query?: Record<string, string> } = {}): Promise<T> => {
    if (!bearer || Date.now() - bearer.at > 45 * 60_000) bearer = { at: Date.now(), token: token(key) };
    try {
      return (await callJson<T>(`${googleBase()}${path}`, { service: "Google", method: o.method, json: o.json, query: o.query, headers: { authorization: `Bearer ${await bearer.token}` }, timeoutMs: 60_000 })).data;
    } catch (e) {
      if (e instanceof ServiceError) throw new ServiceError(googleWords(e, key.client_email), e.status, e.body, e.retryAfter);
      throw e;
    }
  };
  const account = `accountTypes/GOOGLE_ADS/accounts/${customer}`;
  // Removing carries only who; consent and the terms belong to adding.
  const members = (verb: "ingest" | "remove", listId: string, hashes: string[]) => ({
    destinations: [{ operatingAccount: { accountType: "GOOGLE_ADS", accountId: customer }, productDestinationId: listId }],
    audienceMembers: hashes.map((h) => ({ userData: { userIdentifiers: [{ emailAddress: h }] } })),
    encoding: "HEX",
    ...(verb === "ingest" ? { consent: { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" }, termsOfService: { customerMatchTermsOfServiceStatus: "ACCEPTED" } } : {}),
  });
  const send = async (verb: "ingest" | "remove", listId: string, hashes: string[], done: Done) => {
    for (let i = 0; i < hashes.length; i += 10_000) {
      const batch = hashes.slice(i, i + 10_000);
      const r = await call<{ requestId?: string }>(`/audienceMembers:${verb}`, { method: "POST", json: members(verb, listId, batch) });
      // Taken is not done: Google works on it later, and says how it went when asked with this id.
      await done(batch, typeof r?.requestId === "string" ? r.requestId : null);
    }
  };
  return {
    platform: "google",
    account: customer,
    hash: googleHash,
    // Google keeps a member for at most 540 days unless sent again.
    refreshDays: 30,
    async check(requestId) {
      const r = await call<{ requestStatusPerDestination?: { requestStatus?: string }[] }>("/requestStatus:retrieve", { query: { requestId } });
      const all = (r.requestStatusPerDestination ?? []).map((d) => d.requestStatus);
      if (all.length && all.every((s) => s === "SUCCESS")) return "done";
      if (all.some((s) => s === "FAILED" || s === "PARTIAL_SUCCESS")) return "failed";
      return "waiting";
    },
    async findList(marker) {
      const r = await call<{ userLists?: { id?: string; name?: string; description?: string }[] }>(`/${account}/userLists`, { query: { pageSize: "1000" } });
      const found = r.userLists?.find((x) => x.description?.includes(marker));
      return found ? String(found.id ?? found.name?.split("/").pop()) : null;
    },
    async createList(name, marker) {
      const r = await call<{ id?: string; name?: string }>(`/${account}/userLists`, {
        method: "POST",
        json: { displayName: name, description: `Kept in step by Inboxmill (${marker}).`, ingestedUserListInfo: { uploadKeyTypes: ["CONTACT_ID"], contactIdInfo: { dataSourceType: "DATA_SOURCE_TYPE_FIRST_PARTY" } } },
      });
      const id = r.id ?? r.name?.split("/").pop();
      if (!id) throw new ServiceError(m("Google did not say which list it made."));
      return String(id);
    },
    add: (listId, hashes, done) => send("ingest", listId, hashes, done),
    remove: (listId, hashes, done) => send("remove", listId, hashes, done),
    async describe(listId) {
      const r = await call<{ sizeInfo?: { searchNetworkMembersCount?: string; displayNetworkMembersCount?: string }; ingestedUserListInfo?: { contactIdInfo?: { matchRatePercentage?: number } }; membershipStatus?: string }>(`/${account}/userLists/${encodeURIComponent(listId)}`);
      const n = (v: unknown) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));
      return {
        search: n(r.sizeInfo?.searchNetworkMembersCount),
        display: n(r.sizeInfo?.displayNetworkMembersCount),
        matchRate: n(r.ingestedUserListInfo?.contactIdInfo?.matchRatePercentage),
        usable: r.membershipStatus !== "CLOSED",
      };
    },
  };
}

export const googleAds: ConnectorDef = {
  id: "google_ads",
  kind: "ads_google",
  label: "Google Ads",
  group: m("Ads audiences"),
  detail: m("Send saved filters to a Google Ads account as Customer Match lists"),
  fields: [
    { name: "customer_id", label: m("Google Ads customer ID"), placeholder: "123-456-7890", help: m("At the top of Google Ads, beside the account name.") },
    {
      name: "key",
      label: m("Service account key (JSON)"),
      secret: true,
      max: 6000,
      help: m("In Google Cloud, turn on the Data Manager API, make a service account and a JSON key for it, and add the service account's email as a user on the Google Ads account. Inboxmill sends only hashed emails."),
    },
  ],
  async verify(config, secret) {
    const customer = googleCustomer(config.customer_id ?? "");
    if (!customer) return { ok: false, error: m("A Google Ads customer ID has ten digits, like 123-456-7890.") };
    const key = readKey(secret);
    if (typeof key === "string") return { ok: false, error: key };
    try {
      // Reading the account's lists proves the key works and the service account was let in.
      const bearer = await token(key);
      await callJson(`${googleBase()}/accountTypes/GOOGLE_ADS/accounts/${customer}/userLists`, { service: "Google", query: { pageSize: 1 }, headers: { authorization: `Bearer ${bearer}` } }).catch((e) => {
        throw e instanceof ServiceError ? new ServiceError(googleWords(e, key.client_email), e.status) : e;
      });
      return { ok: true, config: { customer_id: customer, service_email: key.client_email } };
    } catch (e) {
      if (e instanceof ServiceError) return { ok: false, error: e.message };
      throw e;
    }
  },
};
