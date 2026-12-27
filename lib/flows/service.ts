import { asksForReview } from "@/lib/email/order";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { campaigns, flowRuns, flows, sends } from "@/db/schema";
import { parseFilter } from "@/lib/contacts/filter";
import { closeFlowEmails, openFlowEmail } from "@/lib/campaigns/send";
import { hasAddress, NO_ADDRESS } from "@/lib/campaigns/preflight";
import { NO_PROVIDER } from "@/lib/campaigns/service";
import { getActiveProvider } from "@/lib/providers";
import { aboutOf, allSteps, canBeTransactional, isPlaceholder, MAX_DEPTH, nobodyHeldBack, type About, type ChangeKind, type FlowStatus, type Rules, type SplitTest, type Step, type Trigger, type WaitFor } from "./types";
import { branchEmails, splitTests, testCounts, type Side, type TestState } from "./split-test";
import { listEndpoints } from "@/lib/events/endpoints";
import { listMembers } from "@/lib/team";
import { listTopics } from "@/lib/contacts/topics";
import { campaignRevenue } from "@/lib/shop/stats";
import type { Block } from "@/lib/email/blocks";
import { ensureCoupon } from "@/lib/campaigns/coupons";
import { HOLDOUT_INVALID, isHoldout } from "@/lib/campaigns/holdout";
import { formatFor } from "@/lib/format";
import { getT } from "@/lib/i18n/server";
import { quietZone } from "@/lib/channels/settings";
import { clockPassed, dayStart, nextClock } from "./clock";
import { m } from "@/lib/i18n/translate";

export type { FlowStatus, Step, Trigger } from "./types";
export type Flow = { id: string; name: string; status: FlowStatus; trigger: Trigger; steps: Step[]; createdAt: Date; agentNote: string | null; holdoutPercent: number; /** About an order, not advertising: also goes to people who are not subscribed. */ transactional: boolean; rules: Rules; tests: Record<string, TestState> };
/** A step as the editor sends it: new steps have no id yet, a new email step has no campaign yet. */
export type StepInput =
  | { id?: string; type: "wait"; amount: number; unit: "minutes" | "hours" | "days" }
  | { id?: string; type: "email"; campaignId?: string }
  | { id?: string; type: "sms" | "whatsapp"; text: string }
  | { id?: string; type: "push"; title: string; text: string; url: string }
  | { id?: string; type: "check"; filter: unknown }
  | { id?: string; type: "webhook"; endpointId: string }
  | { id?: string; type: "change"; what: ChangeKind; name: string; value?: string }
  | { id?: string; type: "notify"; memberId: string; text: string }
  | { id?: string; type: "until"; event: WaitFor; name?: string; amount: number; unit: "minutes" | "hours" | "days" }
  | { id?: string; type: "clock"; at: string; days: number[] }
  | { id?: string; type: "split"; filter: unknown; percent?: number; about?: About; test?: SplitTest; yes: StepInput[]; no: StepInput[] };
/** Rules as the editor or an agent sends them: the filters are checked here. */
export type RulesInput = Omit<Rules, "only" | "exit"> & { only?: unknown; exit?: { ordered?: boolean; filter?: unknown } };

export const LIVE_LOCKED = m("Pause the flow to change it.");
const GONE = m("This flow no longer exists.");
/** English, as agents read it; the app shows it in the reader's language. */
export const TOO_DEEP = `Branches can go at most ${MAX_DEPTH} deep.`;

