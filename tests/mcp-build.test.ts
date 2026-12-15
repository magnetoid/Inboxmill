import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { flowRuns, shops, webhookEndpoints } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { upsertContact } from "@/lib/contacts/service";
import { getFlow, setFlowStatus } from "@/lib/flows/service";
import { setPageStatus } from "@/lib/pages/service";
import { getForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { createKey } from "@/lib/mcp/keys";
import { call, connect } from "./helpers/mcp";
import { stopBoss } from "@/lib/queue";

describe("an agent builds flows and forms, the owner switches them on", () => {
  beforeEach(resetDb);
  afterAll(stopBoss);
  const agentWith = async (access: "read" | "prepare" = "prepare") => connect((await createKey({ name: "Janus", access })).secret);

  it("builds a flow with steps and writes its email, and the flow waits as a draft marked for the owner", async () => {
    const agent = await agentWith();
    const made = await call(agent, "create_flow", { name: "Welcome", trigger: { type: "subscribed" } });
    expect(made.ok).toBe(true);
    const id = made.data.id as string;
    const withSteps = await call(agent, "update_flow", { id, steps: [{ type: "wait", amount: 1, unit: "days" }, { type: "email" }, { type: "sms", text: "Hi {{first_name|there}}" }] });
    expect(withSteps.ok).toBe(true);
    expect(withSteps.data.steps.map((s: { type: string }) => s.type)).toEqual(["wait", "email", "sms"]);
    const campaignId = withSteps.data.steps[1].campaign_id as string;
    const mail = await call(agent, "update_campaign", { id: campaignId, subject: "Welcome aboard", blocks: [{ type: "text", text: "Glad you are here." }] });
    expect(mail.ok).toBe(true);

    const f = (await getFlow(id))!;
    expect(f.status).toBe("draft");
    expect(f.agentNote).toMatch(/Janus/);
    // Nobody enters a draft, so nothing can go out.
    await upsertContact({ email: "new@example.com" });
    expect(await db.select().from(flowRuns)).toHaveLength(0);
  });

  it("uses the newer steps, rules and tests, and sees an address only by its host", async () => {
    const agent = await agentWith();
    const [ep] = await db.insert(webhookEndpoints).values({ url: "https://hooks.test/T0/secret-path", events: ["flow.step"], secret: "x" }).returning();
    const options = await call(agent, "list_flow_options", {});
    expect(options.data.webhook_addresses).toEqual([{ id: ep.id, host: "hooks.test", active: true }]);
    expect(options.text).not.toContain("secret-path");
    const id = (await call(agent, "create_flow", { name: "Big orders", trigger: { type: "order_placed", every: true } })).data.id as string;
    const r = await call(agent, "update_flow", {
      id,
      steps: [
        { type: "webhook", address_id: ep.id },
        { type: "change", what: "field", name: "last_order", value: "{{order_number}}" },
        { type: "until", event: "click", amount: 2, unit: "days" },
        { type: "clock", at: "09:00", days: [1, 2, 3, 4, 5] },
        { type: "split", about: { what: "product", text: "tea" }, yes: [], no: [] },
        { type: "split", percent: 50, test: { metric: "opens", people: 100 }, yes: [{ type: "email" }], no: [{ type: "email" }] },
      ],
      rules: { about: { what: "value", min: 100 }, exit: { ordered: true }, again: { mode: "days", days: 30 } },
    });
    expect(r.text).not.toMatch(/not accepted/);
    expect(r.data.steps.map((s: { type: string }) => s.type)).toEqual(["webhook", "change", "until", "clock", "split", "split"]);
    expect(r.data.steps[0].address_id).toBe(ep.id);
    expect(r.data.steps[5].test).toMatchObject({ metric: "opens", people: 100 });
    expect(r.data.rules).toMatchObject({ exit: { ordered: true }, again: { mode: "days", days: 30 } });
    const read = await call(agent, "get_flow", { id });
    expect(read.data.rules).toEqual(r.data.rules);
    expect(read.data.steps[2]).toMatchObject({ type: "until", came: 0, waiting: 0 });
    expect((await call(agent, "list_flow_people", { id, step_id: read.data.steps[2].id })).data).toEqual({ people: [] });
    expect((await call(agent, "update_flow", { id, steps: [{ type: "clock", at: "25:00", days: [1] }] })).ok).toBe(false);
  });

  it("builds an abandoned-cart flow with a split and a discount code, and nothing is made in the shop", async () => {
    const agent = await agentWith();
    const made = await call(agent, "create_flow", { name: "Cart", trigger: { type: "cart_abandoned", hours: 2 } });
    expect(made.data.trigger).toBe("When someone leaves items in their cart for 2 hours");
    const id = made.data.id as string;
    const vip = { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] };
    const r = await call(agent, "update_flow", { id, steps: [{ type: "split", filter: vip, yes: [{ type: "email" }], no: [{ type: "wait", amount: 1, unit: "days" }, { type: "email" }] }] });
    expect(r.ok).toBe(true);
    const split = r.data.steps[0];
    expect([split.type, split.yes.map((s: { type: string }) => s.type), split.no.map((s: { type: string }) => s.type)]).toEqual(["split", ["email"], ["wait", "email"]]);
    const mail = await call(agent, "update_campaign", { id: split.yes[0].campaign_id, subject: "Your cart", blocks: [{ type: "text", text: "Use {{coupon}}" }], coupon: { type: "percent", amount: 10, days: 7 } });
    expect(mail.ok).toBe(true);
    expect(mail.data.coupon).toEqual({ type: "percent", amount: 10, days: 7, code: null, expires_at: null });
    // Reading the flow back gives every step its id, so passing the steps back keeps each person's place.
    const read = await call(agent, "get_flow", { id });
    const ids = (steps: { id?: string; yes?: unknown[]; no?: unknown[] }[]): (string | undefined)[] =>
      steps.flatMap((s) => [s.id, ...ids((s.yes ?? []) as never), ...ids((s.no ?? []) as never)]);
    expect(ids(read.data.steps)).toEqual(ids(r.data.steps));
    expect(ids(read.data.steps).every(Boolean)).toBe(true);
    const dated = await call(agent, "create_flow", { name: "Birthday", trigger: { type: "date", field: "birthday", days_before: 3 } });
    expect(dated.data.trigger).toBe('3 days before the date in "birthday", every year');
    expect((await getFlow(dated.data.id))!.trigger).toEqual({ type: "date", field: "birthday", daysBefore: 3 });
  });

  it("makes a ready-made flow as a draft, and leaves saying it is about an order to the owner", async () => {
    const agent = await agentWith();
    // Without a shop only the plain ones are offered, and a shop one is refused.
    expect((await call(agent, "list_ready_flows")).data.flows.map((f: { id: string }) => f.id)).toEqual(["welcome", "goodbye", "birthday"]);
    expect((await call(agent, "create_ready_flow", { id: "confirmation" })).ok).toBe(false);
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
    const list = await call(agent, "list_ready_flows");
    expect(list.data.flows.map((f: { id: string }) => f.id)).toEqual(expect.arrayContaining(["welcome", "welcome_shop", "cart", "confirmation", "winback"]));
    const made = await call(agent, "create_ready_flow", { id: "confirmation" });
    expect(made.data).toMatchObject({ status: "draft", trigger: "Every time someone places an order", about_an_order: false, tell_the_owner: expect.stringContaining("Only the owner") });
    await call(agent, "update_flow", { id: made.data.id, transactional: true, about_an_order: true } as object);
    expect(await getFlow(made.data.id)).toMatchObject({ transactional: false, agentNote: expect.stringContaining("Janus") });
    expect((await call(agent, "create_ready_flow", { id: "nothing" })).ok).toBe(false);
    const refill = await call(agent, "create_flow", { name: "Refill", trigger: { type: "replenish" } });
    expect((await getFlow(refill.data.id))!.trigger).toEqual({ type: "replenish", daysBefore: 3 });
    expect((await call(agent, "list_refill_products")).data).toEqual({ products: [] });
    const reader = await agentWith("read");
    expect((await call(reader, "create_ready_flow", { id: "welcome" })).ok).toBe(false);
  });

  it("has no way to switch a flow or a form on", async () => {
    const agent = await agentWith();
    const { tools } = await agent.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["start_flow", "resume_flow", "set_flow_status", "delete_flow", "start_form", "set_form_status", "delete_form"]) expect(names).not.toContain(n);
    expect(names).toEqual(expect.arrayContaining(["create_flow", "update_flow", "pause_flow", "list_forms", "get_form", "create_form", "update_form", "pause_form"]));
    const made = await call(agent, "create_flow", { name: "W", trigger: { type: "subscribed" } });
    const tried = await call(agent, "update_flow", { id: made.data.id, status: "live" } as object);
    expect((await getFlow(made.data.id))!.status).toBe("draft");
    expect(tried.ok === false || tried.data.status === "draft").toBe(true);
  });

  it("cannot change a live flow or its email, can pause it, and the owner's switch-on clears the mark", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const agent = await agentWith();
      const id = (await call(agent, "create_flow", { name: "Welcome", trigger: { type: "tag_added", tag: "VIP" } })).data.id as string;
      const steps = (await call(agent, "update_flow", { id, steps: [{ type: "email" }] })).data.steps;
      await call(agent, "update_campaign", { id: steps[0].campaign_id, subject: "Hello" });
      expect(await setFlowStatus(id, "live")).toEqual({ ok: true }); // the owner
      expect((await getFlow(id))!.agentNote).toBeNull();

      const edit = await call(agent, "update_flow", { id, name: "Other" });
      expect(edit.ok).toBe(false);
      expect(edit.text).toMatch(/Pause/);
      expect((await call(agent, "update_campaign", { id: steps[0].campaign_id, subject: "Buy now" })).ok).toBe(false);

      expect((await call(agent, "pause_flow", { id })).ok).toBe(true);
      expect((await getFlow(id))!.status).toBe("paused");
      expect((await call(agent, "update_campaign", { id: steps[0].campaign_id, subject: "Hello again" })).ok).toBe(true);
      expect((await getFlow(id))!.agentNote).toMatch(/Janus/);
    } finally {
      await smtp.stop();
    }
  });

  it("answers bad flow input in plain words and refuses a read-only key", async () => {
    const agent = await agentWith();
    const bad = await call(agent, "create_flow", { name: "X", trigger: { type: "tag_added" } });
    expect(bad.ok).toBe(false);
    expect(bad.text).not.toMatch(/zod|invalid_/i);
    const id = (await call(agent, "create_flow", { name: "X", trigger: { type: "order_placed" } })).data.id;
    const badStep = await call(agent, "update_flow", { id, steps: [{ type: "push", title: "Hi", text: "x", url: "javascript:alert(1)" }] });
    expect(badStep.ok).toBe(false);
    expect((await call(agent, "update_flow", { id: "00000000-0000-4000-8000-000000000000", name: "y" })).text).toMatch(/No flow/);
    const reader = await agentWith("read");
    expect((await call(reader, "create_flow", { name: "X", trigger: { type: "subscribed" } })).ok).toBe(false);
    expect((await call(reader, "create_form", { name: "X", kind: "popup" })).ok).toBe(false);
    expect((await call(reader, "list_forms")).ok).toBe(true);
  });

  it("drafts and edits a signup form, but not while it is live on the site", async () => {
    const agent = await agentWith();
    const made = await call(agent, "create_form", { name: "Popup", kind: "popup" });
    expect(made.ok).toBe(true);
    const id = made.data.id as string;
    expect((await getForm(id))!.status).not.toBe("live");
    const edit = await call(agent, "update_form", { id, heading: "Tea letters", text: "One email a week.", button: "Join", tags: ["Newsletter"], confirm: false });
    expect(edit.ok).toBe(true);
    expect((await getForm(id))!).toMatchObject({ tags: ["newsletter"], confirm: false, content: expect.objectContaining({ heading: "Tea letters", button: "Join" }) });
    expect((await call(agent, "get_form", { id })).data).toMatchObject({ name: "Popup", kind: "popup", status: expect.any(String), heading: "Tea letters" });
    expect((await call(agent, "list_forms")).data.forms).toHaveLength(1);

    expect(await setFormStatus(id, "live")).toEqual({ ok: true }); // the owner
    const live = await call(agent, "update_form", { id, heading: "Changed on the live site" });
    expect(live.ok).toBe(false);
    expect(live.text).toMatch(/Pause/);
    expect((await call(agent, "pause_form", { id })).ok).toBe(true);
    expect((await getForm(id))!.status).toBe("paused");
    expect((await call(agent, "update_form", { id, heading: "Now it may change" })).ok).toBe(true);
  });

  it("starts a form from a ready design and sets who sees it, without touching the prizes", async () => {
    const agent = await agentWith();
    const made = await call(agent, "create_form", { name: "Win", design: "wheel" });
    expect(made.data).toMatchObject({ kind: "popup", game: "wheel", quiz: false, who: { visitor: "new" } });
    const id = made.data.id as string;
    const edit = await call(agent, "update_form", { id, teaser: "Win something", who: { device: "phone", cart_min: 20, countries: ["de"] }, when: { shows: "scroll", percent: 40 } });
    expect(edit.data).toMatchObject({ teaser: "Win something", who: { device: "phone", cart_min: 20, countries: ["DE"] }, when: { shows: "scroll", percent: 40 } });
    const f = (await getForm(id))!;
    expect(f.content.wheel!.prizes).toHaveLength(3);
    expect(f.trigger.againAfterDays).toBe(14);
    expect((await call(agent, "update_form", { id, who: null })).data.who).toBeNull();
    expect((await call(agent, "create_form", { name: "Nothing said" })).ok).toBe(false);
    expect((await call(agent, "create_form", { name: "x", design: "nope" })).text).toMatch(/design/);
  });

  it("drafts a landing page, but neither puts it live nor changes one that is", async () => {
    const agent = await agentWith();
    const made = await call(agent, "create_landing_page", { name: "Spring teas" });
    expect(made.data).toMatchObject({ status: "draft", address: expect.stringMatching(/\/p\/spring-teas$/), opened: 0, signups: 0 });
    const { id, blocks } = made.data as { id: string; blocks: { type: string; form?: string }[] };
    const form = blocks.find((b) => b.type === "form")!;
    const edit = await call(agent, "update_landing_page", { id, title: "Teas", blocks: [{ type: "heading", text: "Teas" }, form] });
    expect(edit.data.blocks.map((b: { type: string }) => b.type)).toEqual(["heading", "form"]);
    const personal = await call(agent, "update_landing_page", { id, blocks: [{ type: "order" }] });
    expect(personal.ok).toBe(false);
    await updateForm(form.form!, { confirm: false });
    await setFormStatus(form.form!, "live");
    expect(await setPageStatus(id, "live")).toEqual({ ok: true }); // the owner
    expect((await call(agent, "update_landing_page", { id, title: "Mine" })).text).toMatch(/live/);
    expect((await call(agent, "list_landing_pages")).data.pages).toHaveLength(1);
    const reader = await agentWith("read");
    expect((await call(reader, "create_landing_page", { name: "X" })).ok).toBe(false);
  });
});

