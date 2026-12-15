// Ready-made flows: made as drafts, with their emails, in the customers' language.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, shops, sites } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";
import { setCustomerLocale } from "@/lib/i18n/server";
import { saveProvider } from "@/lib/providers";
import { listFlows, setFlowStatus, updateFlow, type Flow } from "@/lib/flows/service";
import { makeReadyFlow, READY_FLOWS } from "@/lib/flows/library";
import { allSteps } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const mails = async (f: Flow) => {
  const ids = allSteps(f.steps).flatMap((s) => (s.type === "email" ? [s.campaignId] : []));
  const rows = ids.length ? await db.select().from(campaigns).where(inArray(campaigns.id, ids)) : [];
  return ids.map((id) => rows.find((r) => r.id === id)!);
};

describe("ready-made flows", () => {
  beforeEach(resetDb);
  afterAll(stopBoss);

  it("makes every one as a draft, with written emails", async () => {
    expect(READY_FLOWS).toHaveLength(16);
    await db.insert(shops).values({ kind: "woocommerce", url: "https://shop.mill.test" });
    for (const r of READY_FLOWS) {
      const f = await makeReadyFlow(r.id);
      expect(f, r.id).toMatchObject({ status: "draft", trigger: r.trigger, transactional: false });
      const list = await mails(f);
      expect(list.length, r.id).toBeGreaterThan(0);
      for (const c of list) {
        expect(c.subject, r.id).not.toBe("");
        expect(c.previewText, r.id).not.toBe("");
        // A field that was not put in stays in single braces.
        expect(`${c.subject} ${JSON.stringify(c.blocks)}`.replace(/\{\{[^}]*\}\}/g, ""), r.id).not.toMatch(/\{[a-z]+\}/);
      }
    }
    expect((await listFlows()).every((f) => f.status === "draft")).toBe(true);
    await expect(makeReadyFlow("nothing")).rejects.toThrow("There is no ready-made flow with this name.");
  });

  it("welcomes in three emails, in the customers' language, with links to the shop", async () => {
    await setCustomerLocale("sr");
    await db.insert(shops).values({ kind: "woocommerce", url: "https://shop.mill.test" });
    const f = await makeReadyFlow("welcome");
    expect(f.steps.map((s) => s.type)).toEqual(["email", "wait", "email", "wait", "email"]);
    const list = await mails(f);
    expect(list[0].subject).toMatch(/dobro/i);
    expect(JSON.stringify(list)).toContain("https://shop.mill.test");
    expect(JSON.stringify(list)).not.toContain("example.com");
  });

  it("refuses a shop flow while no shop is connected, and makes the plain ones", async () => {
    await expect(makeReadyFlow("cart")).rejects.toThrow("This flow needs a connected shop. Connect one in Settings first.");
    await expect(makeReadyFlow("welcome_shop")).rejects.toThrow("This flow needs a connected shop.");
    expect((await makeReadyFlow("goodbye")).status).toBe("draft");
  });

  it("uses the site's address when there is no shop", async () => {
    await db.insert(sites).values({ host: "mill.test" });
    expect(JSON.stringify(await mails(await makeReadyFlow("welcome")))).toContain("https://mill.test");
  });

  it("does not turn on while a link still leads to the sample address", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Mill", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const f = await makeReadyFlow("welcome");
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: false, error: "Step 1: a link still leads to example.com. Put your own address there." });
    } finally {
      await smtp.stop();
    }
  });

  it("can turn its order messages on for everyone", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Mill", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      await db.insert(shops).values({ kind: "woocommerce", url: "https://shop.mill.test" });
      for (const r of READY_FLOWS.filter((x) => x.aboutOrder)) {
        const f = await makeReadyFlow(r.id);
        await updateFlow(f.id, { transactional: true });
        expect(await setFlowStatus(f.id, "live"), r.id).toEqual({ ok: true });
      }
    } finally {
      await smtp.stop();
    }
  });
});
