// Which cards a person sees, the downloads, and the weekly email.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { controlDb, db } from "@/db";
import { orders, sends, settings, shops, user } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns/service";
import { writeSetting } from "@/lib/channels/settings";
import { saveProvider } from "@/lib/providers";
import { stopBoss } from "@/lib/queue";
import { readBoard, saveBoard } from "@/lib/reports/board";
import { DOWNLOADS, FIRST_CARDS } from "@/lib/reports/cards";
import { reportCsv } from "@/lib/reports/csv";
import { lastWeek, saveWeekly, sendWeekly, sendWeeklyTo, weeklyMembers } from "@/lib/reports/weekly";
import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";

afterAll(stopBoss);
beforeEach(resetDb);
const shop = () => db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });

describe("the board", () => {
  it("is each person's own, keeps the order, and drops what is not a card", async () => {
    expect(await readBoard("mia", true)).toEqual(FIRST_CARDS);
    expect(await saveBoard("mia", ["forms", "sales", "forms", "nope", 7])).toEqual({ ok: true });
    expect(await readBoard("mia", true)).toEqual(["forms", "sales"]);
    expect(await readBoard("leo", true)).toEqual(FIRST_CARDS);
    expect(await saveBoard("mia", ["nope"])).toMatchObject({ ok: false });
    expect(await saveBoard("mia", "sales")).toMatchObject({ ok: false });
    expect(await readBoard("mia", true)).toEqual(["forms", "sales"]);
  });
});

describe("downloads", () => {
  it("every table comes out, empty or not", async () => {
    for (const card of DOWNLOADS) expect(await reportCsv(card, 30), card).toMatch(/^[a-z_]+(,[a-z0-9_]+)+\r\n/);
  });
  it("writes amounts with two decimals and runs no formula", async () => {
    await shop();
    await db.insert(orders).values({ externalId: "1", number: "1", email: "a@example.com", status: "completed", totalCents: 1250, currency: "EUR", placedAt: new Date(), items: [{ productId: "9", name: '=HYPERLINK("x")', quantity: 2, totalCents: 1250 }] });
    expect(await reportCsv("products", 30)).toBe(`product_id,product,pieces,orders,revenue,currency,buyers_in_a_year,bought_again\r\n9,"'=HYPERLINK(""x"")",2,1,12.50,EUR,1,0\r\n`);
    expect(await reportCsv("sales", 30)).toContain("\r\nnot from an email,1,12.50,EUR\r\n");
  });
});

