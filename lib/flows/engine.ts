import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowPasses, flowRuns, flows, suppressions } from "@/db/schema";
import { queueFlowEmail } from "@/lib/campaigns/send";
import { ownerZone } from "@/lib/campaigns/timing";
import { mayGetOrderEmail } from "@/lib/channels/consent";
import { deliverStep } from "@/lib/channels/deliver";
import { COUNTED } from "@/lib/shop/link";
import { quietZone } from "@/lib/channels/settings";
import { aboutMatches, startedBy, type Start } from "./about";
import { clockPassed, nextClock } from "./clock";
import { changeContact, notifyTeam, tellWebhook } from "./do";
import { eventKey, HAPPENED, mayEnter, ORDERED, plainKey } from "./enter";
import { contactMatches, letIn } from "./let-in";
import type { TestState } from "./split-test";
import { byChance, findStep, firstOf, stepAfter, waitMinutes, type About, type Rules, type Step, type Trigger } from "./types";
import { bare, cartEmptied, productOf } from "@/lib/shop/personal";
import type { Filter } from "@/lib/contacts/filter-types";
import { m } from "@/lib/i18n/translate";

type Due = { id: string; flow_id: string; contact_id: string; step: number; step_id: string | null; entry_key: string; entered_at: string; waiting_at: string | null; waiting_for: string | null };
type FlowNow = { steps: Step[]; trigger: Trigger; rules: Rules; tests: Record<string, TestState>; holdoutPercent: number; holdoutSince: Date | null; transactional: boolean };
export const HELD_BACK = m("Held back, to measure what this flow adds.");
const HOLD_MINUTES = 10;
/**
 * How long a run rests after each time it went wrong. After one more time the person leaves the flow. More than a day in all, so a
 * trouble that hits everybody, such as an update that breaks something overnight, throws nobody out.
 */
const REST_MINUTES = [10, 60, 6 * 60, 24 * 60];
const WENT_WRONG = m("Something went wrong five times in a row.");
const REMOVED = m("The step they were waiting at was removed.");

/**
 * From when an order counts against a reminder: the moment of the cart, or of the last look at a product, as when people come in. They come in hours later,
 * so an order placed right after that and paid by bank transfer later is older than "came in less the hours". That is only for a visit that was cleaned up since.
 */
function visitSince(run: Due, trigger: Extract<Trigger, { type: "cart_abandoned" | "browse_abandoned" }>): SQL {
  const latest = sql`(select entered_at from flow_runs where id = ${run.id}) - make_interval(hours => ${trigger.hours})`;
  const visit =
    trigger.type === "cart_abandoned"
      ? sql`select e.created_at from site_events e where e.contact_id = ${run.contact_id} and e.id::text = ${run.entry_key.split(":")[1] ?? ""}`
      : sql`select max(e.created_at) from site_events e where e.contact_id = ${run.contact_id} and e.kind = 'product_view' and e.created_at <= ${latest}`;
  return sql`coalesce((${visit}), ${latest})`;
}

/**
 * Why a run has nothing left to say, or null: the person ordered what the flow reminds them of, or the product is gone again.
 * Looked at before every message, because days can pass between two of them.
 */