const triggerSchema = z.union([
  z.object({ type: z.literal("subscribed") }).strict(),
  z.object({ type: z.literal("tag_added"), tag: z.string().trim().toLowerCase().min(1).max(100) }).strict(),
  z.object({ type: z.literal("order_placed"), every: z.boolean().optional() }).strict(),
  z.object({ type: z.enum(["order_shipped", "order_delivered", "order_refunded", "order_cancelled"]) }).strict(),
  z.object({ type: z.literal("replenish"), daysBefore: z.number().int().min(0).max(60) }).strict(),
  z.object({ type: z.literal("no_order"), days: z.number().int().min(1).max(3650) }).strict(),
  z.object({ type: z.literal("cart_abandoned"), hours: z.number().int().min(1).max(72) }).strict(),
  z.object({ type: z.literal("browse_abandoned"), hours: z.number().int().min(1).max(72) }).strict(),
  z.object({ type: z.literal("date"), field: z.string().trim().min(1).max(100), daysBefore: z.number().int().min(0).max(30) }).strict(),
  z.object({ type: z.literal("event"), name: z.string().trim().min(1).max(100) }).strict(),
  z.object({ type: z.literal("back_in_stock") }).strict(),
  z.object({ type: z.literal("price_drop"), percent: z.number().int().min(1).max(90) }).strict(),
  z.object({ type: z.literal("wishlist"), days: z.number().int().min(1).max(90) }).strict(),
  z.object({ type: z.literal("wishlist_low"), left: z.number().int().min(1).max(1000) }).strict(),
]);
const aboutSchema = z.union([
  z.object({ what: z.literal("value"), min: z.number().min(0).max(1_000_000_000) }).strict(),
  z.object({ what: z.literal("product"), text: z.string().trim().min(1).max(200) }).strict(),
  z.object({ what: z.literal("property"), name: z.string().trim().min(1).max(100), op: z.enum(["is", "contains", "at_least"]), value: z.string().trim().min(1).max(200) }).strict()
    .refine((a) => a.op !== "at_least" || Number.isFinite(Number(a.value))),
]);
const rulesSchema = z
  .object({
    only: z.unknown(),
    about: aboutSchema.optional(),
    exit: z.object({ ordered: z.boolean().optional(), filter: z.unknown() }).partial().strict().optional(),
    again: z.union([z.object({ mode: z.enum(["once", "always"]) }).strict(), z.object({ mode: z.literal("days"), days: z.number().int().min(1).max(3650) }).strict()]).optional(),
  })
  .partial()
  .strict();
