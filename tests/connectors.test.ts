import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { auditLog, connections, settings } from "@/db/schema";
import { getTextSettings, removeTextSettings, saveTextSettings, textCredentials } from "@/lib/channels/settings";
import { connect, disconnect } from "@/lib/connectors/registry";
import { firstDelivery, getConnection, listConnections, noteState, saveConnection, secretOf } from "@/lib/connectors/store";
import { approveRequest, createRequest, listRequests, RequestRefused } from "@/lib/mcp/connection-requests";
import { createKey } from "@/lib/mcp/keys";
import { encryptSecret } from "@/lib/crypto";
import { resetDb } from "./helpers/db";
import { startFakeZernio, ZERNIO_KEY } from "./helpers/zernio";

const me = { kind: "user" as const, id: "owner" };
beforeEach(resetDb);

describe("the store", () => {
  const save = (over = {}) => saveConnection({ kind: "social", connector: "zernio", config: {}, secret: "sk_one", ...over });

  it("keeps the secret unreadable and out of lists", async () => {
    await save();
    expect(JSON.stringify(await db.select().from(connections))).not.toContain("sk_one");
    expect((await listConnections())[0]).not.toHaveProperty("secret");
    expect(secretOf((await getConnection("social"))!)).toBe("sk_one");
  });
  it("keeps the saved secret and what it remembers when told to, for the same connector only", async () => {
    const c = await save();
    await noteState(c.id, { a: 1 });
    await noteState(c.id, { b: 2 });
    const again = await save({ secret: null, config: { x: 1 } });
    expect(again).toMatchObject({ id: c.id, config: { x: 1 }, state: { a: 1, b: 2 } });
    expect(secretOf(again)).toBe("sk_one");
    await expect(save({ connector: "other", secret: null, missing: "Enter it." })).rejects.toThrow("Enter it.");
    expect(await save({ connector: "other" })).toMatchObject({ connector: "other", state: {} });
    expect(await db.select().from(connections)).toHaveLength(1);
  });
  it("survives two saves at once", async () => {
    await Promise.all([save(), save({ secret: "sk_two" }), save({ connector: "other" })]);
    expect(await db.select().from(connections)).toHaveLength(1);
  });
  it("counts a repeated webhook delivery once", async () => {
    expect(await firstDelivery("zernio", "e1")).toBe(true);
    expect(await firstDelivery("zernio", "e1")).toBe(false);
    expect(await firstDelivery("other", "e1")).toBe(true);
  });
});

describe("connecting a service", () => {
  let z: Awaited<ReturnType<typeof startFakeZernio>>;
  beforeEach(async () => void (z = await startFakeZernio()));
  afterEach(() => z.stop());

  it("checks the key with the service first, and keeps who did it", async () => {
    expect(await connect("zernio", { api_key: "" }, me)).toEqual({ ok: false, error: "Enter the API key." });
    expect(await connect("zernio", { api_key: "nope" }, me)).toEqual({ ok: false, error: "A Zernio key starts with sk_." });
    expect(await connect("zernio", { api_key: "sk_wrong_key" }, me)).toMatchObject({ ok: false, error: expect.stringContaining("refused") });
    expect(await getConnection("social")).toBeNull();
    expect(await connect("zernio", { api_key: ZERNIO_KEY }, me)).toEqual({ ok: true });
    expect(await connect("zernio", { api_key: "" }, me)).toEqual({ ok: true });
    expect(secretOf((await getConnection("social"))!)).toBe(ZERNIO_KEY);
    const log = await db.select().from(auditLog);
    expect(log[0]).toMatchObject({ actorKind: "user", actorId: "owner", action: "connection.saved", target: "zernio" });
    expect(JSON.stringify(log)).not.toContain(ZERNIO_KEY);
    await disconnect("zernio", me);
    expect(await getConnection("social")).toBeNull();
  });
  it("says what the plan does not allow, and refuses an answer that is not Zernio's", async () => {
    z.state.next = { status: 402, body: { error: { code: "payment_required", message: "Upgrade to Pro" } } };
    expect(await connect("zernio", { api_key: ZERNIO_KEY }, me)).toEqual({ ok: false, error: "Your Zernio plan does not allow this: Upgrade to Pro" });
    z.state.next = { body: "<html>" };
    expect(await connect("zernio", { api_key: ZERNIO_KEY }, me)).toMatchObject({ ok: false, error: expect.stringContaining("could not read") });
    z.state.next = { status: 302, headers: { location: "http://example.com/" } };
    expect(await connect("zernio", { api_key: ZERNIO_KEY }, me)).toMatchObject({ ok: false });
  });
  it("refuses services it does not know or that have their own panel", async () => {
    expect(await connect("nope", {}, me)).toMatchObject({ ok: false });
    expect(await connect("smtp", {}, me)).toMatchObject({ ok: false });
  });
  it("lets an agent ask, and only the owner connect", async () => {
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    await expect(createRequest(key.id, "zernio", { api_key: 5 })).rejects.toThrow(RequestRefused);
    const r = await createRequest(key.id, "zernio", { api_key: ZERNIO_KEY });
    expect(r.summary).toBe("Connect Zernio.");
    expect(JSON.stringify(await listRequests())).not.toContain(ZERNIO_KEY);
    expect(await getConnection("social")).toBeNull();
    expect(await approveRequest(r.id, me)).toEqual({ ok: true });
    expect(secretOf((await getConnection("social"))!)).toBe(ZERNIO_KEY);
  });
});