async function overtaken(run: Due, trigger: Trigger): Promise<string | null> {
  const ordered = (since: SQL, about = sql`true`) => sql`select 1 from orders o where o.contact_id = ${run.contact_id} and o.status in (${counted}) and o.placed_at >= ${since} and ${about} limit 1`;
  const entered = sql`(select entered_at from flow_runs where id = ${run.id})`;
  // The owner may have changed what starts the flow since this person came in: a key of another kind names nothing to look up here.
  const [kind, id] = run.entry_key.split(":");
  if (trigger.type === "cart_abandoned" || trigger.type === "browse_abandoned") {
    if ((await db.execute(ordered(visitSince(run, trigger)))).rows.length) return m("Ordered.");
    if (trigger.type === "browse_abandoned") return null;
    const since = sql`(${entered} - make_interval(days => ${LOOK_BACK_DAYS}))`;
    return (await db.execute<{ gone: boolean }>(sql`select ${cartEmptied(sql`${run.contact_id}::uuid`, since)} as gone`)).rows[0]?.gone ? m("Took everything out of the cart.") : null;
  }
  // "How do you like it?" about something that never came, or went back.
  if (["order_placed", "order_shipped", "order_delivered"].includes(trigger.type) && kind === "order" && id)
    return (await db.execute(sql`select 1 from orders o where o.id = ${id}::uuid and o.status in (${counted})`)).rows.length ? null : m("The order was cancelled.");
  if ((trigger.type === "price_drop" || trigger.type === "replenish") && (kind === "price" || kind === "refill") && id)
    return (await db.execute(ordered(entered, sql`exists (select 1 from jsonb_array_elements(o.items) i join products p on p.external_id = i ->> 'productId' where p.id = ${id})`))).rows.length ? m("Ordered.") : null;
  if ((trigger.type === "wishlist" || trigger.type === "wishlist_low") && (kind === "wish" || kind === "wishlow") && id) {
    const [w] = (await db.execute<{ bought: boolean; gone: boolean }>(sql`
      select ${boughtSince(sql`w.contact_id`, sql`p.external_id`, sql`w.created_at`)} as bought, (p.in_stock is false or p.status <> 'publish') as gone
      from wishlist_items w join products p on p.id = w.product_id where w.id = ${id} and w.contact_id = ${run.contact_id}`)).rows;
    return !w ? m("Took it off the wish list.") : w.bought ? m("Ordered.") : w.gone ? m("The product can no longer be bought.") : null;
  }
  if (trigger.type === "back_in_stock" && kind === "stock" && id)
    return (await db.execute(sql`select 1 from stock_alerts a join products p on p.id = a.product_id where a.id = ${id} and p.in_stock is distinct from false and p.status = 'publish'`)).rows.length ? null : m("The product sold out again.");
  return null;
}

/** They ordered after coming in (for a cart or a look: after that visit), and it was not the order that brought them. */
async function orderedSince(run: Due, trigger: Trigger): Promise<boolean> {
  const since = trigger.type === "cart_abandoned" || trigger.type === "browse_abandoned" ? visitSince(run, trigger) : sql`(select entered_at from flow_runs where id = ${run.id})`;
  const own = run.entry_key.startsWith("order:") ? sql`and o.id <> ${run.entry_key.split(":")[1]}::uuid` : sql``;
  return (await db.execute(sql`select 1 from orders o where o.contact_id = ${run.contact_id} and o.status in (${counted}) and o.placed_at >= ${since} ${own} limit 1`)).rows.length > 0;
}

/** The flow as it is now, or null when it is not live: paused, or gone. */
async function liveFlow(id: string): Promise<FlowNow | null> {
  const [f] = await db.select().from(flows).where(and(eq(flows.id, id), eq(flows.status, "live")));
  return f ? { steps: (f.steps ?? []) as Step[], trigger: f.trigger as Trigger, rules: (f.rules ?? {}) as Rules, tests: f.tests ?? {}, holdoutPercent: f.holdoutPercent, holdoutSince: f.holdoutSince, transactional: f.transactional } : null;
}