/** Keeps only what limits something: a filter without conditions is no rule. */
function cleanRules(raw: unknown): Rules {
  const r = rulesSchema.parse(raw);
  const real = (f: unknown) => {
    const parsed = f ? parseFilter(f) : null;
    return parsed?.conditions.length ? parsed : undefined;
  };
  const only = real(r.only);
  const filter = real(r.exit?.filter);
  return {
    ...(only ? { only } : {}),
    ...(r.about ? { about: r.about } : {}),
    ...(filter || r.exit?.ordered ? { exit: { ...(r.exit?.ordered ? { ordered: true } : {}), ...(filter ? { filter } : {}) } } : {}),
    ...(r.again ? { again: r.again } : {}),
  };
}
const stepId = z.string().max(60).optional();
const stepSchema: z.ZodType<StepInput> = z.lazy(() => z.union([
  z.object({ id: stepId, type: z.literal("wait"), amount: z.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }).strict(),
  z.object({ id: stepId, type: z.literal("email"), campaignId: z.uuid().optional() }).strict(),
  z.object({ id: stepId, type: z.enum(["sms", "whatsapp"]), text: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ id: stepId, type: z.literal("push"), title: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(200), url: z.url().max(1000).refine((u) => /^https?:\/\//i.test(u)) }).strict(),
  z.object({ id: stepId, type: z.literal("check"), filter: z.unknown() }).strict(),
  z.object({ id: stepId, type: z.literal("webhook"), endpointId: z.uuid() }).strict(),
  z.object({ id: stepId, type: z.literal("change"), what: z.enum(["field", "tag_add", "tag_remove", "topic_stop"]), name: z.string().trim().min(1).max(100), value: z.string().trim().max(1000).optional() }).strict()
    .refine((s) => s.what !== "topic_stop" || isId(s.name)),
  z.object({ id: stepId, type: z.literal("notify"), memberId: z.string().min(1).max(100), text: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ id: stepId, type: z.literal("until"), event: z.enum(["order", "click", "event"]), name: z.string().trim().min(1).max(100).optional(), amount: z.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }).strict()
    .refine((s) => s.event !== "event" || !!s.name),
  z.object({ id: stepId, type: z.literal("clock"), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), days: z.array(z.number().int().min(1).max(7)).min(1).max(7) }).strict(),
  z.object({ id: stepId, type: z.literal("split"), filter: z.unknown(), percent: z.number().int().min(1).max(99).optional(), about: aboutSchema.optional(),
    test: z.object({ metric: z.enum(["opens", "clicks", "orders"]), people: z.number().int().min(20).max(100_000) }).strict().optional(), yes: z.array(stepSchema).max(30), no: z.array(stepSchema).max(30) }).strict(),
]));

const toFlow = (r: typeof flows.$inferSelect): Flow => ({ id: r.id, name: r.name, status: r.status as FlowStatus, trigger: r.trigger as Trigger, steps: (r.steps ?? []) as Step[], createdAt: r.createdAt, agentNote: r.agentNote ?? null, holdoutPercent: r.holdoutPercent, transactional: r.transactional, rules: (r.rules ?? {}) as Rules, tests: r.tests ?? {} });
const isId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

export async function getFlow(id: string): Promise<Flow | null> {
  if (!isId(id)) return null;
  const [r] = await db.select().from(flows).where(eq(flows.id, id));
  return r ? toFlow(r) : null;
}

export async function createFlow(input: { name: string; trigger: Trigger }): Promise<Flow> {
  const [r] = await db.insert(flows).values({ name: String(input.name ?? "").trim().slice(0, 200) || "Untitled flow", trigger: triggerSchema.parse(input.trigger) }).returning();
  return toFlow(r);
}

/** Changes a flow that is not live. New email steps get their own email (a campaign that belongs to the flow). */
export async function updateFlow(id: string, patch: { name?: string; trigger?: Trigger; steps?: StepInput[]; holdoutPercent?: number; transactional?: boolean; rules?: RulesInput }): Promise<Flow> {
  const f = await getFlow(id);
  if (!f) throw new Error(GONE);
  if (f.status === "live") throw new Error(LIVE_LOCKED);
  const set: Partial<typeof flows.$inferInsert> = {};
  if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 200) || "Untitled flow";
  if (patch.trigger !== undefined) set.trigger = triggerSchema.parse(patch.trigger);
  const trigger = patch.trigger ?? f.trigger;
  const fits = canBeTransactional(trigger.type);
  if (patch.transactional && !fits) throw new Error(m("Only a flow that starts with an order or a custom event can go to people who are not subscribed."));
  const transactional = fits && (patch.transactional ?? f.transactional);
  if (transactional !== f.transactional) set.transactional = transactional;
  // Who asks to hear about a product, or waits for news of their order, gets that message, always.
  const waited = nobodyHeldBack({ trigger, transactional });
  if (waited && patch.holdoutPercent) throw new Error(transactional ? m("People wait for news of their order, so nobody is held back from it.") : m("People asked for this message, so nobody is held back from it."));
  if (waited && f.holdoutPercent) Object.assign(set, { holdoutPercent: 0, holdoutSince: null });
  if (patch.holdoutPercent !== undefined && patch.holdoutPercent !== f.holdoutPercent) {
    if (!isHoldout(patch.holdoutPercent)) throw new Error(HOLDOUT_INVALID);
    set.holdoutPercent = patch.holdoutPercent;
    // Another share is another pair of groups: the comparison starts over.
    set.holdoutSince = patch.holdoutPercent ? new Date() : null;
  }
  if (patch.rules !== undefined) set.rules = cleanRules(patch.rules);
  if (patch.steps !== undefined) {
    const parsed = z.array(stepSchema).max(30).parse(patch.steps);
    const depth = (l: StepInput[]): number => Math.max(0, ...l.map((x) => (x.type === "split" ? 1 + Math.max(depth(x.yes), depth(x.no)) : 0)));
    if (depth(parsed) > MAX_DEPTH) throw new Error(TOO_DEEP);
    const mine = new Set((await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.flowId, id))).map((c) => c.id));
    const used = new Set<string>();
    const seen = new Set<string>();
    let emails = 0;
    let count = 0;
    const build = async (list: StepInput[]): Promise<Step[]> => {
      const out: Step[] = [];
      for (const s of list) {
        if (++count > 60) throw new Error(m("A flow can have at most 60 steps."));
        // Ids are unique in the whole flow: a person's place is an id.
        let sid = s.id && !seen.has(s.id) ? s.id : randomUUID().slice(0, 8);
        while (seen.has(sid)) sid = randomUUID().slice(0, 8);
        seen.add(sid);
        if (s.type === "check") out.push({ id: sid, type: "check", filter: parseFilter(s.filter) });
        else if (s.type === "split") out.push({ id: sid, type: "split", filter: parseFilter(s.filter), ...(s.percent ? { percent: s.percent, ...(s.test ? { test: s.test } : {}) } : s.about ? { about: s.about } : {}), yes: await build(s.yes), no: await build(s.no) });
        else if (s.type === "email") {
          emails++;
          let campaignId = s.campaignId && mine.has(s.campaignId) && !used.has(s.campaignId) ? s.campaignId : null;
          if (!campaignId) {
            const [c] = await db.insert(campaigns).values({ name: `${set.name ?? f.name}: email ${emails}`.slice(0, 200), flowId: id }).returning({ id: campaigns.id });
            campaignId = c.id;
          }
          used.add(campaignId);
          out.push({ id: sid, type: "email", campaignId });
        } else out.push({ ...s, id: sid } as Step);
      }
      return out;
    };
    const steps = await build(parsed);
    set.steps = steps;
    // A test goes on while its share and its question stay the same; another one starts from nothing.
    const asked = new Map(splitTests(f.steps).map((x) => [x.id, JSON.stringify([x.percent, x.test.metric, x.test.people])]));
    set.tests = Object.fromEntries(splitTests(steps).map((x) => [x.id, asked.get(x.id) === JSON.stringify([x.percent, x.test.metric, x.test.people]) && f.tests[x.id] ? f.tests[x.id] : { since: new Date().toISOString() }]));
    // Emails of removed steps go, unless they were already sent to someone: their report stays.
    const kept = allSteps(steps).flatMap((s) => (s.type === "email" ? [s.campaignId] : []));
    const unused = and(eq(campaigns.flowId, id), kept.length ? notInArray(campaigns.id, kept) : undefined, sql`not exists (select 1 from ${sends} where ${sends.campaignId} = ${campaigns.id})`);
    await db.delete(campaigns).where(unused);
  }
  if (!Object.keys(set).length) return f;
  const [r] = await db.update(flows).set(set).where(and(eq(flows.id, id), inArray(flows.status, ["draft", "paused"]))).returning();
  if (!r) throw new Error(LIVE_LOCKED);
  return toFlow(r);
}

