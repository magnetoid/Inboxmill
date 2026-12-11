import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { adAudienceMembers, adAudiences, approvals, contacts } from "@/db/schema";
import { googleHash, metaHash } from "@/lib/ads/hash";
import { approveAudience, audienceHash, createAudience, declineAudience, deleteAudience, filterChanged, getAudience, recoverAudienceApprovals, setPaused, syncAudience, takeSavedFilter } from "@/lib/ads/service";
import { connect } from "@/lib/connectors/registry";
import { getConnection } from "@/lib/connectors/store";
import { deleteContact } from "@/lib/contacts/service";
import { getSavedFilter, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { fingerprint } from "@/lib/approvals";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { stopBoss } from "@/lib/queue";
import { minuteRound } from "@/worker/run";
import { GOOGLE_CUSTOMER, GOOGLE_KEY, META_ACCOUNT, META_TOKEN, startFakeGoogle, startFakeMeta } from "./helpers/ads";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { call, connect as mcpConnect } from "./helpers/mcp";

const me = { kind: "user" as const, id: "owner" };
const tagged = (tag: string) => ({ version: 1 as const, match: "all" as const, conditions: [{ type: "tag" as const, op: "has" as const, tag }] });
let meta: Awaited<ReturnType<typeof startFakeMeta>>;
let google: Awaited<ReturnType<typeof startFakeGoogle>>;

beforeEach(async () => {
  await resetDb();
  meta = await startFakeMeta();
  google = await startFakeGoogle();
});
afterEach(async () => {
  await meta.stop();
  await google.stop();
});
afterAll(stopBoss);

const connectMeta = () => connect("meta_ads", { ad_account: "1234567890", token: META_TOKEN }, me);
const connectGoogle = () => connect("google_ads", { customer_id: "123-456-7890", key: GOOGLE_KEY }, me);
/** The owner makes one from the dialog, having seen the saved filter as it is, and for Google having confirmed consent. */
async function make(platform: "meta" | "google", name: string, savedFilterId: string) {
  const seen = fingerprint((await getSavedFilter(savedFilterId))!.filter);
  return createAudience({ platform, name, savedFilterId, seenFilter: seen, confirmed: true }, me);
}
async function people(n: number, tag = "vip") {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await makeContact({ tags: [tag] }));
  return out;
}

describe("hashing", () => {
  it("hashes as each network asks: trimmed and lower-cased, and for Google without Gmail dots and +tags", () => {
    expect(metaHash(" Mary@Example.com ")).toBe("f1904cf1a9d73a55fa5de0ac823c4403ded71afd4c3248d00bdcd0866552bb79");
    expect(googleHash("Mary@Example.com")).toBe(metaHash("mary@example.com"));
    expect(googleHash("Jane.Doe+news@gmail.com")).toBe(metaHash("janedoe@gmail.com"));
    expect(googleHash("jane.doe+news@googlemail.com")).toBe(metaHash("janedoe@googlemail.com"));
    expect(googleHash("jane.doe+news@example.com")).toBe(metaHash("jane.doe+news@example.com"));
  });
});

describe("connecting", () => {
  it("connects a Meta ad account with a system-user token, and keeps the token unreadable", async () => {
    expect(await connect("meta_ads", { ad_account: "12", token: META_TOKEN }, me)).toMatchObject({ ok: false, error: expect.stringContaining("act_1234567890") });
    expect(await connect("meta_ads", { ad_account: "1234567890", token: "wrong" }, me)).toMatchObject({ ok: false, error: expect.stringContaining("refused this token") });
    expect(await connectMeta()).toEqual({ ok: true });
    const c = await getConnection("ads_meta");
    expect(c?.config).toMatchObject({ ad_account: META_ACCOUNT, account_name: "Tea Shop Ads" });
    expect(JSON.stringify(c)).not.toContain(META_TOKEN);
  });
  it("connects Google Ads with a service account key and says which email to let in when Google refuses", async () => {
    expect(await connect("google_ads", { customer_id: "123", key: GOOGLE_KEY }, me)).toMatchObject({ ok: false, error: expect.stringContaining("ten digits") });
    expect(await connect("google_ads", { customer_id: GOOGLE_CUSTOMER, key: "not json" }, me)).toMatchObject({ ok: false, error: expect.stringContaining("JSON") });
    google.state.allowed = false;
    expect(await connectGoogle()).toMatchObject({ ok: false, error: expect.stringContaining("inboxmill@tea-shop.iam.gserviceaccount.com") });
    google.state.allowed = true;
    expect(await connectGoogle()).toEqual({ ok: true });
    expect((await getConnection("ads_google"))?.config).toMatchObject({ customer_id: GOOGLE_CUSTOMER, service_email: "inboxmill@tea-shop.iam.gserviceaccount.com" });
    expect(JSON.stringify(await getConnection("ads_google"))).not.toContain("PRIVATE KEY");
  });
});