/** Moves one person as far as they can go right now: up to the next wait, or to the end. */
async function advanceRun(run: Due, now: Date): Promise<void> {
  let flow = await liveFlow(run.flow_id);
  // Paused since this round began: the person stays exactly where they are, for when it is turned on again.
  const giveBack = () => db.update(flowRuns).set({ heldUntil: null }).where(and(eq(flowRuns.id, run.id), eq(flowRuns.status, "waiting")));
  if (!flow) return void (await giveBack());
  let passed = run.step;
  // A run from before branches knows its place only as a number: the step at that place in the top list.
  let id: string = run.step_id ?? flow.steps[run.step]?.id ?? "";
  /** Where they stood waiting until now, and whether what they waited for came. */
  let back = run.waiting_at ? { at: run.waiting_at, came: run.waiting_for === HAPPENED } : null;
  // Nothing is written over someone who left meanwhile, because they ordered or the owner took them out.
  const save = async (set: Partial<typeof flowRuns.$inferInsert>) =>
    (await db.update(flowRuns).set({ heldUntil: null, waitingAt: null, waitingFor: null, waitingSince: null, tries: 0, ...set }).where(and(eq(flowRuns.id, run.id), eq(flowRuns.status, "waiting"))).returning({ id: flowRuns.id })).length > 0;
  const pass = (stepId: string, outcome: string | null = null) => db.insert(flowPasses).values({ runId: run.id, stepId, outcome, at: now }).onConflictDoNothing();
  const matches = (filter: Filter) => contactMatches(run.contact_id, filter);
  let start: Start | null = null;
  const about = async (a: About) => aboutMatches(a, (start ??= await startedBy({ contactId: run.contact_id, entryKey: run.entry_key }, now)));
  if (run.step === 0 && run.step_id === null) {
    if (!(await letIn({ id: run.id, contactId: run.contact_id, entryKey: run.entry_key }, flow.rules, now))) return;
    // Someone who just came in may belong to the share that gets nothing. It is the same people each time, or a second cart would mix the groups.
    if (flow.holdoutPercent && flow.holdoutSince && new Date(run.entered_at) >= flow.holdoutSince && byChance(run.contact_id, `holdout:${run.flow_id}`, flow.holdoutPercent))
      return void (await save({ status: "left", reason: HELD_BACK, heldOut: true }));
  }
  const doing = { runId: run.id, flowId: run.flow_id, contactId: run.contact_id, entryKey: run.entry_key, now };
  // Read again before every step: pausing also stops who is under way, and a step changed meanwhile is not done the old way.
  for (; ; flow = await liveFlow(run.flow_id)) {
    if (!flow) return void (await giveBack());
    const { steps, trigger, rules } = flow;
    if (id === "") return void (await save({ step: passed, stepId: "", status: "done" }));
    const step = findStep(steps, id);
    if (!step) return void (await save({ status: "left", reason: REMOVED }));
    if (rules.exit?.ordered && (await orderedSince(run, trigger))) return void (await save({ step: passed, stepId: id, status: "left", reason: ORDERED }));
    if (rules.exit?.filter && (await matches(rules.exit.filter))) return void (await save({ step: passed, stepId: id, status: "left", reason: m("Matched the condition for leaving.") }));
    let next = stepAfter(steps, id) ?? "";
    let outcome: string | null = null;
    // Whoever comes into a date flow later in the day, because it was just turned on or they were just added, still hears on the day.
    const late = step.type === "clock" && trigger.type === "date" && id === steps[0].id && clockPassed(now, await quietZone(), step.at, step.days);
    if (step.type === "wait" || (step.type === "clock" && !late)) {
      const until = step.type === "wait" ? new Date(now.getTime() + waitMinutes(step) * 60_000) : nextClock(now, await quietZone(), step.at, step.days);
      await pass(id);
      return void (await save({ step: passed + 1, stepId: next, nextAt: until, waitingAt: id }));
    }
    if (step.type === "until") {
      if (back?.at !== id) return void (await save({ step: passed, stepId: id, waitingAt: id, waitingFor: step.event === "event" ? eventKey(step.name ?? "") : step.event, waitingSince: now, nextAt: new Date(now.getTime() + waitMinutes(step) * 60_000) }));
      outcome = back.came ? "yes" : "no";
    }
    back = null;
    if (step.type === "email" || step.type === "sms" || step.type === "whatsapp" || step.type === "push") {
      const reason = await overtaken(run, trigger);
      if (reason) return void (await save({ step: passed, stepId: id, status: "left", reason }));
    }
    if (step.type === "check") {
      if (!(await matches(step.filter))) return void (await save({ step: passed, stepId: id, status: "left", reason: m("Did not match the condition.") }));
    } else if (step.type === "split") {
      const won = step.test && flow.tests[step.id]?.winner;
      const yes = won ? won === "yes" : step.percent ? byChance(run.contact_id, step.id, step.percent) : step.about ? await about(step.about) : await matches(step.filter);
      outcome = yes ? "yes" : "no";
      next = firstOf(steps, yes ? step.yes : step.no, step.id);
    } else if (step.type === "email") {
      // Consent is looked at now, not when the person entered: they may have unsubscribed while waiting.
      const [c] = await db.select({ id: contacts.id, email: contacts.email, status: contacts.status }).from(contacts).where(eq(contacts.id, run.contact_id));
      const [blocked] = c ? await db.select({ reason: suppressions.reason }).from(suppressions).where(eq(suppressions.email, c.email)) : [];
      if (c && (flow.transactional ? mayGetOrderEmail(c.status, blocked?.reason) : c.status === "subscribed" && !blocked)) await queueFlowEmail(step.campaignId, c, run.entry_key);
    } else if (step.type === "webhook") await tellWebhook(doing, step);
    else if (step.type === "notify") await notifyTeam(doing, step);
    else if (step.type === "change") await changeContact(doing, step);
    else if (step.type !== "until" && step.type !== "clock") {
      const r = await deliverStep({ runId: run.id, contactId: run.contact_id, step, now, entryKey: run.entry_key, transactional: flow.transactional });
      if (typeof r === "object") return void (await save({ step: passed, stepId: id, nextAt: r.waitUntil, waitingAt: id, tries: undefined })); // quiet hours: the same step again later, so it has not worked yet
    }
    await pass(id, outcome);
    passed++;
    id = next;
    // Saved after every step, so a crash repeats at most the step it was in, and every step is safe to repeat.
    const still = await db.update(flowRuns).set({ step: passed, stepId: id, waitingAt: null, waitingFor: null, waitingSince: null, tries: 0 }).where(and(eq(flowRuns.id, run.id), eq(flowRuns.status, "waiting"))).returning({ id: flowRuns.id });
    if (!still.length) return;
  }
}