const NO_ASKING = m("asking for a review counts as advertising in many countries. Take it out, or turn off “About an order”.");
/** Products chosen to sell have no place in a message that goes to people who never agreed to advertising. */
const advertises = (blocks: Block[]): boolean => blocks.some((b) => b.type === "products" || b.type === "coupon" || (b.type === "columns" && b.columns.some(advertises)));

/** A button that still leads to the sample address of a ready-made email. */
const unfinished = (blocks: Block[]): boolean => blocks.some((b) => (b.type === "button" && isPlaceholder(b.href)) || (b.type === "columns" && b.columns.some(unfinished)));

/** Going live locks the flow and opens its emails for sending. Pausing holds everyone where they are. */
export async function setFlowStatus(id: string, status: "live" | "paused"): Promise<{ ok: true } | { ok: false; error: string }> {
  const f = await getFlow(id);
  if (!f) return { ok: false, error: GONE };
  if (status === "paused") {
    await db.update(flows).set({ status: "paused" }).where(and(eq(flows.id, id), eq(flows.status, "live")));
    await closeFlowEmails(id);
    return { ok: true };
  }
  const t = await getT();
  if (!f.steps.length) return { ok: false, error: t("Add at least one step.") };
  // Every step, in every branch, named the way the owner sees it: "Step 2, yes branch, step 1".
  const all: { step: Step; where: string }[] = [];
  const walk = (list: Step[], prefix: string) =>
    list.forEach((s, i) => {
      const where = prefix ? t("{where}, step {n}", { where: prefix, n: i + 1 }) : t("Step {n}", { n: i + 1 });
      all.push({ step: s, where });
      if (s.type === "split") {
        walk(s.yes, t("{where}, yes branch", { where }));
        walk(s.no, t("{where}, no branch", { where }));
      }
    });
  walk(f.steps, "");
  const can = aboutOf(f.trigger.type);
  if (f.rules.about && !can.includes(f.rules.about.what)) return { ok: false, error: t("Who gets in: what starts this flow does not say that. Change the rule or the start.") };
  const [members, addresses, topics] = await Promise.all([
    all.some((x) => x.step.type === "notify") ? listMembers() : [],
    all.some((x) => x.step.type === "webhook") ? listEndpoints() : [],
    all.some((x) => x.step.type === "change" && x.step.what === "topic_stop") ? listTopics() : [],
  ]);
  for (const { step: s, where } of all) {
    const wrong =
      s.type === "notify" && !members.some((x) => x.id === s.memberId) ? t("this person is no longer in the team. Choose someone else.")
      : s.type === "webhook" && !addresses.some((x) => x.id === s.endpointId) ? t("the webhook address is gone. Choose another one.")
      : s.type === "change" && s.what === "topic_stop" && !topics.some((x) => x.id === s.name) ? t("the topic is gone. Choose another one.")
      : s.type === "split" && s.about && !can.includes(s.about.what) ? t("what starts this flow does not say that. Change the split or the start.")
      : s.type === "split" && s.test && s.test.metric !== "orders" && (!branchEmails(s.yes).length || !branchEmails(s.no).length) ? t("a test by opens or clicks needs an email in both branches.")
      : f.transactional && (s.type === "sms" || s.type === "whatsapp" || s.type === "push") && asksForReview(s.text) ? t(NO_ASKING)
      : null;
    if (wrong) return { ok: false, error: t("{where}: {error}", { where, error: wrong }) };
  }
  if (all.some((x) => x.step.type === "notify") && !(await getActiveProvider())) return { ok: false, error: t(NO_PROVIDER) };
  const emails = all.flatMap(({ step: s, where }) => (s.type === "email" ? [{ campaignId: s.campaignId, where }] : []));
  const emailIds = emails.map((e) => e.campaignId);
  if (emailIds.length) {
    const rows = await db.select({ id: campaigns.id, subject: campaigns.subject, blocks: campaigns.blocks, mode: campaigns.mode, html: campaigns.html, coupon: campaigns.coupon }).from(campaigns).where(inArray(campaigns.id, emailIds));
    for (const e of emails) {
      const c = rows.find((r) => r.id === e.campaignId);
      if (!c) return { ok: false, error: t("{where}: the email is missing. Remove the step and add it again.", { where: e.where }) };
      if (!c.subject.trim()) return { ok: false, error: t("{where}: the email needs a subject line.", { where: e.where }) };
      if (unfinished(c.blocks as Block[])) return { ok: false, error: t("{where}: a link still leads to example.com. Put your own address there.", { where: e.where }) };
      if (f.transactional && (c.coupon || advertises(c.blocks as Block[]))) return { ok: false, error: t("{where}: product picks and discount codes are advertising. Take them out, or turn off “About an order”.", { where: e.where }) };
      if (f.transactional && asksForReview(c.subject, c.mode === "html" ? c.html : JSON.stringify(c.blocks))) return { ok: false, error: t("{where}: {error}", { where: e.where, error: t(NO_ASKING) }) };
    }
    if (!(await getActiveProvider())) return { ok: false, error: t(NO_PROVIDER) };
    if (!(await hasAddress())) return { ok: false, error: t(NO_ADDRESS) };
    // Discount codes are made in the shop now: turning the flow on is the owner's yes to that.
    for (const e of emails) {
      const made = await ensureCoupon(e.campaignId);
      if (!made.ok) return { ok: false, error: t("{where}: {error}", { where: e.where, error: t(made.error) }) };
    }
  }
  // Before its emails open: those that are queued already go out the moment they do.
  if (f.status === "paused") await waitAgain(f);
  for (const cid of emailIds) await openFlowEmail(cid);
  // Turning it on is the owner saying they have read it, so the "an agent changed this" mark goes.
  await db.update(flows).set({ status: "live", agentNote: null }).where(eq(flows.id, id));
  return { ok: true };
}

