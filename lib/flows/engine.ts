import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, flows, suppressions } from "@/db/schema";
import { filterToSql } from "@/lib/contacts/filter";
import { queueFlowEmail } from "@/lib/campaigns/send";
import { deliverStep } from "@/lib/channels/deliver";
import { COUNTED } from "@/lib/shop/link";
import { findStep, firstOf, stepAfter, waitMinutes, type Step } from "./types";
import type { Filter } from "@/lib/contacts/filter-types";

type Due = { id: string; flow_id: string; contact_id: string; step: number; step_id: string | null; entry_key: string };
const HOLD_MINUTES = 10;
const REMOVED = "The step they were waiting at was removed.";

/** Moves one person as far as they can go right now: up to the next wait, or to the end. */
async function advanceRun(run: Due, steps: Step[], now: Date): Promise<void> {
  let passed = run.step;
  // A run from before branches knows its place only as a number: the step at that place in the top list.
  let id: string = run.step_id ?? steps[run.step]?.id ?? "";
  const save = (set: Partial<typeof flowRuns.$inferInsert>) => db.update(flowRuns).set({ heldUntil: null, ...set }).where(eq(flowRuns.id, run.id));
  const matches = async (filter: Filter) => (await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, run.contact_id), filterToSql(filter)))).length > 0;
  for (;;) {
    if (id === "") return void (await save({ step: passed, stepId: "", status: "done" }));
    const step = findStep(steps, id);
    if (!step) return void (await save({ status: "left", reason: REMOVED }));
    let next = stepAfter(steps, id) ?? "";
    if (step.type === "wait") return void (await save({ step: passed + 1, stepId: next, nextAt: new Date(now.getTime() + waitMinutes(step) * 60_000) }));
    if (step.type === "check") {
      if (!(await matches(step.filter))) return void (await save({ step: passed, stepId: id, status: "left", reason: "Did not match the condition." }));
    } else if (step.type === "split") {
      next = firstOf(steps, (await matches(step.filter)) ? step.yes : step.no, step.id);
    } else if (step.type === "email") {
      // Consent is looked at now, not when the person entered: they may have unsubscribed while waiting.
      const [c] = await db.select({ id: contacts.id, email: contacts.email, status: contacts.status }).from(contacts).where(eq(contacts.id, run.contact_id));
      const [blocked] = c ? await db.select({ email: suppressions.email }).from(suppressions).where(eq(suppressions.email, c.email)) : [];
      if (c && c.status === "subscribed" && !blocked) await queueFlowEmail(step.campaignId, c, run.entry_key);
    } else {
      const r = await deliverStep({ runId: run.id, contactId: run.contact_id, step, now });
      if (typeof r === "object") return void (await save({ step: passed, stepId: id, nextAt: r.waitUntil })); // quiet hours: the same step again later
    }
    passed++;
    id = next;
    // Saved after every step, so a crash repeats at most the step it was in, and every message step is safe to repeat.
    await db.update(flowRuns).set({ step: passed, stepId: id }).where(eq(flowRuns.id, run.id));
  }
}

/** The worker's round: moves everyone in a live flow whose time has come. Safe to run several at once. Returns how many people moved. */
export async function advanceFlows(now: Date = new Date(), limit = 200): Promise<number> {
  const due = await db.execute<Due>(sql`
    update flow_runs set held_until = ${now.toISOString()}::timestamptz + make_interval(mins => ${HOLD_MINUTES})
    where id in (
      select r.id from flow_runs r join flows f on f.id = r.flow_id
      where f.status = 'live' and r.status = 'waiting' and r.next_at <= ${now.toISOString()}::timestamptz and (r.held_until is null or r.held_until <= ${now.toISOString()}::timestamptz)
      order by r.next_at for update of r skip locked limit ${limit})
    returning id, flow_id, contact_id, step, step_id, entry_key`);
  const stepsOf = new Map<string, Step[]>();
  for (const run of due.rows) {
    if (!stepsOf.has(run.flow_id)) {
      const [f] = await db.select({ steps: flows.steps }).from(flows).where(eq(flows.id, run.flow_id));
      stepsOf.set(run.flow_id, (f?.steps ?? []) as Step[]);
    }
    try {
      await advanceRun(run, stepsOf.get(run.flow_id)!, now);
    } catch (e) {
      // The hold runs out by itself and the run is tried again.
      console.error("[flows] a run failed", run.id, e instanceof Error ? e.message : e);
    }
  }
  return due.rows.length;
}