/** Moving this run went wrong: it rests for a while, longer each time, and in the end the person leaves the flow. */
async function wentWrong(run: Due, now: Date): Promise<void> {
  const mine = and(eq(flowRuns.id, run.id), eq(flowRuns.status, "waiting"));
  const [r] = await db.update(flowRuns).set({ tries: sql`${flowRuns.tries} + 1` }).where(mine).returning({ tries: flowRuns.tries });
  if (!r) return;
  const rest = REST_MINUTES[r.tries - 1];
  await db.update(flowRuns).set(rest ? { heldUntil: new Date(now.getTime() + rest * 60_000) } : { status: "left", reason: WENT_WRONG, heldUntil: null, waitingAt: null, waitingFor: null, waitingSince: null }).where(mine);
}

/**
 * The worker's round: moves everyone in a live flow whose time has come. Safe to run several at once. Returns how many people moved.
 * The database keeps time finer than a Date does, so "now" is the next whole millisecond: someone who just came in is not left for the next round.
 */
export async function advanceFlows(now: Date = new Date(Date.now() + 1), limit = 200): Promise<number> {
  const due = await db.execute<Due>(sql`
    update flow_runs set held_until = ${now.toISOString()}::timestamptz + make_interval(mins => ${HOLD_MINUTES})
    where id in (
      select r.id from flow_runs r join flows f on f.id = r.flow_id
      where f.status = 'live' and r.status = 'waiting' and r.next_at <= ${now.toISOString()}::timestamptz and (r.held_until is null or r.held_until <= ${now.toISOString()}::timestamptz)
      order by r.next_at for update of r skip locked limit ${limit})
    returning id, flow_id, contact_id, step, step_id, entry_key, entered_at, waiting_at, waiting_for`);
  for (const run of due.rows) {
    try {
      await advanceRun(run, now);
    } catch (e) {
      console.error("[flows] a run failed", run.id, e instanceof Error ? e.message : e);
      // With the database gone this fails too and ends the round: nothing is counted against anyone, and the holds run out by themselves.
      await wentWrong(run, now);
    }
  }
  return due.rows.length;
}

/** Once a day: people whose last paid order is as old as a live win-back flow asks for enter it. Returns how many entered. */
export async function enterWinback(): Promise<number> {
  const r = await db.execute(sql`
    insert into flow_runs (flow_id, contact_id, entry_key)
    select f.id, c.id, ${plainKey} from flows f join contacts c on c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'no_order' and ${mayEnter(sql`c.id`, "once")} and ${notWaiting(sql`f.id`, sql`c.id`)}
      and (select max(o.placed_at) from orders o where o.contact_id = c.id and o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)})) <= now() - make_interval(days => (f.trigger ->> 'days')::int)
    on conflict do nothing`);
  return r.rowCount ?? 0;
}