const LATE_MINUTES = 15;
/**
 * A step waits for a time of day, and that time passed while the flow was paused: they wait for the next one, or an email for nine in the
 * morning would go out the moment the owner is back, at night too. Done here and not by the worker, which cannot tell a pause from a long
 * queue: with thousands of people at nine it is still busy at half past, and those must not wait another day.
 * The same holds for emails that such a step had just queued when the owner pressed Pause. One that was moved before counts from the time it was
 * moved to, or a second pause would move it once more.
 */
async function waitAgain(f: Flow): Promise<void> {
  const now = new Date();
  const zone = await quietZone();
  const emails = emailsByClock(f.steps);
  for (const s of allSteps(f.steps)) {
    if (s.type !== "clock") continue;
    // A date is about its day: whoever should have heard this morning still hears today, as people do who come in late.
    const onTheDay = f.trigger.type === "date" && s.id === f.steps[0].id && clockPassed(now, zone, s.at, s.days);
    const missed = new Date(Math.min(now.getTime() - LATE_MINUTES * 60_000, onTheDay ? dayStart(now, zone).getTime() : Infinity));
    const next = nextClock(now, zone, s.at, s.days);
    await db.update(flowRuns).set({ nextAt: next }).where(and(eq(flowRuns.flowId, f.id), eq(flowRuns.status, "waiting"), eq(flowRuns.waitingAt, s.id), lt(flowRuns.nextAt, missed)));
    const queued = emails.get(s.id) ?? [];
    if (queued.length) await db.update(sends).set({ nextAttemptAt: next }).where(and(inArray(sends.campaignId, queued), eq(sends.status, "queued"), sql`coalesce(${sends.nextAttemptAt}, ${sends.createdAt}) < ${missed.toISOString()}::timestamptz`));
  }
}

