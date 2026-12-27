// Tools that let an agent build flows and signup forms. Building is all they do:
// only the owner switches a flow or a form on, because that is what reaches real people.
import { z } from "zod";
import { createFlow, getFlow, LIVE_LOCKED, noteAgentChange, setFlowStatus, updateFlow, type Flow, type StepInput } from "@/lib/flows/service";
import { makeReadyFlow, READY_FLOWS, readyFlows } from "@/lib/flows/library";
import { listGaps } from "@/lib/shop/refill";
import { describeTrigger, type Step, type Trigger } from "@/lib/flows/types";
import { describeFilter, emptyFilter } from "@/lib/contacts/filter-types";
import type { FormTrigger, FormWho } from "@/db/schema";
import { FORM_DESIGNS } from "@/lib/site/form-designs";
import { createForm, FORM_KINDS, getForm, listForms, setFormStatus, updateForm, type Form } from "@/lib/site/forms";
import { getActiveProviderRow } from "@/lib/providers";
import { getTextSettings, quietZone, setQuietZone } from "@/lib/channels/settings";
import { getShop } from "@/lib/shop/connection";
import { DIALOG_CONNECTORS } from "@/lib/connectors/registry";
import { listConnections } from "@/lib/connectors/store";
import { listSites } from "@/lib/site/sites";
import { getJanusSettings } from "@/lib/janus/settings";
import { idArg, tool, ToolError } from "./tool";
import { createRequest, declineRequest, listRequests, REQUEST_KINDS, RequestRefused, VALUES_HELP } from "./connection-requests";
import { filterArg, plainStep, readFilter, rulesOut, withNames } from "./tools-read";

const NO_FLOW = "No flow with that id.";
const NO_FORM = "No form with that id.";
const FORM_LIVE = "This form is live on the site. Pause it with pause_form to change it; the owner turns it on again.";
const OWNER_TURNS_ON = "It stays off until the owner turns it on in Inboxmill.";

const triggerArg = z
  .union([
    z.object({ type: z.literal("subscribed") }),
    z.object({ type: z.literal("tag_added"), tag: z.string().trim().min(1).max(100) }),
    z.object({ type: z.literal("order_placed"), every: z.boolean().optional() }),
    z.object({ type: z.enum(["order_shipped", "order_delivered", "order_refunded", "order_cancelled"]) }),
    z.object({ type: z.literal("replenish"), days_before: z.number().int().min(0).max(60).default(3) }),
    z.object({ type: z.literal("no_order"), days: z.number().int().min(1).max(3650) }),
    z.object({ type: z.literal("cart_abandoned"), hours: z.number().int().min(1).max(72) }),
    z.object({ type: z.literal("browse_abandoned"), hours: z.number().int().min(1).max(72) }),
    z.object({ type: z.literal("date"), field: z.string().trim().min(1).max(100), days_before: z.number().int().min(0).max(30).default(0) }),
    z.object({ type: z.literal("event"), name: z.string().trim().min(1).max(100) }),
    z.object({ type: z.literal("back_in_stock") }),
    z.object({ type: z.literal("price_drop"), percent: z.number().int().min(1).max(90) }),
    z.object({ type: z.literal("wishlist"), days: z.number().int().min(1).max(90) }),
    z.object({ type: z.literal("wishlist_low"), left: z.number().int().min(1).max(1000) }),
  ])
  .describe(
    'What starts the flow: {"type":"subscribed"}, {"type":"tag_added","tag":"vip"}, {"type":"order_placed"}, {"type":"no_order","days":60}, ' +
      '{"type":"cart_abandoned","hours":2} (items left in the cart; needs the site script), {"type":"browse_abandoned","hours":4} (looked at a product, did not buy), ' +
      '{"type":"date","field":"birthday","days_before":0} (every year on a date in a contact field, YYYY-MM-DD or MM-DD, by the day in the quiet-hours time zone; field "created_at" is the signup anniversary), ' +
      'or {"type":"event","name":"Started trial"} (a custom event sent to the API), ' +
      '{"type":"back_in_stock"} (people who asked through a "stock" form), {"type":"price_drop","percent":10} (a product they looked at or wished for got that much cheaper), {"type":"wishlist","days":3} (something has been on their wish list that long and they did not buy it), {"type":"wishlist_low","left":3} (that many or fewer are left of something on their wish list; the shop must count its stock), {"type":"order_shipped"}, {"type":"order_delivered"}, {"type":"order_refunded"}, {"type":"order_cancelled"} (once for each order), ' +
      '{"type":"replenish","days_before":3} (a product they bought is about to run out; list_refill_products shows which products this works for). {"type":"order_placed","every":true} starts for every order, without "every" once per person. All but the first four may bring a person in again for each new cart, day, year, event or product.',
  );