const counted = sql.join(COUNTED.map((s) => sql`${s}`), sql`, `);
/** They bought this product since then. */
const boughtSince = (contact: SQL, product: SQL, t: SQL) => sql`exists (select 1 from orders o, jsonb_array_elements(o.items) i where o.contact_id = ${contact} and o.status in (${counted}) and i ->> 'productId' = ${product} and o.placed_at >= ${t})`;
/** Nobody is in the same flow twice at the same time. `contact` names a table of the query around it: no short name in here, or it would mean this one. */
const notWaiting = (flow: SQL, contact: SQL) => sql`not exists (select 1 from flow_runs waiting where waiting.flow_id = ${flow} and waiting.contact_id = ${contact} and waiting.status = 'waiting')`;
const LOOK_BACK_DAYS = 7;
/** A price drop is news for this long, and a person hears about one at most this often. */
const PRICE_NEWS_DAYS = 2;
const PRICE_REST_DAYS = 3;
const restedSince = (contact: SQL, at: SQL) => sql`not exists (select 1 from flow_runs rested where rested.flow_id = f.id and rested.contact_id = ${contact} and rested.entered_at > ${at} - make_interval(days => ${PRICE_REST_DAYS}))`;

/**
 * Every 15 minutes: abandoned carts, abandoned browsing, dates, products back in stock and price drops. Each occasion has its own entry key, so a person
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
    where f.status = 'live' and f.trigger ->> 'type' = 'cart_abandoned' and ${mayEnter(sql`e.contact_id`, "always")}
      and ${noOrderSince(sql`e.contact_id`, sql`e.created_at`)} and ${notWaiting(sql`f.id`, sql`e.contact_id`)}
      and not ${cartEmptied(sql`e.contact_id`, since)}
    on conflict do nothing`);
  entered += carts.rowCount ?? 0;
  const browsing = await db.execute(sql`
    insert into flow_runs (flow_id, contact_id, entry_key)
    select f.id, e.contact_id, 'browse:' || to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD') from flows f
    join ${latest("product_view")} e on e.created_at <= ${at} - ${hours}
    join contacts c on c.id = e.contact_id and c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'browse_abandoned' and ${mayEnter(sql`e.contact_id`, "always")}
      and not exists (select 1 from site_events a where a.contact_id = e.contact_id and a.kind = 'add_to_cart' and a.created_at >= e.created_at)
      and ${noOrderSince(sql`e.contact_id`, sql`e.created_at`)} and ${notWaiting(sql`f.id`, sql`e.contact_id`)}
    on conflict do nothing`);
  entered += browsing.rowCount ?? 0;
  entered += await enterDates(at);
  // One request at a time for each person: the next one follows in a later round.
  // Entering the flow and marking the request go together: a request left unmarked would be picked again and again, and hold up the next ones.
  const stock = await db.transaction(async (tx) => {
    const r = await tx.execute(sql`
    insert into flow_runs (flow_id, contact_id, entry_key)
    select distinct on (f.id, a.contact_id) f.id, a.contact_id, 'stock:' || a.id from flows f
    join stock_alerts a on a.notified_at is null
    join products p on p.id = a.product_id and p.in_stock and p.status = 'publish' and p.restocked_at >= a.created_at and p.restocked_at > ${since}
    join contacts c on c.id = a.contact_id and c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'back_in_stock' and ${mayEnter(sql`a.contact_id`, "always")} and ${notWaiting(sql`f.id`, sql`a.contact_id`)}
    order by f.id, a.contact_id, a.created_at
    on conflict do nothing`);
    if (r.rowCount) await tx.execute(sql`update stock_alerts a set notified_at = now() where a.notified_at is null and exists (select 1 from flow_runs r where r.contact_id = a.contact_id and r.entry_key = 'stock:' || a.id)`);
    return r;
  });
  entered += stock.rowCount ?? 0;
  entered += await enterPriceDrops(at);
  entered += await enterWishes(at);
  return entered;
}

/**
 * A date that comes round each year. The day is today where the owner is, or some days ahead. A field holds YYYY-MM-DD or MM-DD; the year in it does not matter.
 * After a change of time zone the same day can come again, for a sign-up near New Year even under another year: so not within two days.
 */
