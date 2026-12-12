import { randomUUID } from "node:crypto";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { campaigns, flows, sends } from "@/db/schema";
import { parseFilter } from "@/lib/contacts/filter";
import { closeFlowEmails, openFlowEmail } from "@/lib/campaigns/send";
import { hasAddress, NO_ADDRESS } from "@/lib/campaigns/preflight";
import { NO_PROVIDER } from "@/lib/campaigns/service";
import { getActiveProvider } from "@/lib/providers";
import { allSteps, canBeTransactional, MAX_DEPTH, nobodyHeldBack, PLACEHOLDER, type FlowStatus, type Step, type Trigger } from "./types";
import type { Block } from "@/lib/email/blocks";
import { ensureCoupon } from "@/lib/campaigns/coupons";
import { HOLDOUT_INVALID, isHoldout } from "@/lib/campaigns/holdout";
import { formatFor } from "@/lib/format";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";

export type { FlowStatus, Step, Trigger } from "./types";
export type Flow = { id: string; name: string; status: FlowStatus; trigger: Trigger; steps: Step[]; createdAt: Date; agentNote: string | null; holdoutPercent: number; /** About an order, not advertising: also goes to people who are not subscribed. */ transactional: boolean };
/** A step as the editor sends it: new steps have no id yet, a new email step has no campaign yet. */
export type StepInput =
  | { id?: string; type: "wait"; amount: number; unit: "minutes" | "hours" | "days" }
  | { id?: string; type: "email"; campaignId?: string }
  | { id?: string; type: "sms" | "whatsapp"; text: string }
  | { id?: string; type: "push"; title: string; text: string; url: string }
  | { id?: string; type: "check"; filter: unknown }
  | { id?: string; type: "split"; filter: unknown; percent?: number; yes: StepInput[]; no: StepInput[] };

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
]);
const stepId = z.string().max(60).optional();
const stepSchema: z.ZodType<StepInput> = z.lazy(() => z.union([
  z.object({ id: stepId, type: z.literal("wait"), amount: z.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }).strict(),
  z.object({ id: stepId, type: z.literal("email"), campaignId: z.uuid().optional() }).strict(),
  z.object({ id: stepId, type: z.enum(["sms", "whatsapp"]), text: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ id: stepId, type: z.literal("push"), title: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(200), url: z.url().max(1000).refine((u) => /^https?:\/\//i.test(u)) }).strict(),
  z.object({ id: stepId, type: z.literal("check"), filter: z.unknown() }).strict(),
  z.object({ id: stepId, type: z.literal("split"), filter: z.unknown(), percent: z.number().int().min(1).max(99).optional(), yes: z.array(stepSchema).max(30), no: z.array(stepSchema).max(30) }).strict(),
]));

const toFlow = (r: typeof flows.$inferSelect): Flow => ({ id: r.id, name: r.name, status: r.status as FlowStatus, trigger: r.trigger as Trigger, steps: (r.steps ?? []) as Step[], createdAt: r.createdAt, agentNote: r.agentNote ?? null, holdoutPercent: r.holdoutPercent, transactional: r.transactional });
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
export async function updateFlow(id: string, patch: { name?: string; trigger?: Trigger; steps?: StepInput[]; holdoutPercent?: number; transactional?: boolean }): Promise<Flow> {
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
        else if (s.type === "split") out.push({ id: sid, type: "split", filter: parseFilter(s.filter), ...(s.percent ? { percent: s.percent } : {}), yes: await build(s.yes), no: await build(s.no) });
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

/** Products chosen to sell have no place in a message that goes to people who never agreed to advertising. */
const advertises = (blocks: Block[]): boolean => blocks.some((b) => b.type === "products" || (b.type === "columns" && b.columns.some(advertises)));

/** A button that still leads to the sample address of a ready-made email. */
const unfinished = (blocks: Block[]): boolean => blocks.some((b) => (b.type === "button" && b.href.trim().replace(/\/$/, "") === PLACEHOLDER) || (b.type === "columns" && b.columns.some(unfinished)));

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
  // Every email, in every branch, named the way the owner sees it: "Step 2, yes branch, step 1".
  const emails: { campaignId: string; where: string }[] = [];
  const walk = (list: Step[], prefix: string) =>
    list.forEach((s, i) => {
      const where = prefix ? t("{where}, step {n}", { where: prefix, n: i + 1 }) : t("Step {n}", { n: i + 1 });
      if (s.type === "email") emails.push({ campaignId: s.campaignId, where });
      if (s.type === "split") {
        walk(s.yes, t("{where}, yes branch", { where }));
        walk(s.no, t("{where}, no branch", { where }));
      }
    });
  walk(f.steps, "");
  const emailIds = emails.map((e) => e.campaignId);
  if (emailIds.length) {
    const rows = await db.select({ id: campaigns.id, subject: campaigns.subject, blocks: campaigns.blocks, coupon: campaigns.coupon }).from(campaigns).where(inArray(campaigns.id, emailIds));
    for (const e of emails) {
      const c = rows.find((r) => r.id === e.campaignId);
      if (!c) return { ok: false, error: t("{where}: the email is missing. Remove the step and add it again.", { where: e.where }) };
      if (!c.subject.trim()) return { ok: false, error: t("{where}: the email needs a subject line.", { where: e.where }) };
      if (unfinished(c.blocks as Block[])) return { ok: false, error: t("{where}: a link still leads to example.com. Put your own address there.", { where: e.where }) };
      if (f.transactional && (c.coupon || advertises(c.blocks as Block[]))) return { ok: false, error: t("{where}: product picks and discount codes are advertising. Take them out, or turn off “About an order”.", { where: e.where }) };
    }
    if (!(await getActiveProvider())) return { ok: false, error: t(NO_PROVIDER) };
    if (!(await hasAddress())) return { ok: false, error: t(NO_ADDRESS) };
    // Discount codes are made in the shop now: turning the flow on is the owner's yes to that.
    for (const e of emails) {
      const made = await ensureCoupon(e.campaignId);
      if (!made.ok) return { ok: false, error: t("{where}: {error}", { where: e.where, error: t(made.error) }) };
    }
  }
  for (const cid of emailIds) await openFlowEmail(cid);
  // Turning it on is the owner saying they have read it, so the "an agent changed this" mark goes.
  await db.update(flows).set({ status: "live", agentNote: null }).where(eq(flows.id, id));
  return { ok: true };
}

/** Removes the flow, everyone's place in it, and its emails with their reports. */
export async function deleteFlow(id: string): Promise<void> {
  if (isId(id)) await db.delete(flows).where(eq(flows.id, id));
}

export type FlowRow = Flow & { entered: number; /** Held back to compare with; not in the other numbers. */ held: number; waiting: number; done: number; left: number };
export async function listFlows(): Promise<FlowRow[]> {
  const rows = (await db.select().from(flows).orderBy(flows.createdAt)).map(toFlow);
  const counts = await db.execute<{ flow_id: string; entered: number; held: number; waiting: number; done: number; left: number }>(
    sql`select flow_id, count(*) filter (where not held_out)::int as entered, count(*) filter (where held_out)::int as held, count(*) filter (where status = 'waiting')::int as waiting, count(*) filter (where status = 'done')::int as done, count(*) filter (where status = 'left' and not held_out)::int as left from flow_runs group by flow_id`,
  );
  const by = new Map(counts.rows.map((c) => [c.flow_id, c]));
  return rows.map((f) => ({ ...f, held: by.get(f.id)?.held ?? 0, entered: by.get(f.id)?.entered ?? 0, waiting: by.get(f.id)?.waiting ?? 0, done: by.get(f.id)?.done ?? 0, left: by.get(f.id)?.left ?? 0 }));
}

export type StepStat = { subject?: string; sent: number; failed: number };
/** What each sending step of a flow did so far, by step id. Waits and checks have no numbers. */
export async function flowStepStats(id: string): Promise<Record<string, StepStat>> {
  const f = await getFlow(id);
  if (!f) return {};
  const out: Record<string, StepStat> = {};
  const mails = await db.execute<{ id: string; subject: string; sent: number; failed: number }>(
    sql`select c.id, c.subject, count(s.id) filter (where s.status in ('sent', 'bounced', 'complained'))::int as sent, count(s.id) filter (where s.status = 'failed')::int as failed
        from campaigns c left join sends s on s.campaign_id = c.id where c.flow_id = ${id} group by c.id`,
  );
  const texts = await db.execute<{ step_id: string; sent: number; failed: number }>(
    sql`select m.step_id, count(*) filter (where m.status = 'sent')::int as sent, count(*) filter (where m.status = 'failed')::int as failed
        from messages m join flow_runs r on r.id = m.run_id where r.flow_id = ${id} group by m.step_id`,
  );
  for (const s of allSteps(f.steps)) {
    if (s.type === "email") {
      const m = mails.rows.find((r) => r.id === s.campaignId);
      out[s.id] = { subject: m?.subject ?? "", sent: m?.sent ?? 0, failed: m?.failed ?? 0 };
    } else if (s.type === "sms" || s.type === "whatsapp" || s.type === "push") {
      const t = texts.rows.find((r) => r.step_id === s.id);
      out[s.id] = { sent: t?.sent ?? 0, failed: t?.failed ?? 0 };
    }
  }
  return out;
}

/** The flows one person entered, newest first. */
export async function contactFlows(contactId: string): Promise<{ flowId: string; name: string; status: string; reason: string | null; heldOut: boolean; enteredAt: Date }[]> {
  if (!isId(contactId)) return [];
  const r = await db.execute<{ flow_id: string; name: string; status: string; reason: string | null; held_out: boolean; entered_at: string }>(
    sql`select r.flow_id, f.name, r.status, r.reason, r.held_out, r.entered_at from flow_runs r join flows f on f.id = r.flow_id where r.contact_id = ${contactId} order by r.entered_at desc limit 50`,
  );
  return r.rows.map((x) => ({ flowId: x.flow_id, name: x.name, status: x.status, reason: x.reason, heldOut: x.held_out, enteredAt: new Date(x.entered_at) }));
}

/** Marks a flow as made or changed by an agent, so the owner is told to read it before turning it on. */
export async function noteAgentChange(flowId: string, keyName: string): Promise<void> {
  // Saved once for everyone who reads it later, so it stays English.
  const day = formatFor("en").date(new Date(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  await db.update(flows).set({ agentNote: `${keyName.slice(0, 100)} changed this flow on ${day}.` }).where(eq(flows.id, flowId));
}
