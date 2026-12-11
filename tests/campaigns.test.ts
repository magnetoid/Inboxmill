import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import {
  campaignHtml,
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  getCampaign,
  listCampaigns,
  sendTest,
  sendTests,
  updateCampaign,
} from "@/lib/campaigns/service";

describe("campaigns", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeAll(async () => {
    smtp = await startFakeSmtp();
  });
  afterAll(() => smtp.stop());
  beforeEach(resetDb);

  const connect = () =>
    saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 50 });

  it("creates a draft with one starter block", async () => {
    const c = await createCampaign("Winter teas");
    expect(c.status).toBe("draft");
    expect(c.blocks).toHaveLength(1);
    expect((await listCampaigns()).map((x) => x.id)).toEqual([c.id]);
    expect(await listCampaigns("sent")).toEqual([]);
  });

  it("updates a draft and refuses after it was sent", async () => {
    const c = await createCampaign("A");
    const u = await updateCampaign(c.id, { subject: "Hello {{first_name|there}}", blocks: [{ id: "h", type: "heading", text: "Hi", align: "left" }] });
    expect(u.subject).toBe("Hello {{first_name|there}}");
    await db.update(campaigns).set({ status: "sent" }).where(eq(campaigns.id, c.id));
    await expect(updateCampaign(c.id, { subject: "x" })).rejects.toThrow("This campaign has already been sent and cannot be changed.");
  });

  it("refuses blocks with unsafe links", async () => {
    const c = await createCampaign("A");
    await expect(updateCampaign(c.id, { blocks: [{ id: "b", type: "button", label: "Go", href: "javascript:alert(1)" }] })).rejects.toThrow();
  });

  it("duplicates as a new draft and deletes drafts only", async () => {
    const c = await updateCampaign((await createCampaign("Original")).id, { subject: "S" });
    const d = await duplicateCampaign(c.id);
    expect(d).toMatchObject({ name: "Original (copy)", subject: "S", status: "draft" });
    await deleteCampaign(d.id);
    expect(await getCampaign(d.id)).toBeNull();
    await db.update(campaigns).set({ status: "sent" }).where(eq(campaigns.id, c.id));
    await expect(deleteCampaign(c.id)).rejects.toThrow();
  });

  it("campaignHtml uses pasted HTML in HTML mode", async () => {
    const c = await updateCampaign((await createCampaign("A")).id, { mode: "html", html: "<html><body><p>Pasted</p></body></html>" });
    expect(await campaignHtml(c)).toContain("<p>Pasted</p>");
  });

  it("sendTest delivers with [Test] subject and Alex merged, and writes no sends rows", async () => {
    await connect();
    const c = await updateCampaign((await createCampaign("A")).id, {
      subject: "Hi {{first_name}}",
      blocks: [{ id: "t", type: "text", text: "Dear {{first_name|friend}}, see [teas](https://shop.example.com/teas)." }],
    });
    const r = await sendTest(c.id, "owner@example.com");
    expect(r.ok).toBe(true);
    const got = smtp.messages.at(-1)!;
    expect(got.to).toBe("owner@example.com");
    expect(got.subject).toBe("[Test] Hi Alex");
    expect(got.html).toContain("Dear Alex");
    expect(await db.select().from(sends)).toHaveLength(0);
  });

  it("sends a test to the addresses the owner types, and checks each one", async () => {
    await connect();
    const c = await updateCampaign((await createCampaign("A")).id, { subject: "Hi" });
    expect(await sendTests(c.id, " Pat@Example.com, sam@example.com ;sam@example.com")).toEqual({ ok: true, to: ["pat@example.com", "sam@example.com"] });
    expect(smtp.messages.slice(-2).map((m) => m.to).sort()).toEqual(["pat@example.com", "sam@example.com"]);
    expect(await sendTests(c.id, "pat@example.com, not-an-address")).toEqual({ ok: false, error: "This is not an email address: not-an-address" });
    expect(await sendTests(c.id, "  ")).toEqual({ ok: false, error: "Enter an email address." });
    expect(await sendTests(c.id, "a@x.io,b@x.io,c@x.io,d@x.io,e@x.io,f@x.io")).toEqual({ ok: false, error: "Send a test to at most 5 addresses at a time." });
    expect(await db.select().from(sends)).toHaveLength(0);
  });

  it("sendTest with no provider says to connect one", async () => {
    const c = await createCampaign("A");
    expect(await sendTest(c.id, "owner@example.com")).toEqual({ ok: false, permanent: true, error: "Connect a mail provider in Settings first." });
  });
});