async function enterDates(at: SQL): Promise<number> {
  const live = await db.execute(sql`select 1 from flows where status = 'live' and trigger ->> 'type' = 'date' limit 1`);
  if (!live.rows.length) return 0;
  const zone = sql`${await ownerZone()}::text`;
  const day = sql`((${at} at time zone ${zone})::date + (f.trigger ->> 'daysBefore')::int)`;
  const joined = sql`(c.created_at at time zone ${zone})`;
  // The day before 1 March is also for 29 February, which most years do not have.
  const isDay = (monthDay: SQL) => sql`${monthDay} in (to_char(${day}, 'MM-DD'), case when to_char(${day} + 1, 'MM-DD') = '03-01' then '02-29' end)`;
  const dates = await db.execute(sql`
    insert into flow_runs (flow_id, contact_id, entry_key)
    select f.id, c.id, 'date:' || to_char(${day}, 'YYYY') from flows f
    join contacts c on c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'date' and ${mayEnter(sql`c.id`, "always")}
      and case when f.trigger ->> 'field' = 'created_at'
        then ${isDay(sql`to_char(${joined}, 'MM-DD')`)} and extract(year from ${joined}) < extract(year from ${day})
        else coalesce(c.fields ->> (f.trigger ->> 'field'), '') ~ '^([0-9]{4}-)?[0-9]{2}-[0-9]{2}$' and ${isDay(sql`right(c.fields ->> (f.trigger ->> 'field'), 5)`)}
      end
      and ${notWaiting(sql`f.id`, sql`c.id`)}
      and not exists (select 1 from flow_runs lately where lately.flow_id = f.id and lately.contact_id = c.id and lately.entry_key like 'date:%' and lately.entered_at > ${at} - interval '2 days')
    on conflict do nothing`);
  return dates.rowCount ?? 0;
}

/**
 * Wish lists: what has waited there for some days, and what is almost sold out. One entry for each thing on the list. A person who
 * wished for ten things in one evening gets one email about the newest, not ten: what was on the list when they last came in is not new.
 */
async function enterWishes(at: SQL): Promise<number> {
  const live = new Set((await db.execute<{ type: string }>(sql`select distinct trigger ->> 'type' as type from flows where status = 'live' and trigger ->> 'type' in ('wishlist', 'wishlist_low')`)).rows.map((r) => r.type));
  const buyable = sql`p.status = 'publish' and p.url is not null and p.in_stock is distinct from false`;
  const rules = sql`${mayEnter(sql`w.contact_id`, "always")} and ${notWaiting(sql`f.id`, sql`w.contact_id`)} and not ${boughtSince(sql`w.contact_id`, sql`p.external_id`, sql`w.created_at`)}`;
  let entered = 0;
  if (live.has("wishlist")) {
    const age = sql`make_interval(days => (f.trigger ->> 'days')::int)`;
    const r = await db.execute(sql`
      insert into flow_runs (flow_id, contact_id, entry_key)
      select distinct on (f.id, w.contact_id) f.id, w.contact_id, 'wish:' || w.id from flows f
      join wishlist_items w on w.created_at <= ${at} - ${age} and w.created_at > ${at} - ${age} - make_interval(days => ${LOOK_BACK_DAYS})
      join products p on p.id = w.product_id and ${buyable}
      join contacts c on c.id = w.contact_id and c.status = 'subscribed'
      where f.status = 'live' and f.trigger ->> 'type' = 'wishlist' and ${rules}
        and not exists (select 1 from flow_runs r where r.flow_id = f.id and r.contact_id = w.contact_id and r.entered_at >= w.created_at)
      order by f.id, w.contact_id, w.created_at desc
      on conflict do nothing`);
    entered += r.rowCount ?? 0;
  }
  if (live.has("wishlist_low")) {
    const r = await db.execute(sql`
      insert into flow_runs (flow_id, contact_id, entry_key)
      select distinct on (f.id, w.contact_id) f.id, w.contact_id, 'wishlow:' || w.id from flows f
      join products p on p.stock between 1 and (f.trigger ->> 'left')::int and p.stock_at > ${at} - make_interval(days => ${PRICE_NEWS_DAYS}) and ${buyable}
      join wishlist_items w on w.product_id = p.id
      join contacts c on c.id = w.contact_id and c.status = 'subscribed'
      where f.status = 'live' and f.trigger ->> 'type' = 'wishlist_low' and ${rules} and ${restedSince(sql`w.contact_id`, at)}
        and not exists (select 1 from flow_runs r where r.flow_id = f.id and r.contact_id = w.contact_id and r.entry_key = 'wishlow:' || w.id)
      order by f.id, w.contact_id, p.stock, w.created_at desc
      on conflict do nothing`);
    entered += r.rowCount ?? 0;
  }
  return entered;
}