/** Once a day: people whose last paid order is as old as a live win-back flow asks for enter it. Returns how many entered. */
export async function enterWinback(): Promise<number> {
  const r = await db.execute(sql`
    insert into flow_runs (flow_id, contact_id)
    select f.id, c.id from flows f join contacts c on c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'no_order' and ${notWaiting(sql`f.id`, sql`c.id`)}
      and (select max(o.placed_at) from orders o where o.contact_id = c.id and o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)})) <= now() - make_interval(days => (f.trigger ->> 'days')::int)
    on conflict do nothing`);
  return r.rowCount ?? 0;
}

const counted = sql.join(COUNTED.map((s) => sql`${s}`), sql`, `);
/** Nobody is in the same flow twice at the same time. */
const notWaiting = (flow: SQL, contact: SQL) => sql`not exists (select 1 from flow_runs w where w.flow_id = ${flow} and w.contact_id = ${contact} and w.status = 'waiting')`;
const LOOK_BACK_DAYS = 7;

/**
 * Every 15 minutes: abandoned carts, abandoned browsing and dates. Each occasion has its own entry key, so a person
 * comes in once for each cart, each day of browsing, each year. Only the last 7 days count, so a flow turned on today
 * does not write about old carts. Returns how many people entered.
 */
export async function enterTimedFlows(now: Date = new Date()): Promise<number> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const since = sql`${at} - make_interval(days => ${LOOK_BACK_DAYS})`;
  const latest = (kind: string) =>
    sql`(select distinct on (contact_id) id, contact_id, created_at from site_events where kind = ${kind} and contact_id is not null and created_at > ${since} and created_at <= ${at} order by contact_id, created_at desc)`;
  const noOrderSince = (contact: SQL, t: SQL) => sql`not exists (select 1 from orders o where o.contact_id = ${contact} and o.status in (${counted}) and o.placed_at >= ${t})`;
  const hours = sql`make_interval(hours => (f.trigger ->> 'hours')::int)`;
  let entered = 0;
  const carts = await db.execute(sql`
    insert into flow_runs (flow_id, contact_id, entry_key)
    select f.id, e.contact_id, 'cart:' || e.id from flows f
    join ${latest("add_to_cart")} e on e.created_at <= ${at} - ${hours}
    join contacts c on c.id = e.contact_id and c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'cart_abandoned'
      and ${noOrderSince(sql`e.contact_id`, sql`e.created_at`)} and ${notWaiting(sql`f.id`, sql`e.contact_id`)}
    on conflict do nothing`);
  entered += carts.rowCount ?? 0;
  const browsing = await db.execute(sql`
    insert into flow_runs (flow_id, contact_id, entry_key)
    select f.id, e.contact_id, 'browse:' || to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD') from flows f
    join ${latest("product_view")} e on e.created_at <= ${at} - ${hours}
    join contacts c on c.id = e.contact_id and c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'browse_abandoned'
      and not exists (select 1 from site_events a where a.contact_id = e.contact_id and a.kind = 'add_to_cart' and a.created_at >= e.created_at)
      and ${noOrderSince(sql`e.contact_id`, sql`e.created_at`)} and ${notWaiting(sql`f.id`, sql`e.contact_id`)}
    on conflict do nothing`);
  entered += browsing.rowCount ?? 0;
  // The day the flow is about: today, or some days ahead. A field holds YYYY-MM-DD or MM-DD; the year in it does not matter.
  const day = sql`((${at} at time zone 'UTC')::date + (f.trigger ->> 'daysBefore')::int)`;
  const dates = await db.execute(sql`
    insert into flow_runs (flow_id, contact_id, entry_key)
    select f.id, c.id, 'date:' || to_char(${day}, 'YYYY') from flows f
    join contacts c on c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'date'
      and case when f.trigger ->> 'field' = 'created_at'
        then to_char(c.created_at at time zone 'UTC', 'MM-DD') = to_char(${day}, 'MM-DD') and extract(year from c.created_at at time zone 'UTC') < extract(year from ${day})
        else coalesce(c.fields ->> (f.trigger ->> 'field'), '') ~ '^([0-9]{4}-)?[0-9]{2}-[0-9]{2}$' and right(c.fields ->> (f.trigger ->> 'field'), 5) = to_char(${day}, 'MM-DD')
      end
      and ${notWaiting(sql`f.id`, sql`c.id`)}
    on conflict do nothing`);
  entered += dates.rowCount ?? 0;
  return entered;
}
