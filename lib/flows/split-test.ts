// Tests of two ways in a flow: a split by chance that picks the better branch once enough people went through.
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { flows } from "@/db/schema";
import { COUNTED } from "@/lib/shop/link";
import { allSteps, type SplitTest, type Step } from "./types";

type Split = Extract<Step, { type: "split" }>;
/** People get this long to open, click or order before they count. */
export const SETTLE_DAYS = 3;
/** Larger than luck explains 9 times out of 10. */
const CLEAR = 1.645;
/** With this many times the people asked for, a close race is called too. */
const ENOUGH = 4;

export type Side = { people: number; good: number };
export type TestState = { since: string; winner?: "yes" | "no"; at?: string };
export const splitTests = (steps: Step[]) => allSteps(steps).filter((s): s is Split & { test: SplitTest } => s.type === "split" && !!s.percent && !!s.test);
export const branchEmails = (branch: Step[]) => allSteps(branch).flatMap((s) => (s.type === "email" ? [s.campaignId] : []));

/** People who took each branch at least three days ago, and how many of them did what is measured. */
export async function testCounts(flowId: string, s: Split & { test: SplitTest }, since: string, now: Date): Promise<{ yes: Side; no: Side }> {
  const opened = (branch: Step[]): SQL => {
    const ids = branchEmails(branch);
    if (!ids.length) return sql`false`;
    return sql`exists (select 1 from sends s where s.contact_id = r.contact_id and s.entry_key = r.entry_key and s.campaign_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) and ${s.test.metric === "clicks" ? sql`s.first_clicked_at` : sql`s.first_opened_at`} is not null)`;
  };
  const good =
    s.test.metric === "orders"
      ? sql`exists (select 1 from orders o where o.contact_id = r.contact_id and o.status in (${sql.join(COUNTED.map((x) => sql`${x}`), sql`, `)}) and o.placed_at >= p.at)`
      : sql`case when p.outcome = 'yes' then ${opened(s.yes)} else ${opened(s.no)} end`;
  const { rows } = await db.execute<{ outcome: string; people: number; good: number }>(sql`
    select outcome, count(*)::int as people, count(*) filter (where good)::int as good from (
      select p.outcome, ${good} as good from flow_passes p join flow_runs r on r.id = p.run_id
      where r.flow_id = ${flowId} and p.step_id = ${s.id} and p.outcome in ('yes', 'no')
        and p.at >= ${since}::timestamptz and p.at <= ${now.toISOString()}::timestamptz - make_interval(days => ${SETTLE_DAYS})) x group by 1`);
  const of = (o: string): Side => {
    const r = rows.find((x) => x.outcome === o);
    return { people: r?.people ?? 0, good: r?.good ?? 0 };
  };
  return { yes: of("yes"), no: of("no") };
}

/** Who won, or null while it is too early. A tie goes to the first branch. */
export function winnerOf(yes: Side, no: Side, people: number): "yes" | "no" | null {
  const least = Math.min(yes.people, no.people);
  if (least < people || !least) return null;
  const [a, b] = [yes.good / yes.people, no.good / no.people];
  const all = (yes.good + no.good) / (yes.people + no.people);
  const error = Math.sqrt(all * (1 - all) * (1 / yes.people + 1 / no.people));
  if (least < people * ENOUGH && !(error > 0 && Math.abs(a - b) / error >= CLEAR)) return null;
  return b > a ? "no" : "yes";
}

/** Every 15 minutes: calls the tests that are ripe. Returns how many. */
export async function decideSplitTests(now: Date = new Date()): Promise<number> {
  let called = 0;
  const live = await db.select({ id: flows.id, steps: flows.steps, tests: flows.tests }).from(flows).where(eq(flows.status, "live"));
  for (const f of live)
    for (const s of splitTests((f.steps ?? []) as Step[])) {
      const state = f.tests[s.id];
      if (!state || state.winner) continue;
      const c = await testCounts(f.id, s, state.since, now);
      const winner = winnerOf(c.yes, c.no, s.test.people);
      if (!winner) continue;
      // Only if the test is still the one that was counted: the owner may have started it over meanwhile.
      const r = await db.execute(sql`update flows set tests = jsonb_set(tests, array[${s.id}::text], ${JSON.stringify({ since: state.since, winner, at: now.toISOString() })}::jsonb)
        where id = ${f.id} and tests -> ${s.id}::text ->> 'since' = ${state.since} and tests -> ${s.id}::text -> 'winner' is null`);
      called += r.rowCount ?? 0;
    }
  return called;
}