describe("syncing", () => {
  it("sends only subscribed people the filter matches, as hashes, and then only the difference", async () => {
    await connectMeta();
    const [a, b, c] = await people(3);
    await makeContact({ tags: ["other"] });
    await db.update(contacts).set({ status: "unsubscribed" }).where(eq(contacts.id, c.id));
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const made = await make("meta", "Newsletter VIPs", filterId);
    expect(made.ok).toBe(true);
    const id = (made as { id: string }).id;
    expect(await syncAudience(id)).toEqual({ ok: true });
    const [list] = [...meta.state.audiences.values()];
    expect([...list].sort()).toEqual([metaHash(a.email), metaHash(b.email)].sort());
    // Nothing but hashes left Inboxmill.
    expect(JSON.stringify(meta.requests.map((r) => r.body))).not.toContain("@example.com");
    expect(await getAudience(id)).toMatchObject({ status: "active", members: 2, added: 2, removed: 0, lastError: null, remote: { sizeLow: 2, usable: false } });

    // a unsubscribes, d joins: the next sync removes one and adds one, and sends nobody twice.
    await db.update(contacts).set({ status: "unsubscribed" }).where(eq(contacts.id, a.id));
    const [d] = await people(1);
    meta.state.batches = [];
    expect(await syncAudience(id)).toEqual({ ok: true });
    expect([...list].sort()).toEqual([metaHash(b.email), metaHash(d.email)].sort());
    expect(meta.state.batches.map((x) => [x.remove, x.rows])).toEqual([[true, 1], [false, 1]]);
    expect(await getAudience(id)).toMatchObject({ members: 2, added: 1, removed: 1 });

    // A deleted contact leaves too; a sync with no change sends nothing.
    await deleteContact(b.id);
    await syncAudience(id);
    meta.state.batches = [];
    await syncAudience(id);
    expect(meta.state.batches).toEqual([]);
    expect([...list]).toEqual([metaHash(d.email)]);
  });

  it("splits big uploads into batches of 10,000 in one numbered session", async () => {
    await connectMeta();
    const filterId = await upsertSavedFilter({ name: "All", filter: tagged("bulk") });
    await db.insert(contacts).values(Array.from({ length: 10_050 }, (_, i) => ({ email: `bulk${i}@example.com` })));
    await db.execute(sql`insert into tags (name) values ('bulk')`);
    await db.execute(sql`insert into contact_tags (contact_id, tag_id) select c.id, t.id from contacts c, tags t where t.name = 'bulk' and c.email like 'bulk%'`);
    const made = (await make("meta", "Everyone", filterId)) as { id: string };
    expect(await syncAudience(made.id)).toEqual({ ok: true });
    expect(meta.state.batches.map((x) => [x.rows, x.session.batch_seq, x.session.last_batch_flag])).toEqual([[10_000, 1, false], [50, 2, true]]);
    expect(new Set(meta.state.batches.map((x) => x.session.session_id)).size).toBe(1);
    expect(await getAudience(made.id)).toMatchObject({ members: 10_050 });
  }, 120_000);

  it("sends to Google's Data Manager API with consent and the terms, and removes with neither", async () => {
    await connectGoogle();
    const [a, b] = await people(2);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const id = ((await make("google", "VIPs", filterId)) as { id: string }).id;
    expect(await syncAudience(id)).toEqual({ ok: true });
    const [list] = [...google.state.lists.values()];
    expect([...list].sort()).toEqual([googleHash(a.email), googleHash(b.email)].sort());
    expect(google.state.calls[0].body).toMatchObject({ consent: { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" }, encoding: "HEX" });
    await db.update(contacts).set({ status: "bounced" }).where(eq(contacts.id, a.id));
    await syncAudience(id);
    const removal = google.state.calls.find((c) => c.verb === "remove")!;
    expect(removal.rows).toBe(1);
    expect(removal.body.consent).toBeUndefined();
    expect(removal.body.termsOfService).toBeUndefined();
    expect(await getAudience(id)).toMatchObject({ remoteId: "9000", members: 1, remote: { search: 1, matchRate: 60 } });
  });

  it("keeps an audience that fails, says why, and carries on from where it stopped", async () => {
    await connectMeta();
    await people(2);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const id = ((await make("meta", "VIPs", filterId)) as { id: string }).id;
    meta.state.terms = false;
    expect(await syncAudience(id)).toMatchObject({ ok: false, error: expect.stringContaining("Custom Audience terms") });
    expect(await getAudience(id)).toMatchObject({ status: "active", remoteId: null, lastError: expect.stringContaining("terms") });
    meta.state.terms = true;
    expect(await syncAudience(id)).toEqual({ ok: true });
    expect(meta.state.audiences.size).toBe(1);
    expect(await getAudience(id)).toMatchObject({ lastError: null, members: 2 });
    // A dropped upload is sent again next time, because it was not written down.
    const [c] = await people(1);
    meta.state.next = { status: 500, body: {} };
    expect((await syncAudience(id)).ok).toBe(false);
    expect(await syncAudience(id)).toEqual({ ok: true });
    expect([...[...meta.state.audiences.values()][0]]).toContain(metaHash(c.email));
    expect(await db.select().from(adAudienceMembers).where(eq(adAudienceMembers.audienceId, id))).toHaveLength(3);
  });

  it("does not sync a paused audience, or one whose ad account was swapped", async () => {
    await connectMeta();
    await people(1);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const id = ((await make("meta", "VIPs", filterId)) as { id: string }).id;
    expect(await setPaused(id, true, me)).toEqual({ ok: true });
    expect((await syncAudience(id)).ok).toBe(false);
    expect(meta.requests.filter((r) => r.path.endsWith("/customaudiences"))).toHaveLength(0);
    await setPaused(id, false, me);
    await db.update(adAudiences).set({ account: "act_999999" }).where(eq(adAudiences.id, id));
    expect(await syncAudience(id)).toMatchObject({ ok: false, error: expect.stringContaining("different ad account") });
  });

  it("follows the filter as it was approved, until the owner takes the saved filter's new version", async () => {
    await connectMeta();
    await people(1, "vip");
    const [o] = await people(1, "other");
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const id = ((await make("meta", "VIPs", filterId)) as { id: string }).id;
    await upsertSavedFilter({ id: filterId, name: "VIPs", filter: tagged("other") });
    expect(await filterChanged((await getAudience(id))!)).toBe(true);
    await syncAudience(id);
    const [list] = [...meta.state.audiences.values()];
    expect(list.has(metaHash(o.email))).toBe(false);
    // The owner takes the version they were shown; one changed after that is refused.
    const shown = fingerprint((await getSavedFilter(filterId))!.filter);
    expect(await takeSavedFilter(id, fingerprint(tagged("vip")), me)).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(await takeSavedFilter(id, shown, me)).toEqual({ ok: true });
    await syncAudience(id);
    expect([...list]).toEqual([metaHash(o.email)]);
    expect(await filterChanged((await getAudience(id))!)).toBe(false);
  });

  it("queues every syncing audience once a night", async () => {
    await connectMeta();
    await people(1);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    await make("meta", "A", filterId);
    await make("meta", "B", filterId);
    const paused = (await make("meta", "C", filterId)) as { id: string };
    await setPaused(paused.id, true, me);
    await db.execute(sql`delete from pgboss.job where name = 'ads.sync'`);
    await minuteRound(new Date("2026-12-10T03:00:00Z"), { advance: async () => {} });
    const queued = await db.execute<{ n: number }>(sql`select count(*)::int as n from pgboss.job where name = 'ads.sync' and state = 'created'`);
    expect(queued.rows[0].n).toBe(2);
  });
});

describe("agents", () => {
  it("an agent's audience waits for the owner, who approves exactly what they saw; nothing is sent before", async () => {
    await connectMeta();
    await people(2);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    const made = await createAudience({ platform: "meta", name: "VIPs", savedFilterId: filterId }, { kind: "agent", id: key.id }, key.id);
    const id = (made as { id: string }).id;
    const a = (await getAudience(id))!;
    expect(a.status).toBe("awaiting_approval");
    const [req] = await db.select().from(approvals).where(eq(approvals.subjectId, id));
    expect(req.summary).toBe('Send 2 subscribed people from "VIPs" to Meta (Facebook and Instagram) as "VIPs"');
    expect((await syncAudience(id)).ok).toBe(false);
    expect(meta.requests.filter((r) => r.method === "POST")).toHaveLength(0);
    expect(await approveAudience(id, "other", me)).toMatchObject({ ok: false });
    expect(await approveAudience(id, audienceHash(a), me)).toEqual({ ok: true });
    expect((await getAudience(id))!.status).toBe("active");
    expect(await approveAudience(id, audienceHash(a), me)).toMatchObject({ ok: false });
  });

  it("the owner can decline it, and revoking the key declines what it asked for", async () => {
    await connectMeta();
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    const one = (await createAudience({ platform: "meta", name: "One", savedFilterId: filterId }, me, key.id)) as { id: string };
    const two = (await createAudience({ platform: "meta", name: "Two", savedFilterId: filterId }, me, key.id)) as { id: string };
    expect(await declineAudience(one.id, "Not now", me)).toEqual({ ok: true });
    expect(await getAudience(one.id)).toMatchObject({ status: "declined", lastError: "Not now" });
    await revokeKey(key.id);
    expect(await getAudience(two.id)).toMatchObject({ status: "declined" });
    expect(await createAudience({ platform: "meta", name: "Three", savedFilterId: filterId }, me, key.id)).toMatchObject({ ok: false, error: "This key was revoked." });
    await recoverAudienceApprovals();
    expect(await deleteAudience(two.id, me)).toEqual({ ok: true });
  });

  it("over MCP, an agent can list audiences and ask for one, never send it", async () => {
    await connectGoogle();
    await people(1);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const client = await mcpConnect((await createKey({ name: "Janus", access: "prepare" })).secret);
    const asked = await call(client, "request_ad_audience", { platform: "google", name: "VIPs", saved_filter_id: filterId });
    expect(asked.data).toMatchObject({ status: "awaiting_approval" });
    expect(google.state.calls).toHaveLength(0);
    expect((await call(client, "list_ad_audiences")).data.audiences).toEqual([expect.objectContaining({ name: "VIPs", status: "awaiting_approval", platform: "google", ad_account: "123-456-7890" })]);
    const reader = await mcpConnect((await createKey({ name: "Reader", access: "read" })).secret);
    expect((await call(reader, "request_ad_audience", { platform: "google", name: "X", saved_filter_id: filterId })).ok).toBe(false);
  });
});

describe("after review", () => {
  it("refuses to make an audience from a saved filter that changed after the owner opened the dialog", async () => {
    await connectMeta();
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const seen = fingerprint((await getSavedFilter(filterId))!.filter);
    await upsertSavedFilter({ id: filterId, name: "VIPs", filter: { version: 1, match: "all", conditions: [] } });
    expect(await createAudience({ platform: "meta", name: "VIPs", savedFilterId: filterId, seenFilter: seen }, me)).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(await db.select().from(adAudiences)).toHaveLength(0);
  });

  it("sends to Google only after the owner confirmed consent and the Customer Match terms, also for an agent's audience", async () => {
    await connectGoogle();
    await people(1);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const seen = fingerprint((await getSavedFilter(filterId))!.filter);
    expect(await createAudience({ platform: "google", name: "VIPs", savedFilterId: filterId, seenFilter: seen }, me)).toMatchObject({ ok: false, error: expect.stringContaining("Customer Match") });
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    const asked = (await createAudience({ platform: "google", name: "VIPs", savedFilterId: filterId, confirmed: true }, { kind: "agent", id: key.id }, key.id)) as { id: string };
    expect((await getAudience(asked.id))!.confirmedAt).toBeNull();
    const hash = audienceHash((await getAudience(asked.id))!);
    expect(await approveAudience(asked.id, hash, me)).toMatchObject({ ok: false, error: expect.stringContaining("Customer Match") });
    expect(await approveAudience(asked.id, hash, me, true)).toEqual({ ok: true });
    expect((await getAudience(asked.id))!.confirmedAt).not.toBeNull();
    // An unconfirmed one is never sent, whatever queued it.
    await db.update(adAudiences).set({ confirmedAt: null }).where(eq(adAudiences.id, asked.id));
    expect((await syncAudience(asked.id)).ok).toBe(false);
    expect(google.state.calls).toHaveLength(0);
  });

  it("finds the list it made before instead of making a second one when the save was lost", async () => {
    await connectMeta();
    await people(1);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const id = ((await make("meta", "VIPs", filterId)) as { id: string }).id;
    await syncAudience(id);
    await db.update(adAudiences).set({ remoteId: null }).where(eq(adAudiences.id, id));
    await db.delete(adAudienceMembers).where(eq(adAudienceMembers.audienceId, id));
    expect(await syncAudience(id)).toEqual({ ok: true });
    expect(meta.state.audiences.size).toBe(1);
    await connectGoogle();
    const gid = ((await make("google", "VIPs", filterId)) as { id: string }).id;
    await syncAudience(gid);
    await db.update(adAudiences).set({ remoteId: null }).where(eq(adAudiences.id, gid));
    await syncAudience(gid);
    expect(google.state.lists.size).toBe(1);
  });

  it("stops sending when the owner pauses or deletes it during a sync", async () => {
    await connectMeta();
    const filterId = await upsertSavedFilter({ name: "All", filter: tagged("bulk") });
    await db.insert(contacts).values(Array.from({ length: 10_050 }, (_, i) => ({ email: `bulk${i}@example.com` })));
    await db.execute(sql`insert into tags (name) values ('bulk')`);
    await db.execute(sql`insert into contact_tags (contact_id, tag_id) select c.id, t.id from contacts c, tags t where t.name = 'bulk' and c.email like 'bulk%'`);
    const id = ((await make("meta", "Everyone", filterId)) as { id: string }).id;
    meta.state.onBatch = async () => void (await db.update(adAudiences).set({ status: "paused" }).where(eq(adAudiences.id, id)));
    expect(await syncAudience(id)).toMatchObject({ ok: false });
    expect(meta.state.batches).toHaveLength(1);
    // The batch Meta took is written down before the sync stops, so who leaves while paused is taken out later.
    expect(await db.select().from(adAudienceMembers).where(eq(adAudienceMembers.audienceId, id))).toHaveLength(10_000);
    await db.delete(adAudienceMembers).where(eq(adAudienceMembers.audienceId, id));
    meta.state.onBatch = async () => void (await db.delete(adAudiences).where(eq(adAudiences.id, id)));
    await db.update(adAudiences).set({ status: "active" }).where(eq(adAudiences.id, id));
    expect(await syncAudience(id)).toMatchObject({ ok: false });
    expect(meta.state.batches).toHaveLength(2);
  }, 120_000);

  it("gives a sync two hours before the queue calls it lost, and an awaiting audience cannot be deleted under its approval", async () => {
    await connectMeta();
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const id = ((await make("meta", "VIPs", filterId)) as { id: string }).id;
    const r = await db.execute<{ s: number }>(sql`select expire_seconds as s from pgboss.job where name = 'ads.sync' and singleton_key = ${id}`);
    expect(Number(r.rows[0].s)).toBe(7200);
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    const asked = (await createAudience({ platform: "meta", name: "Later", savedFilterId: filterId }, me, key.id)) as { id: string };
    expect(await deleteAudience(asked.id, me)).toMatchObject({ ok: false });
  });
});

describe("Google works on batches later", () => {
  async function googleAudience(n = 1) {
    await connectGoogle();
    const ps = await people(n);
    const filterId = await upsertSavedFilter({ name: "VIPs", filter: tagged("vip") });
    const id = ((await make("google", "VIPs", filterId)) as { id: string }).id;
    const [listId] = [...google.state.lists.keys()].slice(-1);
    return { id, ps, list: () => google.state.lists.get([...google.state.lists.keys()].slice(-1)[0] ?? listId)! };
  }
  const rows = (id: string) => db.select().from(adAudienceMembers).where(eq(adAudienceMembers.audienceId, id));

  it("sends an addition again when Google says it failed", async () => {
    const { id, ps, list } = await googleAudience();
    google.state.outcome = "FAILED";
    expect(await syncAudience(id)).toEqual({ ok: true });
    expect(list().size).toBe(0);
    expect((await rows(id))[0]).toMatchObject({ requestId: "r1", removing: false });
    expect(await syncAudience(id)).toEqual({ ok: true });
    expect([...list()]).toEqual([googleHash(ps[0].email)]);
    expect((await rows(id))[0]).toMatchObject({ requestId: "r2" });
    await syncAudience(id);
    expect((await rows(id))[0].requestId).toBeNull();
  });

  it("keeps someone who is being taken out until Google says they are out, and sends a failed removal again", async () => {
    const { id, ps, list } = await googleAudience();
    await syncAudience(id);
    await db.update(contacts).set({ status: "unsubscribed" }).where(eq(contacts.id, ps[0].id));
    google.state.outcome = "FAILED";
    await syncAudience(id);
    expect(list().size).toBe(1);
    expect((await rows(id))[0]).toMatchObject({ removing: true });
    await syncAudience(id);
    expect(list().size).toBe(0);
    expect(await rows(id)).toHaveLength(1);
    await syncAudience(id);
    expect(await rows(id)).toHaveLength(0);
    expect(google.state.calls.filter((c) => c.verb === "remove")).toHaveLength(2);
  });

  it("waits while Google is still working, without sending the batch again", async () => {
    const { id, list } = await googleAudience();
    google.state.outcome = "PROCESSING";
    await syncAudience(id);
    await syncAudience(id);
    expect(google.state.calls.filter((c) => c.verb === "ingest")).toHaveLength(1);
    expect((await rows(id))[0].requestId).toBe("r1");
    google.state.held.get("r1")!();
    google.state.statuses.set("r1", "SUCCESS");
    await syncAudience(id);
    expect((await rows(id))[0].requestId).toBeNull();
    expect(list().size).toBe(1);
  });

  it("sends Google members again every 30 days so their membership does not run out; Meta keeps them", async () => {
    const { id } = await googleAudience(2);
    await syncAudience(id);
    await syncAudience(id);
    const before = google.state.calls.length;
    await syncAudience(id);
    expect(google.state.calls.length).toBe(before);
    await db.update(adAudienceMembers).set({ sentAt: new Date(Date.now() - 31 * 86400_000) }).where(eq(adAudienceMembers.audienceId, id));
    await syncAudience(id);
    expect(google.state.calls.slice(before).map((c) => [c.verb, c.rows])).toEqual([["ingest", 2]]);
    expect((await rows(id)).every((r) => Date.now() - r.sentAt.getTime() < 60_000)).toBe(true);

    await connectMeta();
    const filterId = await upsertSavedFilter({ name: "VIPs 2", filter: tagged("vip") });
    const mid = ((await make("meta", "VIPs", filterId)) as { id: string }).id;
    await syncAudience(mid);
    await db.update(adAudienceMembers).set({ sentAt: new Date(Date.now() - 400 * 86400_000) }).where(eq(adAudienceMembers.audienceId, mid));
    meta.state.batches = [];
    await syncAudience(mid);
    expect(meta.state.batches).toEqual([]);
  });
});
