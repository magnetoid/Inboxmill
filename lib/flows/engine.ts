import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, flows, suppressions } from "@/db/schema";
import { filterToSql } from "@/lib/contacts/filter";
import { queueFlowEmail } from "@/lib/campaigns/send";
import { deliverStep } from "@/lib/channels/deliver";
import { COUNTED } from "@/lib/shop/link";
import { waitMinutes, type Step } from "./types";

type Due = { id: string; flow_id: string; contact_id: string; step: number };
const HOLD_MINUTES = 10;

/** Moves one person as far as they can go right now: up to the next wait, or to the end. */
async function advanceRun(run: Due, steps: Step[], now: Date): Promise<void> {
  let at = run.step;
  const save = (set: Partial<typeof flowRuns.$inferInsert>) => db.update(flowRuns).set({ heldUntil: null, ...set }).where(eq(flowRuns.id, run.id));
  for (;;) {
    const step = steps[at];
    if (!step) return void (await save({ step: at, status: "done" }));
    if (step.type === "wait") return void (await save({ step: at + 1, nextAt: new Date(now.getTime() + waitMinutes(step) * 60_000) }));
    if (step.type === "check") {
      const [match] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, run.contact_id), filterToSql(step.filter)));
      if (!match) return void (await save({ step: at, status: "left", reason: "Did not match the condition." }));
    } else if (step.type === "email") {
      // Consent is looked at now, not when the person entered: they may have unsubscribed while waiting.
      const [c] = await db.select({ id: contacts.id, email: contacts.email, status: contacts.status }).from(contacts).where(eq(contacts.id, run.contact_id));
      const [blocked] = c ? await db.select({ email: suppressions.email }).from(suppressions).where(eq(suppressions.email, c.email)) : [];
      if (c && c.status === "subscribed" && !blocked) await queueFlowEmail(step.campaignId, c);
    } else {
      const r = await deliverStep({ runId: run.id, contactId: run.contact_id, step, now });
      if (typeof r === "object") return void (await save({ step: at, nextAt: r.waitUntil })); // quiet hours: the same step again later
    }
    at++;
    // Saved after every step, so a crash repeats at most the step it was in, and every message step is safe to repeat.
    await db.update(flowRuns).set({ step: at }).where(eq(flowRuns.id, run.id));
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
    returning id, flow_id, contact_id, step`);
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
    where f.status = 'live' and f.trigger ->> 'type' = 'no_order'
      and (select max(o.placed_at) from orders o where o.contact_id = c.id and o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)})) <= now() - make_interval(days => (f.trigger ->> 'days')::int)
    on conflict do nothing`);
  return r.rowCount ?? 0;
}
