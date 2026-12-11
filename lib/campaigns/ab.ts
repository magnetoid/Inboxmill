// A/B tests of the subject line: a test group gets A or B, the rest waits for the winner.
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { campaigns, sends, type AbTest } from "@/db/schema";

export type Variant = "a" | "b";
type AbCampaign = { id: string; abTest: AbTest | null; abWinner: string | null; startedAt: Date | null; channel?: string };

/** Only email campaigns are tested. */
export const testing = (c: AbCampaign): c is AbCampaign & { abTest: AbTest } => !!c.abTest && (c.channel ?? "email") === "email";

/**
 * When the test group has had its time: counted from the last test email, because a warm-up or a pause can spread the group over days.
 * Null while some of the group have not had theirs. Those being tried again after a failure are not waited for.
 */
export async function decideAt(c: AbCampaign & { abTest: AbTest }): Promise<Date | null> {
  const [r] = (
    await db.execute<{ open: number; last: string | null }>(
      sql`select count(*) filter (where status in ('queued', 'sending', 'handing'))::int as open, max(sent_at) as last from sends where campaign_id = ${c.id} and variant is not null and attempts = 0`,
    )
  ).rows;
  if (r.open > 0) return null;
  return new Date(Math.max((c.startedAt ?? new Date()).getTime(), r.last ? new Date(r.last).getTime() : 0) + c.abTest.waitHours * 3600_000);
}

/** Picks the test group at random, half A and half B, once the recipient list is fixed. Everyone else gets no variant and waits. */
export async function assignVariants(tx: Tx, c: AbCampaign): Promise<void> {
  if (!testing(c)) return;
  const [{ n }] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from sends where campaign_id = ${c.id}`)).rows;
  // An even group, at least one of each.
  const group = Math.max(2, 2 * Math.round((n * c.abTest.testPercent) / 200));
  await tx.execute(
    sql`with pick as (select id, row_number() over (order by random()) as rn from sends where campaign_id = ${c.id} and variant is null)
        update sends set variant = case when pick.rn % 2 = 1 then 'a' else 'b' end
        from pick where sends.id = pick.id and pick.rn <= ${group}`,
  );
}

/** SQL for "this row may be sent now": test rows always, the rest only once a winner is known. */
export const releasedSql = (campaignId: string) =>
  sql`(variant is not null or exists (select 1 from campaigns c where c.id = ${campaignId} and (c.ab_test is null or c.ab_winner is not null or c.channel <> 'email')))`;

type Counts = { sent: number; opened: number; clicked: number };

/** Sent, opened and clicked for A, B and the rest. */
async function counts(campaignId: string): Promise<Record<"a" | "b" | "rest", Counts>> {
  const rows = (
    await db.execute<{ v: string | null; sent: number; opened: number; clicked: number }>(
      sql`select variant as v,
                 count(*) filter (where status in ('sent', 'bounced', 'complained'))::int as sent,
                 count(first_opened_at)::int as opened,
                 count(first_clicked_at)::int as clicked
          from sends where campaign_id = ${campaignId} group by variant`,
    )
  ).rows;
  const of = (v: string | null): Counts => {
    const r = rows.find((x) => x.v === v);
    return { sent: r?.sent ?? 0, opened: r?.opened ?? 0, clicked: r?.clicked ?? 0 };
  };
  return { a: of("a"), b: of("b"), rest: of(null) };
}

/** Decides the winner when the wait is over. Returns it, or null while still waiting. A tie goes to A. */
export async function decideIfDue(c: AbCampaign, now: Date = new Date()): Promise<Variant | null> {
  if (!testing(c)) return null;
  if (c.abWinner) return c.abWinner as Variant;
  const at = await decideAt(c);
  if (!at || now < at) return null;
  const k = await counts(c.id);
  const score = (x: Counts) => (x.sent ? (c.abTest.metric === "clicks" ? x.clicked : x.opened) / x.sent : 0);
  const winner: Variant = score(k.b) > score(k.a) ? "b" : "a";
  await db.update(campaigns).set({ abWinner: winner, abDecidedAt: now }).where(and(eq(campaigns.id, c.id), isNull(campaigns.abWinner)));
  const [after] = await db.select({ w: campaigns.abWinner }).from(campaigns).where(eq(campaigns.id, c.id));
  return (after?.w as Variant) ?? winner;
}

/** What the report shows. Null when the campaign has no test. */
export async function abResults(campaignId: string) {
  const [c] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c || !testing(c)) return null;
  const k = await counts(campaignId);
  return { metric: c.abTest!.metric, subjectA: c.subject, subjectB: c.abTest!.subjectB, winner: (c.abWinner as Variant | null) ?? null, decideAt: c.abWinner ? null : await decideAt(c as AbCampaign & { abTest: AbTest }), ...k };
}

/** Rows still waiting for the winner. */
export async function heldCount(campaignId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(sends).where(and(eq(sends.campaignId, campaignId), eq(sends.status, "queued"), isNull(sends.variant)));
  return r.n;
}