/** The trigger as the flow service takes it. */
const readTrigger = (t: z.infer<typeof triggerArg>): Trigger => (t.type === "date" ? { type: "date", field: t.field, daysBefore: t.days_before } : t.type === "replenish" ? { type: "replenish", daysBefore: t.days_before } : (t as Trigger));

const leafArg = [
  z.object({ id: z.string().max(60).optional(), type: z.literal("wait"), amount: z.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("email"), campaign_id: z.uuid().optional() }),
  z.object({ id: z.string().max(60).optional(), type: z.enum(["sms", "whatsapp"]), text: z.string().trim().min(1).max(1000) }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("push"), title: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(200), url: z.string().max(1000).regex(/^https?:\/\//i, "The address must start with http:// or https://.") }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("check"), filter: filterArg }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("webhook"), address_id: z.uuid() }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("change"), what: z.enum(["field", "tag_add", "tag_remove", "topic_stop"]), name: z.string().trim().min(1).max(100), value: z.string().max(1000).optional() }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("notify"), member_id: z.string().min(1).max(100), text: z.string().trim().min(1).max(1000) }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("until"), event: z.enum(["order", "click", "event"]), name: z.string().trim().min(1).max(100).optional(), amount: z.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }),
  z.object({ id: z.string().max(60).optional(), type: z.literal("clock"), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Write the time as 09:30."), days: z.array(z.number().int().min(1).max(7)).min(1).max(7) }),
] as const;
const aboutArg = z.union([
  z.object({ what: z.literal("value"), min: z.number().min(0) }),
  z.object({ what: z.literal("product"), text: z.string().trim().min(1).max(200) }),
  z.object({ what: z.literal("property"), name: z.string().trim().min(1).max(100), op: z.enum(["is", "contains", "at_least"]), value: z.string().trim().min(1).max(200) }),
]);
const testArg = z.object({ metric: z.enum(["opens", "clicks", "orders"]), people: z.number().int().min(20).max(100_000).default(200) });
const rulesArg = z
  .object({
    only: filterArg.optional(),
    about: aboutArg.optional(),
    exit: z.object({ ordered: z.boolean().optional(), filter: filterArg.optional() }).optional(),
    again: z.union([z.object({ mode: z.enum(["once", "always"]) }), z.object({ mode: z.literal("days"), days: z.number().int().min(1).max(3650) })]).optional(),
  })
  .describe(
    'Who gets in, who leaves early and how often a person may come; replaces the rules there are. "only": a filter for who gets in. "about": {"what":"value","min":100} (order or cart worth at least that), {"what":"product","text":"tea"} or, for an event, {"what":"property","name":"plan","op":"is"|"contains"|"at_least","value":"pro"}. ' +
      '"exit": {"ordered":true} (leaves once they order) and/or {"filter":{...}} (leaves at the next step once they match). "again": {"mode":"once"}, {"mode":"always"} or {"mode":"days","days":30} (at most once in that many days). {} takes all rules away.',
  );
type StepArg = z.infer<(typeof leafArg)[number]> | { id?: string; type: "split"; filter?: unknown; percent?: number; about?: z.infer<typeof aboutArg>; test?: z.infer<typeof testArg>; yes: StepArg[]; no: StepArg[] };
/** Branches nest at most three deep, so the schema is written out to that depth instead of being recursive. */
const stepAt = (depth: number): z.ZodType<StepArg> =>
  depth === 0
    ? z.union(leafArg)
    : z.union([...leafArg, z.object({ id: z.string().max(60).optional(), type: z.literal("split"), filter: filterArg.optional(), percent: z.number().int().min(1).max(99).optional(), about: aboutArg.optional(), test: testArg.optional(), yes: z.array(stepAt(depth - 1)).max(30), no: z.array(stepAt(depth - 1)).max(30) })]);
const stepArg = stepAt(3);
const readStep = (s: StepArg): StepInput =>
  s.type === "email"
    ? { id: s.id, type: "email", campaignId: s.campaign_id }
    : s.type === "check"
      ? { id: s.id, type: "check", filter: readFilter(s.filter as never) }
      : s.type === "split"
        ? { id: s.id, type: "split", filter: s.percent || s.about ? emptyFilter() : readFilter(s.filter as never), percent: s.percent, about: s.about, test: s.test, yes: s.yes.map(readStep), no: s.no.map(readStep) }
        : s.type === "webhook"
          ? { id: s.id, type: "webhook", endpointId: s.address_id }
          : s.type === "notify"
            ? { id: s.id, type: "notify", memberId: s.member_id, text: s.text }
            : (s as StepInput);
const STEPS_HELP =
  'The whole list of steps in order; it replaces the current list. Each is one of: {"type":"wait","amount":1,"unit":"days"}, {"type":"email"} (a new empty email is made; write it with update_campaign using the campaign_id you get back; pass that campaign_id again to keep the email), ' +
  '{"type":"sms","text":"..."}, {"type":"whatsapp","text":"..."}, {"type":"push","title":"...","text":"...","url":"https://..."}, {"type":"check","filter":{...}} (only people matching the filter go on), ' +
  '{"type":"split","filter":{...},"yes":[steps],"no":[steps]} (people matching the filter take the yes branch, others the no branch; both then go on with the step after the split; at most 3 deep), or with "percent":50 instead of the filter, a random share of people takes the yes branch; add "test":{"metric":"opens"|"clicks"|"orders","people":200} and the better branch gets everyone once that many went through each. Or "about" instead of the filter: see rules.about. ' +
  '{"type":"webhook","address_id":"..."}, {"type":"notify","member_id":"...","text":"..."} (ids from list_flow_options), {"type":"change","what":"field"|"tag_add"|"tag_remove"|"topic_stop","name":"the field, the tag or the topic id","value":"for a field; empty clears it"}, ' +
  '{"type":"until","event":"order"|"click"|"event","name":"for event","amount":3,"unit":"days"} (waits for it at most that long, then goes on either way), {"type":"clock","at":"09:00","days":[1,2,3,4,5]} (the next such time; 1 is Monday; as the first step of a date flow it goes on at once when that time has already passed today). Pass a step\'s id to keep it as the same step.';

const flowOut = (f: Flow) => ({
  id: f.id,
  name: f.name,
  status: f.status,
  trigger: describeTrigger(f.trigger),
  rules: rulesOut(f.rules),
  steps: f.steps.map(stepOut),
  held_back_percent: f.holdoutPercent,
  about_an_order: f.transactional,
  note: f.status === "live" ? undefined : OWNER_TURNS_ON,
});

function stepOut(s: Step): Record<string, unknown> {
  switch (s.type) {
    case "wait":
      return { id: s.id, type: "wait", amount: s.amount, unit: s.unit };
    case "email":
      return { id: s.id, type: "email", campaign_id: s.campaignId };
    case "check":
      return { id: s.id, type: "check", filter: describeFilter(s.filter) };
    case "split":
      return { id: s.id, type: "split", ...(s.percent ? { percent: s.percent, ...(s.test ? { test: s.test } : {}) } : s.about ? { about: s.about } : { filter: describeFilter(s.filter) }), yes: s.yes.map(stepOut), no: s.no.map(stepOut) };
    case "push":
      return { id: s.id, type: "push", title: s.title, text: s.text, url: s.url };
    default:
      return plainStep(s);
  }
}

const whenOut = (t: FormTrigger) => ({ shows: t.when, seconds: t.seconds, percent: t.percent, pages: t.pages, again_after_days: t.againAfterDays });
const whoOut = (w?: FormWho) => (w ? { visitor: w.visitor, device: w.device, source: w.source, cart_min: w.cartMin, cart_max: w.cartMax, countries: w.countries } : null);
const formOut = (f: Form) => ({ id: f.id, name: f.name, kind: f.kind, status: f.status, heading: f.content.heading, text: f.content.text, button: f.content.button, success: f.content.success, ask_first_name: f.content.askFirstName, ask_phone: !!f.content.askPhone, phone_note: f.content.phoneNote ?? null, phone_channels: f.content.phoneChannels ?? [], teaser: f.content.teaser ?? null, game: f.content.wheel ? (f.content.wheel.game ?? "wheel") : null, quiz: !!f.content.quiz, when: whenOut(f.trigger), who: whoOut(f.trigger.who), tags: f.tags, confirm_by_email: f.confirm });

/** Runs a service call and turns what it throws into words an agent can act on. */
async function plain<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ToolError) throw e;
    if (e instanceof z.ZodError) throw new ToolError(`That input is not accepted: ${e.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; ").slice(0, 400)}`);
    if (e instanceof Error && (e.message === LIVE_LOCKED || /no longer exists|Connect a mail provider|Branches can go|at most 60 steps/.test(e.message))) throw new ToolError(e.message === LIVE_LOCKED ? "This flow is live. Pause it with pause_flow to change it; the owner turns it on again." : e.message);
    throw e;
  }
}

const READY_NOTE = "Order confirmations and shipping news go only to subscribed people until the owner turns on “About an order” in the flow. Only the owner can do that.";
export const buildTools = [
  tool({
    name: "list_ready_flows",
    title: "List ready-made flows",
    description: "Ready-made flows with their emails already written: welcome, a yearly check that people still want your emails, birthday, and with a connected shop cart, order confirmation, win-back and others. Make one with create_ready_flow instead of building the same thing step by step.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      return { flows: readyFlows(!!(await getShop())).map((r) => ({ id: r.id, name: r.name, about: r.about, needs: r.needs ?? null, starts: describeTrigger(r.trigger), emails: r.parts.filter((p) => "mail" in p).length })) };
    },
  }),
  tool({
    name: "create_ready_flow",
    title: "Make a ready-made flow",
    description: `Makes one of the flows from list_ready_flows as a draft, with its emails written in the customers' language. Change it with update_flow, and its emails with update_campaign. ${OWNER_TURNS_ON}`,
    access: "prepare",
    input: { id: z.enum(READY_FLOWS.map((r) => r.id) as [string, ...string[]]).describe("From list_ready_flows.") },
    summary: (a) => `"${a.id}"`,
    async run(a, key) {
      const f = await plain(() => makeReadyFlow(a.id));
      await noteAgentChange(f.id, key.name);
      const about = READY_FLOWS.find((r) => r.id === a.id)?.aboutOrder;
      return { ...flowOut((await getFlow(f.id))!), ...(about ? { tell_the_owner: READY_NOTE } : {}) };
    },
  }),
  tool({
    name: "list_refill_products",
    title: "Products people buy again",
    description: "How long products last, learnt each night from people who bought the same product again. Only these start a flow with the replenish trigger.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      return { products: (await listGaps()).map((g) => ({ product: g.product, lasts_days: g.days, people: g.people })) };
    },
  }),
  tool({
    name: "create_flow",
    title: "Create a flow",
    description: `Makes a new flow as a draft. Add its steps with update_flow. ${OWNER_TURNS_ON}`,
    access: "prepare",
    input: { name: z.string().trim().min(1).max(200), trigger: triggerArg },
    summary: (a) => `"${a.name}"`,
    async run(a, key) {
      const f = await plain(() => createFlow({ name: a.name, trigger: readTrigger(a.trigger) }));
      await noteAgentChange(f.id, key.name);
      return flowOut((await getFlow(f.id))!);
    },
  }),
  tool({
    name: "update_flow",
    title: "Change a flow that is not live",
    description: `Changes the name, the trigger, the steps or the rules of a draft or paused flow. A live flow must be paused first. ${OWNER_TURNS_ON}`,
    access: "prepare",
    input: { id: idArg("flow"), name: z.string().trim().min(1).max(200).optional(), trigger: triggerArg.optional(), steps: z.array(stepArg).max(30).optional().describe(STEPS_HELP), rules: rulesArg.optional() },
    summary: (a) => `flow ${a.id}: ${["name", "trigger", "steps", "rules"].filter((k) => (a as Record<string, unknown>)[k] !== undefined).join(", ")}`,
    async run(a, key) {
      if (!(await getFlow(a.id))) throw new ToolError(NO_FLOW);
      const steps: StepInput[] | undefined = a.steps?.map(readStep);
      const rules = a.rules && { ...a.rules, only: a.rules.only ? readFilter(a.rules.only) : undefined, exit: a.rules.exit && { ordered: a.rules.exit.ordered, filter: a.rules.exit.filter ? readFilter(a.rules.exit.filter) : undefined } };
      const named = await withNames({ steps, rules });
      const f = await plain(() => updateFlow(a.id, { name: a.name, trigger: a.trigger ? readTrigger(a.trigger) : undefined, ...named }));
      await noteAgentChange(f.id, key.name);
      return flowOut((await getFlow(f.id))!);
    },
  }),
  tool({
    name: "pause_flow",
    title: "Pause a live flow",
    description: "Stops a live flow: everyone in it waits where they are and nobody new enters. Only the owner can turn it on again.",
    access: "prepare",
    input: { id: idArg("flow") },
    summary: (a) => `flow ${a.id}`,
    async run(a) {
      if (!(await getFlow(a.id))) throw new ToolError(NO_FLOW);
      const r = await setFlowStatus(a.id, "paused");
      if (!r.ok) throw new ToolError(r.error);
      return flowOut((await getFlow(a.id))!);
    },
  }),
  tool({
    name: "list_forms",
    title: "List signup forms",
    description: "The signup forms for the owner's website: popups, slide-ins, bars and embedded forms, with whether each is live.",
    access: "read",
    input: {},
    summary: () => "",
    run: async () => ({ forms: (await listForms()).map((f) => ({ id: f.id, name: f.name, kind: f.kind, status: f.status })) }),
  }),
  tool({
    name: "get_form",
    title: "Get a signup form",
    description: "One signup form with its texts, the tags it gives new people, and whether they must confirm by email.",
    access: "read",
    input: { id: idArg("form") },
    summary: (a) => `form ${a.id}`,
    async run(a) {
      const f = await getForm(a.id);
      if (!f) throw new ToolError(NO_FORM);
      return formOut(f);
    },
  }),
  tool({
    name: "create_form",
    title: "Create a signup form",
    description: `Makes a new signup form as a draft with starter texts. Kind "stock" stands on product pages and shows only while the product is sold out; pair it with a back_in_stock flow. Or give a ready design, which brings its kind, words, colours and when it shows: ${FORM_DESIGNS.map((d) => `${d.id} (${d.about})`).join(" ")} Change it with update_form. ${OWNER_TURNS_ON}`,
    access: "prepare",
    input: { name: z.string().trim().min(1).max(120), kind: z.enum(FORM_KINDS).optional().describe("Needed without a design."), design: z.enum(FORM_DESIGNS.map((d) => d.id) as [string, ...string[]]).optional() },
    summary: (a) => `"${a.name}" (${a.design ?? a.kind})`,
    async run(a) {
      if (!a.kind && !a.design) throw new ToolError("Say which kind of form to make, or which design to start from.");
      return formOut(await plain(() => createForm({ name: a.name, kind: a.kind, design: a.design })));
    },
  }),
  tool({
    name: "update_form",
    title: "Change a signup form that is not live",
    description: "Changes the texts, when it shows and to whom, the tags new people get, and whether they must confirm by email. Prizes, quizzes and an A/B test are the owner's to set up; with a test, this changes version A. Only what you pass is changed. A form that is live on the site must be paused first.",
    access: "prepare",
    input: {
      id: idArg("form"),
      name: z.string().trim().min(1).max(120).optional(),
      heading: z.string().trim().max(120).optional(),
      text: z.string().trim().max(500).optional(),
      button: z.string().trim().min(1).max(40).optional(),
      success: z.string().trim().min(1).max(300).optional().describe("Shown after someone signs up."),
      ask_first_name: z.boolean().optional(),
      ask_phone: z.boolean().optional().describe("Ask for a phone number too. The visitor may leave it empty. Needs phone_note and phone_channels."),
      phone_note: z.string().trim().max(300).optional().describe("The words people agree to by giving their number. Shown under the field; the owner answers for them."),
      phone_channels: z.array(z.enum(["sms", "whatsapp"])).max(2).optional(),
      two_steps: z.boolean().optional().describe("Ask for the email first, and for the name and phone on a second step."),
      teaser: z.string().trim().max(40).optional().describe("Words on a small tab that stays after somebody closed a popup or slide-in. Empty for no tab."),
      when: z
        .object({ shows: z.enum(["delay", "scroll", "exit"]), seconds: z.number().int().min(0).max(600), percent: z.number().int().min(1).max(100), pages: z.string().trim().max(200).describe("Only on pages whose address contains this; * matches anything. Empty for every page."), again_after_days: z.number().int().min(0).max(365) })
        .partial()
        .optional()
        .describe("When a popup, slide-in or bar shows: after some seconds, after scrolling down some percent, or when the visitor is about to leave."),
      who: z
        .object({ visitor: z.enum(["new", "returning"]), device: z.enum(["phone", "computer"]), source: z.string().trim().max(100).describe("The utm_source they came with."), cart_min: z.number().min(0), cart_max: z.number().min(0), countries: z.array(z.string()).max(60).describe("Two-letter codes, such as DE.") })
        .partial()
        .nullable()
        .optional()
        .describe("Who sees it; everything given must be true. Replaces what was set before. null for everyone."),
      tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
      confirm: z.boolean().optional().describe("true: new people must click a link in an email before they are subscribed."),
    },
    summary: (a) => `form ${a.id}: ${Object.keys(a).filter((k) => k !== "id" && (a as Record<string, unknown>)[k] !== undefined).join(", ")}`,
    async run(a) {
      const f = await getForm(a.id);
      if (!f) throw new ToolError(NO_FORM);
      if (f.status === "live") throw new ToolError(FORM_LIVE);
      const texts = { heading: a.heading, text: a.text, button: a.button, success: a.success, askFirstName: a.ask_first_name, askPhone: a.ask_phone, phoneNote: a.phone_note, phoneChannels: a.phone_channels, steps: a.two_steps, teaser: a.teaser };
      const changed = Object.fromEntries(Object.entries(texts).filter(([, v]) => v !== undefined));
      const content = Object.keys(changed).length ? { ...f.content, ...changed } : undefined;
      const time = { when: a.when?.shows, seconds: a.when?.seconds, percent: a.when?.percent, pages: a.when?.pages, againAfterDays: a.when?.again_after_days };
      const who = a.who === undefined ? f.trigger.who : a.who ? { visitor: a.who.visitor, device: a.who.device, source: a.who.source, cartMin: a.who.cart_min, cartMax: a.who.cart_max, countries: a.who.countries } : undefined;
      const trigger = a.when || a.who !== undefined ? { ...f.trigger, ...Object.fromEntries(Object.entries(time).filter(([, v]) => v !== undefined)), who } : undefined;
      return formOut(await plain(() => updateForm(a.id, { name: a.name, content, trigger, tags: a.tags?.map((t) => t.toLowerCase()), confirm: a.confirm })));
    },
  }),
  tool({
    name: "pause_form",
    title: "Take a signup form off the site",
    description: "Stops showing a live form on the owner's website. Only the owner can turn it on again.",
    access: "prepare",
    input: { id: idArg("form") },
    summary: (a) => `form ${a.id}`,
    async run(a) {
      const f = await getForm(a.id);
      if (!f) throw new ToolError(NO_FORM);
      if (f.status === "live") {
        const r = await setFormStatus(a.id, "paused");
        if (!r.ok) throw new ToolError(r.error);
      }
      return formOut((await getForm(a.id))!);
    },
  }),
  tool({
    name: "get_setup",
    title: "See what is set up",
    description: "What is connected in Settings: mail provider, text messages, shop, the owner's websites, quiet hours. Never any key or password. A connection changes only when the owner says so: ask with request_connection_change.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      const [provider, text, shop, sites, zone, janus] = await Promise.all([getActiveProviderRow(), getTextSettings(), getShop(), listSites(), quietZone(), getJanusSettings()]);
      const connected = new Set((await listConnections()).map((c) => c.connector));
      return {
        mail_provider: provider ? { connected: true, kind: provider.kind, from_name: provider.fromName, from_email: provider.fromEmail } : { connected: false },
        text_messages: text ? { connected: true, sms_sender: text.smsFrom || null, whatsapp_sender: text.whatsappFrom || null } : { connected: false },
        shop: shop ? { connected: true, address: shop.url, currency: shop.currency } : { connected: false },
        other_services: Object.fromEntries(DIALOG_CONNECTORS.map((c) => [c.id, { connected: connected.has(c.id), what_for: c.detail }])),
        websites: sites,
        quiet_hours: { from: "21:00", until: "08:00", time_zone: zone },
        janus: { connected: janus.hasKey },
      };
    },
  }),
  tool({
    name: "request_connection_change",
    title: "Ask the owner to change a connection",
    description:
      "Asks the owner to connect or change the mail provider, the Twilio account for text messages, the shop, or another service listed below. Nothing changes until the owner approves the request in Settings; read the outcome with list_connection_requests. " +
      "Only pass passwords and secrets the owner gave you for this. Agent access is not something you can ask for here. " +
      VALUES_HELP,
    access: "prepare",
    input: { kind: z.enum(REQUEST_KINDS), values: z.record(z.string(), z.unknown()).describe("The connection's values; see the tool description.") },
    summary: (a) => a.kind,
    async run(a, key) {
      try {
        const r = await createRequest(key.id, a.kind, a.values);
        return { id: r.id, status: "waiting for the owner", what_the_owner_sees: r.summary, note: "Tell the owner a request waits in Settings. It changes nothing until they approve it." };
      } catch (e) {
        if (e instanceof RequestRefused) throw new ToolError(e.message);
        throw e;
      }
    },
  }),
  tool({
    name: "list_connection_requests",
    title: "See your connection requests",
    description: "The connection changes this key asked for, newest first, and what the owner decided. Never the passwords or secrets.",
    access: "read",
    input: {},
    summary: () => "",
    async run(_a, key) {
      const rows = await listRequests({ keyId: key.id });
      return { requests: rows.map((r) => ({ id: r.id, kind: r.kind, summary: r.summary, status: r.status === "pending" ? "waiting for the owner" : r.status, reason: r.reason ?? undefined, problem: r.error ?? undefined, asked_at: r.createdAt.toISOString() })) };
    },
  }),
  tool({
    name: "withdraw_connection_request",
    title: "Take back a connection request",
    description: "Takes back a request that still waits for the owner. The values it held are dropped.",
    access: "prepare",
    input: { id: idArg("request") },
    summary: (a) => a.id,
    async run(a, key) {
      if (!(await declineRequest(a.id, "Taken back by the agent.", { keyId: key.id }))) throw new ToolError("No waiting request of yours with that id.");
      return { id: a.id, status: "declined" };
    },
  }),
  tool({
    name: "set_quiet_hours_time_zone",
    title: "Set the quiet-hours time zone",
    description: "Texts and browser notifications wait between 21:00 and 08:00 in this time zone. It also decides which day it is for flows that start on a date, and the hour of clock steps. Use a name such as Europe/Dublin.",
    access: "prepare",
    input: { time_zone: z.string().trim().min(1).max(64) },
    summary: (a) => a.time_zone,
    async run(a) {
      const r = await setQuietZone(a.time_zone);
      if (!r.ok) throw new ToolError(r.error);
      return { time_zone: a.time_zone };
    },
  }),
];