describe("the weekly email", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>> | null = null;
  afterEach(async () => {
    await smtp?.stop();
    smtp = null;
  });
  const monday = new Date("2026-12-14T09:11:00Z");
  const connect = async (opts: Parameters<typeof startFakeSmtp>[0] = {}) => {
    smtp = await startFakeSmtp(opts);
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  };
  const member = async (email: string, locale?: string) => {
    const id = randomUUID();
    await controlDb.insert(user).values({ id, name: "Mia", email, role: "admin", emailVerified: true, locale });
    return id;
  };
  const busyWeek = async () => {
    await shop();
    const c = await createCampaign("Winter <teas>");
    await db.insert(sends).values({ campaignId: c.id, email: "a@example.com", status: "sent", sentAt: new Date("2026-12-08T10:00:00Z"), firstClickedAt: new Date("2026-12-08T11:00:00Z") });
    const order = (n: number, placedAt: string, totalCents: number, campaignId: string | null = null) => ({ externalId: String(n), number: String(n), email: "a@example.com", status: "completed", totalCents, currency: "EUR", placedAt: new Date(placedAt), campaignId });
    await db.insert(orders).values([order(1, "2026-12-09T10:00:00Z", 12_000, c.id), order(2, "2026-12-13T23:59:00Z", 3_000), order(3, "2026-12-14T00:01:00Z", 99_900), order(4, "2026-12-02T10:00:00Z", 5_000)]);
  };

  it("is about Monday to Sunday where the owner is, also when the clocks change", () => {
    expect(lastWeek(monday, "UTC")).toMatchObject({ monday: "2026-12-14", from: new Date("2026-12-07T00:00:00Z"), to: new Date("2026-12-14T00:00:00Z") });
    // New York is still in Sunday: the week that ended a week ago.
    expect(lastWeek(new Date("2026-12-14T03:00:00Z"), "America/New_York")).toMatchObject({ monday: "2026-12-07", to: new Date("2026-12-07T05:00:00Z") });
    // Belgrade went from +2 to +1 on 25 October 2026.
    expect(lastWeek(new Date("2026-10-26T09:00:00Z"), "Europe/Belgrade")).toMatchObject({ from: new Date("2026-10-18T22:00:00Z"), to: new Date("2026-10-25T23:00:00Z") });
  });

  it("goes once to each chosen person, on Monday morning only", async () => {
    await connect();
    await busyWeek();
    const mia = await member("mia@example.com");
    const ana = await member("ana@example.com", "sr");
    await member("other@example.com");
    expect(await sendWeekly(monday)).toBe(0); // nobody chosen
    expect(await saveWeekly([mia, ana, "gone", mia])).toEqual({ ok: true });
    expect(await weeklyMembers()).toEqual([mia, ana]);
    for (const no of ["2026-12-13T09:11:00Z", "2026-12-14T07:41:00Z", "2026-12-14T20:11:00Z", "2026-12-15T09:11:00Z"]) expect(await sendWeekly(new Date(no))).toBe(0);
    expect(await Promise.all([sendWeekly(monday), sendWeekly(monday)]).then(([a, b]) => a + b)).toBe(2);
    expect(await sendWeekly(new Date("2026-12-14T10:11:00Z"))).toBe(0);
    expect(smtp!.messages.map((x) => x.to).sort()).toEqual(["ana@example.com", "mia@example.com"]);
    const mine = smtp!.messages.find((x) => x.to === "mia@example.com")!;
    expect(mine.subject).toBe("Last week: €150.00 in sales");
    expect(mine.html).toContain("€120.00");
    expect(mine.html).toContain("€50.00"); // the week before
    expect(mine.html).not.toContain("€1,149");
    expect(mine.html).toContain("Winter &lt;teas&gt;");
    expect(mine.html).toContain("7 Dec – 13 Dec");
    expect(mine.html).toContain("/reports");
    expect(smtp!.messages.find((x) => x.to === "ana@example.com")!.html).toContain('lang="sr"');
    // The next Monday is a new email, and what was kept of old weeks goes in time.
    expect(await sendWeekly(new Date("2026-12-21T09:11:00Z"))).toBe(2);
    await sendWeekly(new Date("2027-02-01T09:11:00Z"));
  });

  it("tries again when the mail service was busy, and stays silent when nothing happened", async () => {
    await connect({ failNext: 1 });
    const mia = await member("mia@example.com");
    await saveWeekly([mia]);
    expect(await sendWeekly(monday)).toBe(0);
    expect(smtp!.messages).toHaveLength(0);
    await busyWeek();
    expect(await sendWeekly(monday)).toBe(0);
    expect(await sendWeekly(new Date("2026-12-14T09:26:00Z"))).toBe(1);
    await saveWeekly([]);
    expect(await sendWeekly(new Date("2026-12-21T09:11:00Z"))).toBe(0);
  });

  it("follows the workspace's time zone, and forgets old weeks", async () => {
    await connect();
    await busyWeek();
    await writeSetting("quiet", { timeZone: "Asia/Tokyo" });
    await writeSetting("weekly_report_sent:2026-01-05:x", { at: "" });
    await saveWeekly([await member("mia@example.com")]);
    expect(await sendWeekly(monday)).toBe(1); // 18:11 there
    expect((await db.select().from(settings)).filter((s) => s.key.startsWith("weekly_report_sent:"))).toHaveLength(1);
    await saveWeekly([await member("leo@example.com")]);
    expect(await sendWeekly(new Date("2026-12-14T12:11:00Z"))).toBe(0); // 21:11 there
  });

  it("sends one now to whoever asks", async () => {
    const mia = await member("mia@example.com");
    expect(await sendWeeklyTo(mia, monday)).toMatchObject({ ok: false });
    await connect();
    expect(await sendWeeklyTo(mia, monday)).toEqual({ ok: true, to: "mia@example.com" });
    expect(smtp!.messages[0].subject).toBe("Last week: 0 emails sent");
    expect(await sendWeeklyTo("gone", monday)).toMatchObject({ ok: false });
  });
});