/** The emails that go out at the time of day a step waits for: those after it, up to the next wait. By the id of that step. */
function emailsByClock(steps: Step[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  /** Returns the time of day that still holds after these steps, or null. */
  const walk = (list: Step[], clock: string | null): string | null => {
    for (const s of list) {
      if (s.type === "clock") clock = s.id;
      else if (s.type === "wait" || s.type === "until") clock = null;
      else if (s.type === "email" && clock) out.set(clock, [...(out.get(clock) ?? []), s.campaignId]);
      else if (s.type === "split") {
        const [yes, no] = [walk(s.yes, clock), walk(s.no, clock)];
        // Whoever waited in one of the branches comes out at another time.
        clock = yes === no ? yes : null;
      }
    }
    return clock;
  };
  walk(steps, null);
  return out;
}

/** Removes the flow, everyone's place in it, and its emails with their reports. */
export async function deleteFlow(id: string): Promise<void> {
  if (isId(id)) await db.delete(flows).where(eq(flows.id, id));
}

export type FlowCounts = { entered: number; /** Held back to compare with; not in the other numbers. */ held: number; waiting: number; done: number; left: number };
const NOBODY: FlowCounts = { entered: 0, held: 0, waiting: 0, done: 0, left: 0 };
/** People by flow: of every flow, or of one. One flow is read by its index; for all of them the whole table is as quick, because who was held back is not in the index. */
async function countRuns(id?: string): Promise<Map<string, FlowCounts>> {
  const { rows } = await db.execute<FlowCounts & { flow_id: string }>(
    sql`select flow_id, count(*) filter (where not held_out and status <> 'skipped')::int as entered, count(*) filter (where held_out)::int as held, count(*) filter (where status = 'waiting')::int as waiting, count(*) filter (where status = 'done')::int as done, count(*) filter (where status = 'left' and not held_out)::int as left from flow_runs ${id ? sql`where flow_id = ${id}` : sql``} group by flow_id`,
  );
  return new Map(rows.map(({ flow_id, ...n }) => [flow_id, n]));
}
export const flowCounts = async (id: string): Promise<FlowCounts> => (isId(id) && (await countRuns(id)).get(id)) || NOBODY;

export type FlowRow = Flow & FlowCounts & { /** Emails of a live flow that are paused: people go past them without getting them. */ stopped: number };
export async function listFlows(): Promise<FlowRow[]> {
  const rows = (await db.select().from(flows).orderBy(flows.createdAt)).map(toFlow);
  const by = await countRuns();
  const paused = await db.execute<{ flow_id: string; n: number }>(sql`select c.flow_id, count(*)::int as n from campaigns c join flows f on f.id = c.flow_id where f.status = 'live' and c.status = 'paused' group by 1`);
  const stopped = new Map(paused.rows.map((r) => [r.flow_id, r.n]));
  return rows.map((f) => ({ ...f, ...(by.get(f.id) ?? NOBODY), stopped: stopped.get(f.id) ?? 0 }));
}

export type StepStat = {
  subject?: string; sent: number; failed: number;
  /** People who reached the step, and those waiting there now. Counted since passes are kept (A3). */
  came: number; waiting: number;
  /** Splits and "wait until": who took which branch, or whether it happened. */
  yes: number; no: number;
  opened: number; clicked: number; orders: number; revenueCents: number;
  /** The email is paused while its flow is live, by the owner or because the provider refused: people go past it without getting it. */
  stopped?: { reason: string | null; /** How many it would go to when resumed. */ queued: number };
  /** A test of two ways: the counts so far and who won. */
  test?: TestState & { counts: { yes: Side; no: Side } };
};
/** What each step of a flow did so far, by step id. */
export async function flowStepStats(id: string): Promise<Record<string, StepStat>> {
  const f = await getFlow(id);
  if (!f) return {};
  const out: Record<string, StepStat> = {};
  const [mails, texts, passed, waiting] = await Promise.all([
    db.execute<{ id: string; subject: string; status: string; pause_reason: string | null; queued: number; sent: number; failed: number; opened: number; clicked: number }>(
      sql`select c.id, c.subject, c.status, c.pause_reason, count(s.id) filter (where s.status = 'queued')::int as queued, count(s.id) filter (where s.status in ('sent', 'bounced', 'complained'))::int as sent, count(s.id) filter (where s.status = 'failed')::int as failed,
            count(s.first_opened_at)::int as opened, count(s.first_clicked_at)::int as clicked
          from campaigns c left join sends s on s.campaign_id = c.id where c.flow_id = ${id} group by c.id`,
    ),
    db.execute<{ step_id: string; sent: number; failed: number }>(
      sql`select m.step_id, count(*) filter (where m.status = 'sent')::int as sent, count(*) filter (where m.status = 'failed')::int as failed
          from messages m join flow_runs r on r.id = m.run_id where r.flow_id = ${id} group by m.step_id`,
    ),
    db.execute<{ step_id: string; n: number; yes: number; no: number; sent: number; failed: number }>(
      sql`select p.step_id, count(*)::int as n, count(*) filter (where p.outcome = 'yes')::int as yes, count(*) filter (where p.outcome = 'no')::int as no,
            count(*) filter (where p.outcome = 'sent')::int as sent, count(*) filter (where p.outcome = 'failed')::int as failed
          from flow_passes p join flow_runs r on r.id = p.run_id where r.flow_id = ${id} group by 1`,
    ),
    db.execute<{ step_id: string; n: number }>(sql`select waiting_at as step_id, count(*)::int as n from flow_runs where flow_id = ${id} and status = 'waiting' and waiting_at is not null group by 1`),
  ]);
  const earned = await campaignRevenue(mails.rows.map((r) => r.id));
  for (const s of allSteps(f.steps)) {
    const p = passed.rows.find((r) => r.step_id === s.id);
    const w = waiting.rows.find((r) => r.step_id === s.id)?.n ?? 0;
    // A wait is passed the moment it begins; anything else once it is over.
    const st: StepStat = { sent: 0, failed: 0, came: (p?.n ?? 0) + (s.type === "wait" || s.type === "clock" ? 0 : w), waiting: w, yes: p?.yes ?? 0, no: p?.no ?? 0, opened: 0, clicked: 0, orders: 0, revenueCents: 0 };
    if (s.type === "email") {
      const c = mails.rows.find((r) => r.id === s.campaignId);
      const money = earned.get(s.campaignId);
      Object.assign(st, { subject: c?.subject ?? "", sent: c?.sent ?? 0, failed: c?.failed ?? 0, opened: c?.opened ?? 0, clicked: c?.clicked ?? 0, orders: money?.orders ?? 0, revenueCents: money?.revenueCents ?? 0 });
      if (f.status === "live" && c?.status === "paused") st.stopped = { reason: c.pause_reason, queued: c.queued };
    } else if (s.type === "sms" || s.type === "whatsapp" || s.type === "push") {
      const x = texts.rows.find((r) => r.step_id === s.id);
      Object.assign(st, { sent: x?.sent ?? 0, failed: x?.failed ?? 0 });
    } else if (s.type === "notify" || s.type === "webhook") Object.assign(st, { sent: p?.sent ?? 0, failed: p?.failed ?? 0 });
    out[s.id] = st;
  }
  const now = new Date();
  for (const s of splitTests(f.steps)) {
    const state = f.tests[s.id];
    if (state) out[s.id].test = { ...state, counts: await testCounts(id, s, state.since, now) };
  }
  return out;
}

export type Waiting = { runId: string; contactId: string; email: string; name: string; enteredAt: Date; /** When they go on, at the latest. */ nextAt: Date };
/** Who waits at a step now, those who go on first on top. */
export async function flowPeople(id: string, stepId: string, limit = 100): Promise<Waiting[]> {
  if (!isId(id)) return [];
  const { rows } = await db.execute<{ id: string; contact_id: string; email: string; first_name: string | null; last_name: string | null; entered_at: string; next_at: string }>(
    sql`select r.id, r.contact_id, c.email, c.first_name, c.last_name, r.entered_at, r.next_at from flow_runs r join contacts c on c.id = r.contact_id
        where r.flow_id = ${id} and r.status = 'waiting' and r.waiting_at = ${stepId} order by r.next_at, c.email limit ${limit}`,
  );
  return rows.map((r) => ({ runId: r.id, contactId: r.contact_id, email: r.email, name: [r.first_name, r.last_name].filter(Boolean).join(" "), enteredAt: new Date(r.entered_at), nextAt: new Date(r.next_at) }));
}

/** Takes one person out of the flow. They get nothing more from it this time. */
export async function takeOut(id: string, runId: string): Promise<void> {
  if (!isId(id) || !isId(runId)) return;
  await db.update(flowRuns).set({ status: "left", reason: m("Taken out by you."), waitingAt: null, waitingFor: null }).where(and(eq(flowRuns.id, runId), eq(flowRuns.flowId, id), eq(flowRuns.status, "waiting")));
}

/** Forgets who won a test and what was counted: from now on people are divided again. */
export async function restartTest(id: string, stepId: string): Promise<void> {
  const f = await getFlow(id);
  if (!f?.tests[stepId]) return;
  await db.execute(sql`update flows set tests = jsonb_set(tests, array[${stepId}::text], ${JSON.stringify({ since: new Date().toISOString() })}::jsonb) where id = ${id}`);
}

/** The flows one person entered, newest first. */
export async function contactFlows(contactId: string): Promise<{ flowId: string; name: string; status: string; reason: string | null; heldOut: boolean; enteredAt: Date }[]> {
  if (!isId(contactId)) return [];
  const r = await db.execute<{ flow_id: string; name: string; status: string; reason: string | null; held_out: boolean; entered_at: string }>(
    sql`select r.flow_id, f.name, r.status, r.reason, r.held_out, r.entered_at from flow_runs r join flows f on f.id = r.flow_id where r.contact_id = ${contactId} and r.status <> 'skipped' order by r.entered_at desc limit 50`,
  );
  return r.rows.map((x) => ({ flowId: x.flow_id, name: x.name, status: x.status, reason: x.reason, heldOut: x.held_out, enteredAt: new Date(x.entered_at) }));
}

/** Marks a flow as made or changed by an agent, so the owner is told to read it before turning it on. */
export async function noteAgentChange(flowId: string, keyName: string): Promise<void> {
  // Saved once for everyone who reads it later, so it stays English.
  const day = formatFor("en").date(new Date(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  await db.update(flows).set({ agentNote: `${keyName.slice(0, 100)} changed this flow on ${day}.` }).where(eq(flows.id, flowId));
}
