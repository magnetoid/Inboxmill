import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { addTopic, deleteTopic, listTopics, preferencesOf, savePreferences, updateTopic } from "@/lib/contacts/topics";
import { stopBoss } from "@/lib/queue";

describe("topics", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  afterAll(() => stopBoss());

  it("are named once, kept in order, and can be renamed and removed", async () => {
    const a = await addTopic({ name: " Recipes ", description: "Once a month" });
    expect(a.ok).toBe(true);
    await addTopic({ name: "Offers" });
    expect(await addTopic({ name: "recipes" })).toEqual({ ok: false, error: "There is already a topic with that name." });
    expect(await addTopic({ name: " " })).toEqual({ ok: false, error: "Give the topic a name." });
    expect((await listTopics()).map((t) => t.name)).toEqual(["Recipes", "Offers"]);
    if (!a.ok) return;
    expect(await updateTopic(a.topic.id, { name: "Recipes and tips", description: "" })).toEqual({ ok: true });
    const c = await updateCampaign((await createCampaign("A")).id, { topicId: a.topic.id });
    await deleteTopic(a.topic.id);
    expect((await listTopics()).map((t) => t.name)).toEqual(["Offers"]);
    expect((await getCampaign(c.id))!.topicId).toBeNull();
  });

  it("a campaign about a topic skips people who said no to it, and only them", async () => {
    const offers = await addTopic({ name: "Offers" });
    const recipes = await addTopic({ name: "Recipes" });
    if (!offers.ok || !recipes.ok) throw new Error("setup");
    const pat = await makeContact({ email: "pat@example.com" });
    await makeContact({ email: "sam@example.com" });
    await savePreferences(pat.id, [recipes.topic.id]);
    expect(await preferencesOf(pat.id)).toEqual([{ id: offers.topic.id, name: "Offers", description: "", wanted: false }, { id: recipes.topic.id, name: "Recipes", description: "", wanted: true }]);

    const c = await updateCampaign((await createCampaign("Sale")).id, { subject: "Sale", topicId: offers.topic.id });
    expect(await countCampaignRecipients((await getCampaign(c.id))!)).toBe(1);
    expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 1 });
    await runCampaign(c.id, { sleep: async () => {} });
    expect(smtp.messages.map((m) => m.to)).toEqual(["sam@example.com"]);

    // Without a topic, everyone subscribed gets it.
    const all = await updateCampaign((await createCampaign("News")).id, { subject: "News" });
    expect(await countCampaignRecipients((await getCampaign(all.id))!)).toBe(2);
  });

  it("refuses a topic that does not exist", async () => {
    const c = await createCampaign("A");
    await expect(updateCampaign(c.id, { topicId: "00000000-0000-0000-0000-000000000000" })).rejects.toThrow("That topic no longer exists.");
    expect((await db.select().from(campaigns).where(eq(campaigns.id, c.id)))[0].topicId).toBeNull();
  });

  it("saving preferences ignores topics that are gone and keeps the person subscribed", async () => {
    const t = await addTopic({ name: "Offers" });
    if (!t.ok) throw new Error("setup");
    const pat = await makeContact({ email: "pat@example.com" });
    await savePreferences(pat.id, ["00000000-0000-0000-0000-000000000000"]);
    expect((await preferencesOf(pat.id)).map((p) => p.wanted)).toEqual([false]);
    await savePreferences(pat.id, [t.topic.id]);
    expect((await preferencesOf(pat.id)).map((p) => p.wanted)).toEqual([true]);
    expect((await db.select().from(contacts).where(eq(contacts.id, pat.id)))[0].status).toBe("subscribed");
    expect(await db.select().from(sends)).toHaveLength(0);
  });
});
