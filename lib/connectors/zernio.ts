import { callJson, ServiceError } from "./http";
import type { ConnectorDef } from "./types";
import { m } from "@/lib/i18n/translate";

export const zernioBase = () => (process.env.ZERNIO_API_BASE ?? "https://api.zernio.com/v2").replace(/\/+$/, "");

/** Zernio's refusals in words the owner can act on. */
export function zernioWords(e: ServiceError): string {
  if (e.status === 401) return m("Zernio refused this key. Check it in your Zernio account.");
  const said = (e.body as { error?: { message?: unknown } } | null)?.error?.message;
  const why = typeof said === "string" ? said.trim().slice(0, 300) : "";
  if (e.status === 402) return `Your Zernio plan does not allow this${why ? `: ${why}` : "."}`;
  if (e.status === 429) return m("Zernio is busy. Try again in a minute.");
  return why && e.status !== null && e.status < 500 ? `Zernio: ${why}` : e.message;
}

export const zernio: ConnectorDef = {
  id: "zernio",
  kind: "social",
  label: "Zernio",
  group: m("Social"),
  detail: m("Post to Instagram, Facebook, LinkedIn, TikTok, X and more with one key"),
  fields: [{ name: "api_key", label: m("API key"), secret: true, placeholder: "sk_…", help: m("Make a key in your Zernio account. Zernio is a paid service with its own plans.") }],
  async verify(_config, secret) {
    if (!/^sk_\S{6,}$/.test(secret)) return { ok: false, error: m("A Zernio key starts with sk_.") };
    try {
      const { data } = await callJson<{ data?: unknown }>(`${zernioBase()}/profiles`, { service: "Zernio", headers: { authorization: `Bearer ${secret}` } });
      return Array.isArray(data?.data) ? { ok: true } : { ok: false, error: m("Zernio gave an answer Inboxmill could not read.") };
    } catch (e) {
      if (e instanceof ServiceError) return { ok: false, error: zernioWords(e) };
      throw e;
    }
  },
};
