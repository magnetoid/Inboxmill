// Who a campaign goes to: the one rule used for counting, freezing the list and approvals.
import { count, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { filterToSql, freezeFilter, parseFilter, recipientsWhere, type Filter } from "@/lib/contacts/filter";

export type Channel = "email" | "sms" | "whatsapp";
export const CHANNELS: Channel[] = ["email", "sms", "whatsapp"];
export const isChannel = (v: unknown): v is Channel => typeof v === "string" && (CHANNELS as string[]).includes(v);

type Audience = { filter: unknown; topicId?: string | null; channel?: string; resendOf?: string | null };

/** Its filter, with the segments it leads to looked up. */
const filterOf = async (c: Audience): Promise<Filter | null> => (c.filter == null ? null : freezeFilter(parseFilter(c.filter)));

/** Got that campaign, and neither opened it nor clicked in it. */
const didNotOpen = (campaignId: string) =>
  sql`exists (select 1 from sends s where s.campaign_id = ${campaignId} and s.contact_id = ${contacts.id} and s.status = 'sent' and s.first_opened_at is null and s.first_clicked_at is null)`;

const topicWhere = (c: Audience): SQL => (c.topicId ? sql` and not exists (select 1 from topic_optouts o where o.contact_id = ${contacts.id} and o.topic_id = ${c.topicId})` : sql``);
/** Everyone an email may go to, quiet or not. */
const emailWhere = async (c: Audience, filter: Filter | null): Promise<SQL> => {
  const fits = await recipientsWhere(filter);
  return sql`${fits}${topicWhere(c)}${c.resendOf ? sql` and ${didNotOpen(c.resendOf)}` : sql``}`;
};

/** The filter asks about quiet people itself, or a segment it leads to does. */
const asksQuiet = (f: Filter | null): boolean => !!f?.conditions.some((c) => ("conditions" in c ? asksQuiet(c) : c.type === "segment" ? asksQuiet(c.filter ?? null) : c.type === "quiet"));

/** The contacts a campaign may go to. Email: subscribed, not suppressed, and not gone quiet (unless the filter asks for those). Text: a number and consent for that channel. */
export async function campaignRecipientsWhere(c: Audience): Promise<SQL> {
  const filter = await filterOf(c);
  if (c.channel === "sms" || c.channel === "whatsapp") {
    const consent = c.channel === "sms" ? contacts.smsConsentAt : contacts.whatsappConsentAt;
    // A spam complaint ends every channel, and someone who has not confirmed their signup is not a contact yet.
    const fits = await filterToSql(filter);
    return sql`${contacts.phone} is not null and ${consent} is not null and ${contacts.status} not in ('complained', 'pending') and ${fits}${topicWhere(c)}`;
  }
  const all = await emailWhere(c, filter);
  return asksQuiet(filter) ? all : sql`${all} and ${contacts.quietAt} is null`;
}

/** A text goes once to each number, however many contacts share it. */
export async function countCampaignRecipients(c: Audience): Promise<number> {
  if (c.channel === "sms" || c.channel === "whatsapp") {
    const [t] = await db.select({ n: sql<number>`count(distinct ${contacts.phone})::int` }).from(contacts).where(await campaignRecipientsWhere(c));
    return t.n;
  }
  const [r] = await db.select({ n: count() }).from(contacts).where(await campaignRecipientsWhere(c));
  return r.n;
}

/** How many more would get this campaign had they not stopped reading. 0 when the filter asks for them itself. */
export async function countQuietLeftOut(c: Audience): Promise<number> {
  if ((c.channel ?? "email") !== "email") return 0;
  const filter = await filterOf(c);
  if (asksQuiet(filter)) return 0;
  const all = await emailWhere(c, filter);
  const [r] = await db.select({ n: count() }).from(contacts).where(sql`${all} and ${contacts.quietAt} is not null`);
  return r.n;
}
