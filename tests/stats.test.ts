import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { events, links, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { createCampaign } from "@/lib/campaigns/service";
import { campaignStats, linkStats, listRecipients, listStats, overviewStats } from "@/lib/campaigns/stats";

const day = (offset: number, hour = 12) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - offset);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function build() {
  const c = await createCampaign("Stats");
  const row = (i: number, extra: Partial<typeof sends.$inferInsert>) => ({ campaignId: c.id, email: `p${i}@example.com`, ...extra });
  const inserted = await db
    .insert(sends)
    .values([
      // 10 handed over: 9 sent + 1 bounced
      ...Array.from({ length: 9 }, (_, i) =>
        row(i, { status: "sent" as const, sentAt: day(i < 6 ? 0 : 2), firstOpenedAt: i < 4 ? day(i < 3 ? 0 : 1) : null, firstClickedAt: i < 2 ? day(0) : null }),
      ),
      row(9, { status: "bounced", sentAt: day(2) }),
      row(10, { status: "failed", error: "550" }),
      row(11, { status: "unconfirmed" }),
      row(12, { status: "skipped" }),
    ])
    .returning();
  const [l1, l2] = await db.insert(links).values([{ campaignId: c.id, url: "https://shop.example.com/a" }, { campaignId: c.id, url: "https://shop.example.com/b" }]).returning();
  await db.insert(events).values([
    { campaignId: c.id, sendId: inserted[0].id, kind: "click", linkId: l1.id },
    { campaignId: c.id, sendId: inserted[0].id, kind: "click", linkId: l1.id },
    { campaignId: c.id, sendId: inserted[1].id, kind: "click", linkId: l1.id },
    { campaignId: c.id, sendId: inserted[2].id, kind: "unsubscribe" },
  ]);
  return { c, l1, l2 };
}

describe("stats", () => {
  beforeEach(resetDb);

  it("campaignStats returns exact counts", async () => {
    const { c } = await build();
    expect(await campaignStats(c.id)).toEqual({
      recipients: 13,
      sent: 10,
      delivered: 9,
      opened: 4,
      clicked: 2,
      bounced: 1,
      unsubscribed: 1,
      failed: 1,
      unconfirmed: 1,
      skipped: 1,
      queued: 0,
    });
    const many = await listStats([c.id]);
    expect(many.get(c.id)).toMatchObject({ recipients: 13, opened: 4, clicked: 2, delivered: 9 });
  });

  it("an empty campaign has all zeros", async () => {
    const c = await createCampaign("Empty");
    const s = await campaignStats(c.id);
    expect(Object.values(s).every((v) => v === 0)).toBe(true);
  });

  it("listRecipients filters by outcome and pages", async () => {
    const { c } = await build();
    expect((await listRecipients(c.id, "all", 1, 50)).total).toBe(13);
    expect((await listRecipients(c.id, "opened", 1, 50)).rows.map((r) => r.email).sort()).toEqual(["p0@example.com", "p1@example.com", "p2@example.com", "p3@example.com"]);
    expect((await listRecipients(c.id, "clicked", 1, 50)).total).toBe(2);
    expect((await listRecipients(c.id, "bounced", 1, 50)).rows[0]).toMatchObject({ email: "p9@example.com", status: "bounced" });
    expect((await listRecipients(c.id, "failed", 1, 50)).rows[0]).toMatchObject({ email: "p10@example.com", error: "550" });
    expect((await listRecipients(c.id, "unconfirmed", 1, 50)).total).toBe(1);
    const page2 = await listRecipients(c.id, "all", 2, 10);
    expect(page2.rows).toHaveLength(3);
    expect((await listRecipients(c.id, "nonsense" as never, 1, 50)).total).toBe(13);
  });

  it("linkStats counts clicks and distinct people", async () => {
    const { c } = await build();
    expect(await linkStats(c.id)).toEqual([
      { url: "https://shop.example.com/a", clicks: 3, people: 2 },
      { url: "https://shop.example.com/b", clicks: 0, people: 0 },
    ]);
  });

  it("overviewStats buckets by UTC day and fills empty days with zero", async () => {
    await build();
    const o = await overviewStats(7);
    expect(o.byDay).toHaveLength(7);
    expect(o.byDay.map((d) => d.day)).toEqual([6, 5, 4, 3, 2, 1, 0].map((n) => iso(day(n))));
    const by = Object.fromEntries(o.byDay.map((d) => [d.day, d]));
    expect(by[iso(day(0))]).toEqual({ day: iso(day(0)), sent: 6, opened: 3, clicked: 2 });
    expect(by[iso(day(1))]).toEqual({ day: iso(day(1)), sent: 0, opened: 1, clicked: 0 });
    expect(by[iso(day(2))]).toEqual({ day: iso(day(2)), sent: 4, opened: 0, clicked: 0 });
    expect(by[iso(day(5))]).toEqual({ day: iso(day(5)), sent: 0, opened: 0, clicked: 0 });
    expect(o).toMatchObject({ sent: 10, delivered: 9, opened: 4, clicked: 2 });
    // outside the window
    expect((await overviewStats(2)).sent).toBe(6);
  });
});

describe("report speed", () => {
  it("events can be looked up by send without reading the whole table", async () => {
    const { db } = await import("@/db");
    const { sql } = await import("drizzle-orm");
    const r = await db.execute(sql`select indexname from pg_indexes where tablename = 'events' and indexdef like '%(send_id%'`);
    expect(r.rows.length).toBeGreaterThan(0);
  });
});
