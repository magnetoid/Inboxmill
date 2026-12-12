// Who a campaign goes to: the one rule used for counting, freezing the list and approvals.
import { count, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { filterToSql, parseFilter, recipientsWhere, type Filter } from "@/lib/contacts/filter";

export type Channel = "email" | "sms" | "whatsapp";
export const CHANNELS: Channel[] = ["email", "sms", "whatsapp"];
export const isChannel = (v: unknown): v is Channel => typeof v === "string" && (CHANNELS as string[]).includes(v);

type Audience = { filter: unknown; topicId?: string | null; channel?: string; resendOf?: string | null };

const filterOf = (c: Audience): Filter | null => (c.filter == null ? null : parseFilter(c.filter));

/** Got that campaign, and neither opened it nor clicked in it. */
const didNotOpen = (campaignId: string) =>
  sql`exists (select 1 from sends s where s.campaign_id = ${campaignId} and s.contact_id = ${contacts.id} and s.status = 'sent' and s.first_opened_at is null and s.first_clicked_at is null)`;

const topicWhere = (c: Audience): SQL => (c.topicId ? sql` and not exists (select 1 from topic_optouts o where o.contact_id = ${contacts.id} and o.topic_id = ${c.topicId})` : sql``);
/** Everyone an email may go to, quiet or not. */
const emailWhere = (c: Audience): SQL => sql`${recipientsWhere(filterOf(c))}${topicWhere(c)}${c.resendOf ? sql` and ${didNotOpen(c.resendOf)}` : sql``}`;

/** The filter asks about quiet people itself. */
const asksQuiet = (f: Filter | null): boolean => !!f?.conditions.some((c) => ("conditions" in c ? asksQuiet(c) : c.type === "quiet"));

/** The contacts a campaign may go to. Email: subscribed, not suppressed, and not gone quiet (unless the filter asks for those). Text: a number and consent for that channel. */
export function campaignRecipientsWhere(c: Audience): SQL {
  const filter = filterOf(c);
  if (c.channel === "sms" || c.channel === "whatsapp") {
    const consent = c.channel === "sms" ? contacts.smsConsentAt : contacts.whatsappConsentAt;
    // A spam complaint ends every channel, and someone who has not confirmed their signup is not a contact yet.
    return sql`${contacts.phone} is not null and ${consent} is not null and ${contacts.status} not in ('complained', 'pending') and ${filterToSql(filter)}${topicWhere(c)}`;
  }
  return asksQuiet(filter) ? emailWhere(c) : sql`${emailWhere(c)} and ${contacts.quietAt} is null`;
}

/** A text goes once to each number, however many contacts share it. */
export async function countCampaignRecipients(c: Audience): Promise<number> {
  if (c.channel === "sms" || c.channel === "whatsapp") {
    const [t] = await db.select({ n: sql<number>`count(distinct ${contacts.phone})::int` }).from(contacts).where(campaignRecipientsWhere(c));
    return t.n;
  }
  const [r] = await db.select({ n: count() }).from(contacts).where(campaignRecipientsWhere(c));
  return r.n;
}

/** How many more would get this campaign had they not stopped reading. 0 when the filter asks for them itself. */
export async function countQuietLeftOut(c: Audience): Promise<number> {
  if ((c.channel ?? "email") !== "email" || asksQuiet(filterOf(c))) return 0;
  const [r] = await db.select({ n: count() }).from(contacts).where(sql`${emailWhere(c)} and ${contacts.quietAt} is not null`);
  return r.n;
}