describe("Twilio", () => {
  const input = { accountSid: "ACtest00000000000000000000000000", authToken: "tok", smsFrom: "+15005550006", whatsappFrom: "" };
  it("is kept with the other connections and leaves nothing behind", async () => {
    await db.insert(settings).values({ key: "twilio", value: { token: encryptSecret("old") } });
    await saveTextSettings(input);
    await saveTextSettings({ ...input, authToken: "", smsFrom: "+15005550007" });
    expect(await textCredentials()).toMatchObject({ authToken: "tok", smsFrom: "+15005550007" });
    expect(await getTextSettings()).not.toHaveProperty("authToken");
    await removeTextSettings();
    expect(await textCredentials()).toBeNull();
    expect((await db.select().from(settings)).map((s) => s.key)).toEqual(["brand"]);
  });
});

// Runs the real migration on a database as the version before it left it.
describe("moving saved keys into connections", () => {
  const dir = path.resolve(__dirname, "../db/migrations");
  const name = `inboxmill_test_move_${process.pid}`;
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;

  it("keeps every key, encrypted as it was", async () => {
    await db.$client.query(`create database ${name}`);
    const pool = new Pool({ connectionString: url.href });
    try {
      const tags = (JSON.parse(readFileSync(`${dir}/meta/_journal.json`, "utf8")).entries as { idx: number; tag: string }[]).sort((a, b) => a.idx - b.idx);
      const run = async (tag: string) => {
        for (const s of readFileSync(`${dir}/${tag}.sql`, "utf8").split("--> statement-breakpoint")) if (s.trim()) await pool.query(s);
      };
      for (const t of tags.filter((x) => x.idx < 17)) await run(t.tag);
      const [mail, text, shop] = ["mail-secret", "text-secret", "shop-secret"].map(encryptSecret);
      await pool.query(`insert into providers (kind, config, secret, from_name, from_email, rate_per_second, active, last_notification_at) values ('smtp', '{"host":"old"}', 'x', 'Old', 'old@example.com', 1, false, null), ('ses', '{"region":"eu-west-1"}', $1, 'Shop', 'shop@example.com', 14, true, '2026-12-01T10:00:00Z')`, [mail]);
      await pool.query(`insert into settings (key, value) values ('twilio', $1), ('quiet', '{"timeZone":"UTC"}')`, [{ accountSid: "AC1", token: text, smsFrom: "+1", whatsappFrom: "" }]);
      await pool.query(`insert into shops (url, consumer_key, secret) values ('https://shop.example.com', 'ck_1', $1)`, [shop]);
      await run(tags.find((x) => x.idx === 17)!.tag);
      const { rows } = await pool.query("select * from connections order by kind");
      expect(rows).toMatchObject([
        { kind: "mail", connector: "ses", active: true, secret: mail, config: { region: "eu-west-1", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 14 }, state: { lastNotificationAt: "2026-12-01T10:00:00.000Z" } },
        { kind: "shop", connector: "woocommerce", secret: shop, config: { url: "https://shop.example.com", consumerKey: "ck_1" } },
        { kind: "text", connector: "twilio", secret: text, config: { accountSid: "AC1", smsFrom: "+1", whatsappFrom: "" } },
      ]);
      expect(rows[2].config).not.toHaveProperty("token");
      expect((await pool.query("select connection_id from shops")).rows[0].connection_id).toBe(rows[1].id);
    } finally {
      await pool.end();
      await db.$client.query(`drop database if exists ${name}`);
    }
    // Making a database and running 18 migrations takes 10 to 25 seconds on a busy machine.
  }, 60_000);
});
