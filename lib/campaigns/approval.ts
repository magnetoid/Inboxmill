import { m } from "@/lib/i18n/translate";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts } from "@/db/schema";
import { recipientsWhere, type Filter } from "@/lib/contacts/filter";
import { campaignRecipientsWhere } from "./audience";
import { checkReady, startCampaign } from "./send";
import { blocksOfB, campaignHtml, getCampaign, keepPosts, WAITING, type Campaign } from "./service";

export { WAITING };

type R<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const NOT_WAITING = m("This campaign is not waiting for approval.");
const waiting = (id: string) => and(eq(campaigns.id, id), eq(campaigns.status, "awaiting_approval"));
const cleared = { requestedSendAt: null, requestNote: null, requestedByKeyId: null, requestedAt: null, requestedRecipients: null };

/**
 * An agent asks the owner to send a draft, now or at a given time. Nothing is sent and nothing can be
 * changed until the owner approves or declines, or the request is withdrawn.
 */
export async function requestSend(campaignId: string, opts: { keyId: string; at?: Date; note?: string }): Promise<R<{ recipients: number }>> {
  const ready = await checkReady(await getCampaign(campaignId), ["draft"], opts.at);
  if (!ready.ok) return ready;
  // The owner approves the blog posts they see, not whatever is newest by then.
  const kept = await keepPosts((await getCampaign(campaignId))!);
  if (kept.error) return { ok: false, error: kept.error };
  const [row] = await db
    .update(campaigns)
    .set({
      status: "awaiting_approval",
      requestedSendAt: opts.at ?? null,
      requestNote: opts.note?.trim().slice(0, 500) || null,
      requestedByKeyId: opts.keyId,
      requestedAt: new Date(),
      requestedRecipients: ready.recipients,
      declineReason: null,
    })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "draft")))
    .returning({ id: campaigns.id });
  if (!row) return { ok: false, error: WAITING };
  return { ok: true, recipients: ready.recipients };
}

/** The agent takes its request back. */
export async function withdrawRequest(campaignId: string): Promise<R> {
  const [row] = await db.update(campaigns).set({ status: "draft", ...cleared }).where(waiting(campaignId)).returning({ id: campaigns.id });
  return row ? { ok: true } : { ok: false, error: NOT_WAITING };
}

/** The owner says no. The reason is kept on the draft so the agent can read it. */
export async function declineRequest(campaignId: string, reason?: string): Promise<R> {
  const [row] = await db
    .update(campaigns)
    .set({ status: "draft", ...cleared, declineReason: reason?.trim().slice(0, 500) || m("Declined.") })
    .where(waiting(campaignId))
    .returning({ id: campaigns.id });
  return row ? { ok: true } : { ok: false, error: NOT_WAITING };
}

/**
 * The owner says yes. For a later time the recipient list is fixed right now, so the owner approves
 * the exact people and nobody added afterwards is included.
 */
export async function approveRequest(
  campaignId: string,
  opts: { sendNow?: boolean; /** What the approval page showed. The approval holds only for exactly that. */ seen?: { requestedAt: string; recipients: number } } = {},
): Promise<R<{ recipients: number; scheduled: boolean }>> {
  const c = await getCampaign(campaignId);
  if (c?.status !== "awaiting_approval") return { ok: false, error: NOT_WAITING };
  const at = opts.sendNow ? null : c.requestedSendAt;
  if (at && at.getTime() <= Date.now()) return { ok: false, error: m("The requested time has passed. Send now or decline.") };
  const seen = opts.seen ? { requestedAt: new Date(opts.seen.requestedAt), recipients: opts.seen.recipients } : undefined;
  const started = at
    ? await startCampaign(campaignId, { from: "awaiting_approval", at, fixRecipientsNow: true, seen })
    : await startCampaign(campaignId, { from: "awaiting_approval", seen });
  return started.ok ? { ok: true, recipients: started.recipients, scheduled: !!at } : started;
}

export type FieldValues = { field: string; different: number; empty: number; common: { value: string; people: number }[]; longest: string[] };

/**
 * What the personal fields of an email hold for the people who would get it: how many different values,
 * the most common ones and the longest ones. The preview shows a sample person; this shows the real words.
 */
/** `audience` is a campaign, or a bare filter (everyone subscribed it keeps). */
export async function personalValues(audience: Filter | null | { filter: unknown; topicId?: string | null; channel?: string; resendOf?: string | null }, fields: string[]): Promise<FieldValues[]> {
  const who = audience && "filter" in audience ? await campaignRecipientsWhere(audience) : await recipientsWhere(audience as Filter | null);
  const out: FieldValues[] = [];
  for (const field of fields.slice(0, 20)) {
    const col: SQL | null =
      field === "first_name" ? sql`${contacts.firstName}` : field === "last_name" ? sql`${contacts.lastName}` : field === "email" ? sql`${contacts.email}::text` : field.startsWith("fields.") ? sql`${contacts.fields}->>${field.slice(7)}` : null;
    if (!col) continue;
    const people = sql`(select nullif(btrim(${col}), '') as v from ${contacts} where ${who}) t`;
    const [totals, common, longest] = await Promise.all([
      db.execute<{ different: number; empty: number }>(sql`select count(distinct v)::int as different, (count(*) - count(v))::int as empty from ${people}`),
      db.execute<{ v: string; n: number }>(sql`select v, count(*)::int as n from ${people} where v is not null group by v order by n desc, v limit 5`),
      db.execute<{ v: string }>(sql`select v from ${people} where v is not null group by v order by length(v) desc, v limit 3`),
    ]);
    out.push({
      field,
      different: totals.rows[0].different,
      empty: totals.rows[0].empty,
      common: common.rows.map((r) => ({ value: r.v, people: r.n })),
      longest: longest.rows.map((r) => r.v),
    });
  }
  return out;
}

/**
 * Everything of a campaign that reaches people, for the approval page and for the checks that hold
 * personal fields still. `subject` and `html` feed personalFields: for a text campaign they carry its message,
 * for an A/B test also subject B and preview text B.
 */
export async function campaignWords(c: Campaign): Promise<{ subject: string; html: string; text: string | null; subjectB: string | null; previewTextB: string | null }> {
  if (c.channel === "sms" || c.channel === "whatsapp") return { subject: c.text, html: "", text: c.text, subjectB: null, previewTextB: null };
  let html = await campaignHtml(c);
  const b = c.abTest;
  const other = blocksOfB(c);
  if (other) html += await campaignHtml({ ...c, blocks: other, previewText: b?.previewTextB || c.previewText });
  return { subject: [c.subject, b?.subjectB ?? "", b?.previewTextB ?? ""].join(" "), html, text: null, subjectB: b?.subjectB ?? null, previewTextB: b?.previewTextB || null };
}
