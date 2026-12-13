// Every outside service Inboxmill can be connected to. Settings, and what an agent may ask
// to connect, are both made from this list.
import { z } from "zod";
import { recordAudit, type Actor } from "@/lib/audit";
import { m, makeT, type T } from "@/lib/i18n/translate";
import { getConnection, removeConnection, saveConnection, secretOf } from "./store";
import type { ConnectorDef, VerifyResult } from "./types";
import { zernio } from "./zernio";
import { googleAds } from "@/lib/ads/google";
import { metaAds } from "@/lib/ads/meta";

export const CONNECTORS: ConnectorDef[] = [
  { id: "smtp", kind: "mail", label: m("Any SMTP server"), group: m("Email sending"), detail: m("Bring your own mail server"), panel: "mail" },
  { id: "ses", kind: "mail", label: "Amazon SES", group: m("Email sending"), detail: m("Low cost at volume, reports bounces"), panel: "mail" },
  { id: "postmark", kind: "mail", label: "Postmark", group: m("Email sending"), detail: m("Fast delivery, reports bounces"), panel: "mail" },
  { id: "resend", kind: "mail", label: "Resend", group: m("Email sending"), detail: m("Simple API, reports bounces"), panel: "mail" },
  { id: "mailgun", kind: "mail", label: "Mailgun", group: m("Email sending"), detail: m("US or EU, reports bounces"), panel: "mail" },
  { id: "sendgrid", kind: "mail", label: "SendGrid", group: m("Email sending"), detail: m("Twilio SendGrid, reports bounces"), panel: "mail" },
  { id: "woocommerce", kind: "shop", label: "WooCommerce", group: m("Shop"), detail: m("Orders and products, reported as they change"), panel: "shop" },
  { id: "shopify", kind: "shop", label: "Shopify", group: m("Shop"), detail: m("Orders and products, reported as they change"), panel: "shop" },
  { id: "vendure", kind: "shop", label: "Vendure", group: m("Shop"), detail: m("Orders and products, every 15 minutes"), panel: "shop" },
  { id: "medusa", kind: "shop", label: "Medusa", group: m("Shop"), detail: m("Orders and products, every 15 minutes"), panel: "shop" },
  { id: "payload", kind: "shop", label: "Payload", group: m("Shop"), detail: m("Orders and products, every 15 minutes"), panel: "shop" },
  { id: "twilio", kind: "text", label: "Twilio", group: m("SMS and WhatsApp"), detail: m("Text messages in flows"), panel: "text" },
  zernio,
  metaAds,
  googleAds,
];

export const findConnector = (id: string): ConnectorDef | undefined => CONNECTORS.find((c) => c.id === id);

/** Those set up with the general dialog: all an agent may ask for beyond the three with their own panel. */
export const DIALOG_CONNECTORS = CONNECTORS.filter((c) => c.fields?.length);

/** English, for agents and the API. Settings passes the reader's own. */
const ENGLISH = makeT("en", {});

/** A connector's fields as a check on what was typed. The secret may be empty: that keeps the saved one. */
export const schemaOf = (def: ConnectorDef, t: T = ENGLISH) =>
  z.object(Object.fromEntries((def.fields ?? []).map((f) => [f.name, f.secret ? z.string().trim().max(f.max ?? 1000).default("") : z.string().trim().min(1, t("Enter: {field}", { field: t(f.label) })).max(f.max ?? 500)])));

const split = (def: ConnectorDef, values: Record<string, string>) => {
  const secretField = def.fields!.find((f) => f.secret)!.name;
  const { [secretField]: secret, ...config } = values;
  return { secret, config };
};

/** What the owner reads before allowing an agent's request. Never the secret. */
export function describeValues(def: ConnectorDef, values: Record<string, string>): string {
  const { secret, config } = split(def, values);
  const shown = def.fields!.filter((f) => !f.secret).map((f) => `${f.label}: ${config[f.name]}.`);
  return [`Connect ${def.label}.`, ...shown, secret ? "" : "Keeps the saved key."].filter(Boolean).join(" ");
}

/** Checks the values with the service, then saves them. Errors are in `t`'s language: English unless Settings passes another. */
export async function connect(id: string, raw: unknown, actor: Actor, t: T = ENGLISH): Promise<{ ok: true } | { ok: false; error: string }> {
  const def = findConnector(id);
  if (!def?.fields) return { ok: false, error: t("That service is not available.") };
  const parsed = schemaOf(def, t).safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { secret: typed, config } = split(def, parsed.data as Record<string, string>);
  const before = await getConnection(def.kind);
  const secret = typed || (before?.connector === def.id ? secretOf(before) : "");
  if (!secret) {
    const label = t(def.fields.find((f) => f.secret)!.label);
    // German keeps its nouns capitalised.
    return { ok: false, error: t("Enter the {field}.", { field: t.locale === "de" ? label : label.replace(/^(?![A-Z]{2})./, (c) => c.toLowerCase()) }) };
  }
  const check: VerifyResult = def.verify ? await def.verify(config, secret) : { ok: true };
  if (!check.ok) return { ok: false, error: t(check.error) };
  // A different key is a different account: nothing remembered about the old one holds.
  const state = check.state ?? (typed && before && typed !== secretOf(before) ? {} : undefined);
  await saveConnection({ kind: def.kind, connector: def.id, config: { ...config, ...check.config }, secret, state });
  await recordAudit(actor, "connection.saved", def.id, `Connected ${def.label}`);
  return { ok: true };
}

export async function disconnect(id: string, actor: Actor): Promise<void> {
  const def = findConnector(id);
  if (!def?.fields) return;
  if ((await getConnection(def.kind))?.connector !== def.id) return;
  await removeConnection(def.kind);
  await recordAudit(actor, "connection.removed", def.id, `Disconnected ${def.label}`);
}
