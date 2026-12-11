// Meta's Marketing API: a customer-list Custom Audience in the owner's ad account, filled with hashed emails.
import { randomInt } from "node:crypto";
import { callJson, ServiceError } from "@/lib/connectors/http";
import type { ConnectorDef } from "@/lib/connectors/types";
import { metaHash } from "./hash";
import type { AdsClient, Done } from "./types";
import { m } from "@/lib/i18n/translate";

export const metaBase = () => (process.env.META_API_BASE ?? "https://graph.facebook.com/v27.0").replace(/\/+$/, "");

/** "act_123", "123" or a pasted "act=123" all name the same ad account. */
export const metaAccount = (typed: string): string | null => {
  const digits = typed.trim().replace(/^act[_=]?/i, "");
  return /^\d{5,20}$/.test(digits) ? `act_${digits}` : null;
};

type GraphError = { error?: { message?: string; code?: number; error_subcode?: number } };

/** Meta's refusals in words the owner can act on. */
export function metaWords(e: ServiceError): string {
  const g = (e.body as GraphError | null)?.error;
  if (g?.error_subcode === 1870090) return m("Accept Meta's Custom Audience terms for this ad account first, in Meta Business Settings, then try again.");
  if (g?.code === 190 || e.status === 401) return m("Meta refused this token. Make a new system-user token with ads_management.");
  if (g?.code === 200 || g?.code === 10) return m("This token may not manage audiences in that ad account. Give the system user access to the ad account, with ads_management.");
  if (g?.code === 80003 || g?.code === 17 || g?.code === 4) return m("Meta is busy. Inboxmill tries again later.");
  const why = typeof g?.message === "string" ? g.message.trim().slice(0, 300) : "";
  return why ? `Meta: ${why}` : e.message;
}

async function graph<T>(token: string, path: string, o: { method?: string; query?: Record<string, string>; json?: unknown } = {}): Promise<T> {
  try {
    return (await callJson<T>(`${metaBase()}${path}`, { service: "Meta", method: o.method, query: o.query, json: o.json, headers: { authorization: `Bearer ${token}` }, timeoutMs: 60_000 })).data;
  } catch (e) {
    if (e instanceof ServiceError) throw new ServiceError(metaWords(e), e.status, e.body, e.retryAfter);
    throw e;
  }
}

export function metaClient(account: string, token: string): AdsClient {
  // Each upload is a session of numbered batches; the last says so.
  const upload = async (listId: string, hashes: string[], remove: boolean, done: Done) => {
    const session = { session_id: randomInt(1, 2 ** 47), estimated_num_total: hashes.length };
    for (let i = 0, n = 1; i < hashes.length; i += 10_000, n++) {
      const batch = hashes.slice(i, i + 10_000);
      const data = batch.map((h) => [h]);
      await graph(token, `/${encodeURIComponent(listId)}/users`, {
        method: "POST",
        query: remove ? { method: "DELETE" } : {},
        json: { payload: { schema: "EMAIL_SHA256", data }, session: { ...session, batch_seq: n, last_batch_flag: i + 10_000 >= hashes.length } },
      });
      // Meta answers once it has the batch: nothing to ask about later.
      await done(batch, null);
    }
  };
  return {
    platform: "meta",
    account,
    hash: metaHash,
    async findList(marker) {
      const r = await graph<{ data?: { id?: string; description?: string }[] }>(token, `/${account}/customaudiences`, { query: { fields: "id,description", limit: "500" } });
      return r.data?.find((x) => x.description?.includes(marker))?.id ?? null;
    },
    async createList(name, marker) {
      const r = await graph<{ id?: string }>(token, `/${account}/customaudiences`, {
        method: "POST",
        json: { name, subtype: "CUSTOM", customer_file_source: "USER_PROVIDED_ONLY", description: `Kept in step by Inboxmill (${marker}).` },
      });
      if (typeof r.id !== "string") throw new ServiceError(m("Meta did not say which audience it made."));
      return r.id;
    },
    add: (listId, hashes, done) => upload(listId, hashes, false, done),
    remove: (listId, hashes, done) => upload(listId, hashes, true, done),
    async describe(listId) {
      const r = await graph<{ approximate_count_lower_bound?: number; approximate_count_upper_bound?: number; operation_status?: { code?: number; description?: string }; delivery_status?: { code?: number; description?: string } }>(token, `/${encodeURIComponent(listId)}`, {
        query: { fields: "approximate_count_lower_bound,approximate_count_upper_bound,operation_status,delivery_status" },
      });
      return {
        sizeLow: r.approximate_count_lower_bound ?? null,
        sizeHigh: r.approximate_count_upper_bound ?? null,
        usable: r.delivery_status?.code === 200,
        note: r.delivery_status?.code !== 200 ? (r.delivery_status?.description ?? r.operation_status?.description ?? null) : null,
      };
    },
  };
}

export const metaAds: ConnectorDef = {
  id: "meta_ads",
  kind: "ads_meta",
  label: m("Meta ads"),
  group: m("Ads audiences"),
  detail: m("Send saved filters to a Facebook and Instagram ad account as Custom Audiences"),
  fields: [
    { name: "ad_account", label: m("Ad account ID"), placeholder: "act_1234567890", help: m("In Meta Ads Manager, the number beside the account name.") },
    { name: "token", label: m("System user access token"), secret: true, help: m("In Meta Business Settings, make a system user with access to the ad account and a token with ads_management. Inboxmill sends only hashed emails.") },
  ],
  async verify(config, secret) {
    const account = metaAccount(config.ad_account ?? "");
    if (!account) return { ok: false, error: m("An ad account ID is a number, like act_1234567890.") };
    try {
      const a = await graph<{ name?: string; currency?: string; tos_accepted?: Record<string, number> }>(secret, `/${account}`, { query: { fields: "name,currency,tos_accepted" } });
      const terms = !!a.tos_accepted?.custom_audience_tos;
      return { ok: true, config: { ad_account: account, account_name: String(a.name ?? account).slice(0, 200), terms } };
    } catch (e) {
      if (e instanceof ServiceError) return { ok: false, error: e.message };
      throw e;
    }
  },
};