describe("an agent and the app's settings", () => {
  beforeEach(resetDb);
  const agentWith = async (access: "read" | "prepare" = "prepare") => connect((await createKey({ name: "Janus", access })).secret);

  it("reads what is connected, never a secret, and can set the quiet-hours time zone", async () => {
    const { saveTextSettings, quietZone } = await import("@/lib/channels/settings");
    await saveTextSettings({ accountSid: "AC" + "a".repeat(32), authToken: "twilio-secret-token", smsFrom: "+15005550006", whatsappFrom: "" });
    const agent = await agentWith();
    const got = await call(agent, "get_setup");
    expect(got.ok).toBe(true);
    expect(got.data).toMatchObject({ mail_provider: { connected: false }, text_messages: { connected: true, sms_sender: "+15005550006", whatsapp_sender: null }, shop: { connected: false }, janus: { connected: false }, quiet_hours: { time_zone: expect.any(String) } });
    expect(got.text).not.toContain("twilio-secret-token");

    const set = await call(agent, "set_quiet_hours_time_zone", { time_zone: "Europe/Dublin" });
    expect(set.ok).toBe(true);
    expect(await quietZone()).toBe("Europe/Dublin");
    const bad = await call(agent, "set_quiet_hours_time_zone", { time_zone: "Mars/Olympus" });
    expect(bad.ok).toBe(false);
    expect(await quietZone()).toBe("Europe/Dublin");
    expect((await call(await agentWith("read"), "set_quiet_hours_time_zone", { time_zone: "UTC" })).ok).toBe(false);
  });

  it("has no tool that changes the mail provider, Twilio, the shop connection, Janus or agent keys", async () => {
    const { tools } = await (await agentWith()).listTools();
    const names = tools.map((t) => t.name).join(" ");
    expect(names).not.toMatch(/provider|twilio|shop_connect|connect_shop|janus|create_key|revoke_key|vapid/);
  });
});
