// Steps of a flow that do something other than write to the person: tell an address, change the contact, tell the team.
import { and, eq, sql } from "drizzle-orm";
import { controlDb, db } from "@/db";
import { contacts, flowPasses, flows, topicOptouts, topics, user, webhookDeliveries, webhookEndpoints } from "@/db/schema";
import { personFor } from "@/lib/channels/deliver";
import { getContact, removeTag, tagByFlow } from "@/lib/contacts/service";
import { applyMerge, escapeHtml } from "@/lib/email/merge";
import { contactData } from "@/lib/events/emit";
import { catalogFor, customerLocale } from "@/lib/i18n/server";
import { isLocale } from "@/lib/i18n/locales";
import { makeT } from "@/lib/i18n/translate";
import { getActiveProvider } from "@/lib/providers";
import { enqueue, JOBS } from "@/lib/queue";
import { listMembers } from "@/lib/team";
import { publicUrl } from "@/lib/workspace/context";
import { startedBy } from "./about";
import type { Step } from "./types";

type Doing = { runId: string; flowId: string; contactId: string; entryKey: string; now: Date };
type Of<K extends Step["type"]> = Extract<Step, { type: K }>;
/** A team member hears from one step this often in a day: a flow can reach thousands. */
export const NOTIFY_A_DAY = 50;
const VALUE_MAX = 1000;

const flowName = async (id: string) => (await db.select({ name: flows.name }).from(flows).where(eq(flows.id, id)))[0]?.name ?? "";

/** Queues one delivery. The pass and the delivery are written together, so the address is told once, also after a crash. */
export async function tellWebhook(run: Doing, step: Of<"webhook">): Promise<void> {
  const c = await getContact(run.contactId);
  const start = await startedBy(run, run.now);
  const o = start.order;
  const data = {
    flow: { id: run.flowId, name: await flowName(run.flowId) },
    step: step.id,
    contact: c && { ...(await contactData(c.id)), fields: c.fields, tags: c.tags },
    order: o && { number: o.number, status: o.status, total: Number(o.total_cents) / 100, currency: o.currency, placed_at: new Date(o.placed_at).toISOString(), items: o.items.map((i) => ({ product_id: i.productId, name: i.name, quantity: i.quantity })) },
    event: start.event,
    products: o || !start.products.length ? null : start.products,
  };
  const queued = await db.transaction(async (tx) => {
    const [ep] = await tx.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(eq(webhookEndpoints.id, step.endpointId)).for("share");
    const [mine] = await tx.insert(flowPasses).values({ runId: run.runId, stepId: step.id, outcome: ep ? "sent" : "skipped" }).onConflictDoNothing().returning({ id: flowPasses.stepId });
    if (!mine || !ep) return false;
    const eventId = `evt_${run.runId.replace(/-/g, "")}_${step.id}`;
    await tx.insert(webhookDeliveries).values({ endpointId: ep.id, eventId, event: "flow.step", payload: { id: eventId, type: "flow.step", created_at: run.now.toISOString(), data } });
    return true;
  });
  // The once-a-minute round finds it too, should this not get through.
  if (queued) await enqueue(JOBS.webhookDeliver, {}, { singletonKey: "round" }).catch(() => {});
}

/** Safe to repeat: each change leaves the contact the same the second time. */
export async function changeContact(run: Doing, step: Of<"change">): Promise<void> {
  const c = eq(contacts.id, run.contactId);
  if (step.what === "tag_add") return tagByFlow(run.contactId, step.name);
  if (step.what === "tag_remove") return removeTag(run.contactId, step.name);
  if (step.what === "topic_stop") {
    const [topic] = await db.select({ id: topics.id }).from(topics).where(eq(topics.id, step.name));
    if (topic) await db.insert(topicOptouts).values({ contactId: run.contactId, topicId: topic.id }).onConflictDoNothing();
    return;
  }
  const [who] = await db.select().from(contacts).where(c);
  if (!who) return;
  const raw = step.value ?? "";
  const value = raw && applyMerge(raw, await personFor(who, run.entryKey, [raw], run.now), "none").trim().slice(0, VALUE_MAX);
  // One field at a time, so two flows that change the same person do not undo each other.
  await db.update(contacts).set({ fields: value ? sql`coalesce(${contacts.fields}, '{}'::jsonb) || jsonb_build_object(${step.name}::text, ${value}::text)` : sql`coalesce(${contacts.fields}, '{}'::jsonb) - ${step.name}::text` }).where(c);
}

/** One email to one person of the team. Written down before it goes, so it can never go twice. */
export async function notifyTeam(run: Doing, step: Of<"notify">): Promise<void> {
  const member = (await listMembers()).find((m) => m.id === step.memberId);
  const active = member ? await getActiveProvider() : null;
  const [c] = await db.select().from(contacts).where(eq(contacts.id, run.contactId));
  const [{ n }] = (
    await db.execute<{ n: number }>(sql`select count(*)::int as n from flow_passes p join flow_runs r on r.id = p.run_id where r.flow_id = ${run.flowId} and p.step_id = ${step.id} and p.outcome = 'sent' and p.at > ${run.now.toISOString()}::timestamptz - interval '1 day'`)
  ).rows;
  const goes = member && active && c && n < NOTIFY_A_DAY;
  const [mine] = await db.insert(flowPasses).values({ runId: run.runId, stepId: step.id, outcome: goes ? "sent" : "skipped" }).onConflictDoNothing().returning({ id: flowPasses.stepId });
  if (!mine || !goes) return;
  const [account] = await controlDb.select({ locale: user.locale }).from(user).where(eq(user.id, member.id));
  const locale = isLocale(account?.locale) ? account.locale : await customerLocale();
  const t = makeT(locale, catalogFor(locale));
  const flow = await flowName(run.flowId);
  const said = applyMerge(step.text, await personFor(c, run.entryKey, [step.text], run.now), "none");
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
  const who = name ? `${name} (${c.email})` : c.email;
  const link = await publicUrl(`/audience/${c.id}`);
  const why = t("You get this because the flow “{flow}” tells you about such people.", { flow });
  const last = n + 1 === NOTIFY_A_DAY ? t("That is {n} today. The next ones come again tomorrow.", { n: NOTIFY_A_DAY }) : "";
  const r = await active.provider.send({
    to: member.email,
    subject: `${flow}: ${name || c.email}`.replace(/[\r\n]+/g, " ").slice(0, 200),
    html: `<p>${escapeHtml(said).replace(/\n/g, "<br>")}</p><p><a href="${escapeHtml(link)}">${escapeHtml(who)}</a></p><p style="color:#5b6475;font-size:13px">${escapeHtml(why)}${last ? ` ${escapeHtml(last)}` : ""}</p>`,
    text: `${said}\n\n${who}\n${link}\n\n${why}${last ? ` ${last}` : ""}`,
    headers: {},
  });
  if (!r.ok) await db.update(flowPasses).set({ outcome: "failed" }).where(and(eq(flowPasses.runId, run.runId), eq(flowPasses.stepId, step.id)));
}