/**
 * People who looked at what is now cheaper, or have it on their wish list. A sale can cut hundreds of prices at once, against a month of visits, so each thing the
 * site reported is matched to its product once, by three plain lookups, and only then joined to the people who saw it.
 */
async function enterPriceDrops(at: SQL): Promise<number> {
  const live = await db.execute(sql`select 1 from flows where status = 'live' and trigger ->> 'type' = 'price_drop' limit 1`);
  if (!live.rows.length) return 0;
  const drops = await db.execute(sql`
    with cheaper as materialized (
      select * from products p where p.price_dropped_at > ${at} - make_interval(days => ${PRICE_NEWS_DAYS}) and p.status = 'publish' and p.in_stock is distinct from false),
    seen as materialized (
      select e.contact_id, e.product, e.created_at from site_events e
      where exists (select 1 from cheaper) and e.contact_id is not null and e.product is not null and e.kind in ('product_view', 'add_to_cart')
        and e.created_at > ${at} - make_interval(days => ${30 + PRICE_NEWS_DAYS}) and e.created_at <= ${at}),
    pages as materialized (select distinct product from seen),
    near as (
      select g.product, p.id from pages g join cheaper p on p.external_id = g.product ->> 'id'
      union select g.product, p.id from pages g join cheaper p on p.sku = g.product ->> 'id'
      union select g.product, p.id from pages g join cheaper p on ${bare(sql`p.url`)} = ${bare(sql`g.product ->> 'url'`)}),
    matched as materialized (select n.product, n.id from near n where n.id = (select m.id from ${productOf(sql`n.product`)} m)),
    -- A visit is forgotten after a month; a wish stands until they take it back.
    wanted as (
      select e.contact_id, p.id, e.created_at from cheaper p join matched m on m.id = p.id
        join seen e on e.product = m.product and e.created_at <= p.price_dropped_at and e.created_at > p.price_dropped_at - interval '30 days'
      union all
      select w.contact_id, p.id, w.created_at from cheaper p join wishlist_items w on w.product_id = p.id and w.contact_id is not null and w.created_at <= p.price_dropped_at)
    insert into flow_runs (flow_id, contact_id, entry_key)
    select distinct on (f.id, e.contact_id) f.id, e.contact_id, 'price:' || p.id || ':' || extract(epoch from p.price_dropped_at)::bigint from flows f
    join cheaper p on (p.price_before_cents - p.price_cents) * 100 >= (f.trigger ->> 'percent')::int * p.price_before_cents
    join wanted e on e.id = p.id
    join contacts c on c.id = e.contact_id and c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'price_drop' and ${mayEnter(sql`e.contact_id`, "always")} and ${notWaiting(sql`f.id`, sql`e.contact_id`)}
      and ${restedSince(sql`e.contact_id`, at)}
      and not ${boughtSince(sql`e.contact_id`, sql`p.external_id`, sql`e.created_at`)}
    order by f.id, e.contact_id, e.created_at desc
    on conflict do nothing`);
  return drops.rowCount ?? 0;
}
