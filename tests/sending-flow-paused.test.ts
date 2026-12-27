import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { createFlow, flowStepStats, getFlow, listFlows, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { updateCampaign } from "@/lib/campaigns/service";
import { pauseCampaign, queueFlowEmail, resumeCampaign, runCampaign } from "@/lib/campaigns/send";
import { stopBoss } from "@/lib/queue";
import { FlowEditor } from "@/app/(app)/flows/[id]/flow-editor";
import { RoleProvider } from "@/components/role";

describe("a flow's email that stopped because the mail provider refused", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(resetDb);
  afterEach(() => smtp?.stop());
  afterAll(stopBoss);

  const connect = async (rejectLogin: boolean) => {
    await smtp?.stop();
    smtp = await startFakeSmtp({ rejectLogin });
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "shop", password: "secret", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  };
  /** The flow's screen as the owner gets it. */
  async function screen(id: string): Promise<string> {
    const flow = (await getFlow(id))!;
    const editor = createElement(FlowEditor, { flow, stats: await flowStepStats(id), counts: { held: 0, entered: 0, waiting: 0, done: 0, left: 0 }, tags: [], fields: [], ready: { email: true, sms: false, whatsapp: false }, options: { team: [], addresses: [], topics: [] }, currency: "EUR", shop: false });
    return renderToStaticMarkup(createElement(AppRouterContext, { value: {} as never }, createElement(RoleProvider, { role: "owner", children: editor })));
  }
  /** A live flow with two emails. */
  async function live() {
    const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
    const { steps } = await updateFlow(f.id, { steps: [{ type: "email" }, { type: "email" }] });
    const emails = steps.flatMap((s) => (s.type === "email" ? [{ step: s.id, campaign: s.campaignId }] : []));
    for (const e of emails) await updateCampaign(e.campaign, { subject: "Welcome", blocks: [{ id: "a", type: "text", text: "Glad you are here." }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return { id: f.id, emails };
  }

  it("is told at its step and in the list, and resuming sends to those who waited, once", async () => {
    await connect(true);
    const { id, emails } = await live();
    const [first, second] = emails;
    expect((await flowStepStats(id))[first.step].stopped).toBeUndefined();
    expect((await listFlows())[0].stopped).toBe(0);

    for (const email of ["a@example.com", "b@example.com"]) await queueFlowEmail(first.campaign, await makeContact({ email }));
    await runCampaign(first.campaign, { sleep: async () => {} });
    const stats = await flowStepStats(id);
    expect(stats[first.step].stopped).toEqual({ reason: expect.stringContaining("Your mail provider refused to send"), queued: 2 });
    expect(stats[second.step].stopped).toBeUndefined();
    expect((await listFlows())[0]).toMatchObject({ status: "live", stopped: 1 });
    const shown = await screen(id);
    expect(shown.match(/This email is paused/g)).toHaveLength(1);
    expect(shown).toContain("Your mail provider refused to send");
    expect(shown).toContain("2 people wait for it.");
    expect(shown).toContain('aria-label="Resume the email at step 1"');

    await connect(false);
    await resumeCampaign(first.campaign);
    await runCampaign(first.campaign, { sleep: async () => {} });
    expect(smtp.messages.map((x) => x.to).sort()).toEqual(["a@example.com", "b@example.com"]);
    expect((await flowStepStats(id))[first.step].stopped).toBeUndefined();
    expect((await listFlows())[0].stopped).toBe(0);
    expect(await screen(id)).not.toContain("This email is paused");
  });

  it("is told without a reason when the owner paused it, and not at all while the whole flow is paused", async () => {
    await connect(false);
    const { id, emails } = await live();
    await pauseCampaign(emails[1].campaign);
    expect((await flowStepStats(id))[emails[1].step].stopped).toEqual({ reason: null, queued: 0 });
    await setFlowStatus(id, "paused");
    expect((await getFlow(id))!.status).toBe("paused");
    expect((await flowStepStats(id))[emails[1].step].stopped).toBeUndefined();
    expect((await listFlows())[0].stopped).toBe(0);
  });
});
