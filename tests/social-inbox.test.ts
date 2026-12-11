import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { approvals, auditLog, socialBoosts, socialInbox, socialReplies } from "@/db/schema";
import { fingerprint, openApproval } from "@/lib/approvals";
import { getConnection, saveConnection } from "@/lib/connectors/store";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { listAccounts, syncAccounts } from "@/lib/social/accounts";
import { boostHash, confirmBoost, dropBoost, followBoosts, getBoost, prepareBoost, recoverBoosts, stopBoost } from "@/lib/social/boosts";
import { approveReply, declineReply, getItem, listInbox, pollInbox, readThread, recoverReplies, reply, replySnapshot, requestReply, setDone } from "@/lib/social/inbox";
import { readMetrics, socialReport } from "@/lib/social/metrics";
import { createPost, getPost, schedulePost } from "@/lib/social/posts";
import { publishRound } from "@/lib/social/publish";
import { resetDb } from "./helpers/db";
import { call, connect } from "./helpers/mcp";
import { startFakeZernio, zAccount, ZERNIO_KEY } from "./helpers/zernio";

const me = { kind: "user" as const, id: "owner" };
let z: Awaited<ReturnType<typeof startFakeZernio>>;
let key: Awaited<ReturnType<typeof createKey>>;
const page = (data: unknown[], more: object = {}) => ({ body: { data, pagination: { nextCursor: null }, ...more } });
const posted = (path: string) => z.requests.filter((r) => r.method === "POST" && r.path === path);

beforeEach(async () => {
  await resetDb();
  z = await startFakeZernio();
  await saveConnection({ kind: "social", connector: "zernio", config: {}, secret: ZERNIO_KEY });
  z.state.accounts = [zAccount("a-ig", "instagram"), zAccount("a-fb", "facebook")];
  await syncAccounts();
  key = await createKey({ name: "Janus", access: "prepare" });
  z.state.routes = {
    "GET /comments/posts": page([{ id: "post1", accountId: "a-fb", content: "Winter tea", permalink: "https://fb.example/1", commentCount: 2 }]),
    "GET /comments": page([
      { id: "a-fb:post1:c1", message: "Is it vegan?", createdTime: "2026-12-08T10:00:00Z", from: { name: "Ana" }, replies: [{ id: "a-fb:post1:c2", message: "Yes!", createdTime: "2026-12-08T11:00:00Z", from: { name: "Me", isOwner: true }, replies: [] }] },
    ]),
    "GET /conversations": page([{ id: "conv1", accountId: "a-ig", participantName: "Bo", lastMessage: "Hi", updatedTime: "2026-12-08T12:00:00Z", unreadCount: 1 }]),
    "GET /reviews": page([{ id: "a-fb:r1", accountId: "a-fb", rating: 2, recommendation: null, text: "Late", createdAt: "2026-12-07T10:00:00Z", reviewer: { name: "Cy" }, hasReply: false }]),
    "GET /mentions": page([{ id: "m1", accountId: "a-fb", content: "Love @shop", permalink: "javascript:x", authorName: "Di", publishedAt: "2026-12-08T09:00:00Z" }]),
    "POST /comments/a-fb%3Apost1%3Ac1/replies": { status: 201, body: { id: "x" } },
    "POST /messages": { body: { conversationId: "conv1" } },
  };
});
afterEach(() => z.stop());
const item = async (kind: string) => (await listInbox({ kind }))[0];

describe("the social inbox", () => {
  it("gathers comments, messages, reviews and mentions once, without the owner's own words", async () => {
    await pollInbox();
    await pollInbox();
    const all = await listInbox();
    expect(all.map((i) => [i.kind, i.author]).sort()).toEqual([["comment", "Ana"], ["mention", "Di"], ["message", "Bo"], ["review", "Cy"]]);
    expect((await item("comment")).about).toBe("Winter tea");
    expect((await item("mention")).url).toBeNull();
    expect((await item("review")).rating).toBe(2);
    // The second look saw that the count had not changed, so it did not read the comments again.
    expect(z.requests.filter((r) => r.path === "/comments")).toHaveLength(1);
  });
  it("opens a conversation again when someone writes again, and leaves a finished comment alone", async () => {
    await pollInbox();
    for (const i of await listInbox()) await setDone(i.id, true);
    await pollInbox();
    expect(await listInbox({ status: "open" })).toEqual([]);
    z.state.routes["GET /conversations"] = page([{ id: "conv1", accountId: "a-ig", participantName: "Bo", lastMessage: "Still there?", updatedTime: "2026-12-08T13:00:00Z", unreadCount: 1 }]);
    await pollInbox();
    expect((await listInbox({ status: "open" })).map((i) => i.text)).toEqual(["Still there?"]);
  });
  it("keeps the rest when the plan leaves a part out, and says which", async () => {
    z.state.routes["GET /comments/posts"] = { status: 402, body: { error: { code: "payment_required", message: "Add the Inbox add-on" } } };
    await pollInbox();
    expect((await listInbox()).map((i) => i.kind).sort()).toEqual(["mention", "message", "review"]);
    expect((await getConnection("social"))!.state.inboxOff).toMatchObject({ comments: expect.stringContaining("Inbox add-on") });
  });
  it("shows a conversation oldest first", async () => {
    await pollInbox();
    z.state.routes["GET /conversations/conv1/messages"] = page([{ id: "2", direction: "outgoing", message: "Hello" }, { id: "1", direction: "incoming", message: "Hi" }], { sortApplied: "sent-desc" });
    expect((await readThread(await item("message"))).map((m) => [m.text, m.mine])).toEqual([["Hi", false], ["Hello", true]]);
  });
  it("the owner answers at once, to the right place", async () => {
    await pollInbox();
    expect(await reply((await item("comment")).id, " Yes it is ")).toEqual({ ok: true });
    expect(posted("/comments/a-fb%3Apost1%3Ac1/replies")[0].body).toEqual({ text: "Yes it is" });
    expect(await reply((await item("message")).id, "Hello")).toEqual({ ok: true });
    expect(posted("/messages")[0].body).toEqual({ conversationId: "conv1", message: "Hello" });
    expect((await item("message")).status).toBe("done");
    expect(await reply((await item("mention")).id, "Thanks")).toMatchObject({ ok: false });
  });
  it("leaves a newer message open when it arrives while the answer goes out", async () => {
    await pollInbox();
    const i = await item("message");
    z.state.meanwhile = async () => {
      z.state.routes["GET /conversations"] = page([{ id: "conv1", accountId: "a-ig", participantName: "Bo", lastMessage: "One more thing", updatedTime: "2026-12-08T14:00:00Z", unreadCount: 1 }]);
      await pollInbox();
    };
    expect(await reply(i.id, "Hello")).toEqual({ ok: true });
    expect(await item("message")).toMatchObject({ status: "open", text: "One more thing" });
  });
  it("does not call an unclear answer sent or failed", async () => {
    await pollInbox();
    z.state.routes["POST /messages"] = { status: 502, body: {} };
    expect(await reply((await item("message")).id, "Hello")).toMatchObject({ ok: false });
    expect((await item("message")).replies[0].status).toBe("unconfirmed");
    z.state.routes["POST /messages"] = { status: 400, body: { error: { code: "x", message: "Too late to answer" } } };
    expect(await reply((await item("message")).id, "Hello")).toEqual({ ok: false, error: "Zernio: Too late to answer" });
    expect((await item("message")).status).toBe("open");
  });
  it("an agent's answer waits for the owner, and goes out once", async () => {
    await pollInbox();
    const i = await item("message");
    const r = await requestReply(i.id, "Hello from Janus", key.key.id);
    if (!r.ok) throw new Error(r.error);
    expect(await requestReply(i.id, "Again", key.key.id)).toMatchObject({ ok: false });
    expect(posted("/messages")).toHaveLength(0);
    const seen = fingerprint(replySnapshot(i, { text: "Hello from Janus" }));
    expect(await approveReply(r.id, "other", me)).toMatchObject({ ok: false });
    await db.update(socialReplies).set({ text: "Sneaky" });
    expect(await approveReply(r.id, seen, me)).toMatchObject({ ok: false });
    await db.update(socialReplies).set({ text: "Hello from Janus" });
    // They wrote again: the answer may no longer fit.
    await db.update(socialInbox).set({ text: "Never mind" }).where(eq(socialInbox.id, i.id));
    expect(await approveReply(r.id, seen, me)).toMatchObject({ ok: false });
    await db.update(socialInbox).set({ text: "Hi" }).where(eq(socialInbox.id, i.id));
    const rs = await Promise.all([approveReply(r.id, seen, me), approveReply(r.id, seen, me)]);
    expect(rs.filter((x) => x.ok)).toHaveLength(1);
    expect(posted("/messages")).toHaveLength(1);
  });
  it("a suggestion is over when the customer writes again, and the agent may suggest another", async () => {
    await pollInbox();
    const i = await item("message");
    const r = await requestReply(i.id, "Old answer", key.key.id);
    if (!r.ok) throw new Error();
    z.state.routes["GET /conversations"] = page([{ id: "conv1", accountId: "a-ig", participantName: "Bo", lastMessage: "Never mind", updatedTime: "2026-12-08T13:00:00Z", unreadCount: 1 }]);
    await pollInbox();
    expect((await item("message")).replies[0]).toMatchObject({ status: "declined", error: expect.stringContaining("wrote again") });
    expect(await openApproval("social_reply", r.id)).toBeNull();
    expect(await requestReply(i.id, "New answer", key.key.id)).toMatchObject({ ok: true });
  });
  it("a declined or revoked suggestion never goes out", async () => {
    await pollInbox();
    const i = await item("message");
    const a = await requestReply(i.id, "One", key.key.id);
    if (!a.ok) throw new Error();
    expect(await declineReply(a.id, "No", me)).toEqual({ ok: true });
    const b = await requestReply(i.id, "Two", key.key.id);
    if (!b.ok) throw new Error();
    await revokeKey(key.key.id);
    expect((await getItem(i.id))!.replies.map((r) => r.status)).toEqual(["declined", "declined"]);
    expect(await approveReply(b.id, fingerprint(replySnapshot(i, { text: "Two" })), me)).toMatchObject({ ok: false });
    expect(await requestReply(i.id, "Three", key.key.id)).toMatchObject({ ok: false });
    expect(posted("/messages")).toHaveLength(0);
  });
  it("a crash while approving puts the request back", async () => {
    await pollInbox();
    const r = await requestReply((await item("message")).id, "One", key.key.id);
    if (!r.ok) throw new Error();
    await db.update(approvals).set({ status: "applying" });
    await recoverReplies();
    expect((await openApproval("social_reply", r.id))!.status).toBe("pending");
  });
});

/** A published post; returns its Facebook target. */
async function publishedTarget() {
  const a = (await listAccounts()).find((x) => x.platform === "facebook")!;
  const p = await createPost({ text: "Hello", targets: [{ accountId: a.id }] });
  await schedulePost(p.id, null);
  await publishRound();
  return (await getPost(p.id))!.targets[0];
}

describe("numbers", () => {
  it("are read for posts and channels, and add up", async () => {
    const t = await publishedTarget();
    z.state.routes["GET /metrics/posts"] = page([{ postId: t.remoteId, metrics: { impressions: 100, likes: 5, comments: 2, reach: null } }]);
    z.state.routes["GET /metrics/accounts"] = page([{ accountId: "a-fb", metrics: { followers: 1200 } }]);
    await readMetrics(new Date(Date.now() - 86_400_000));
    z.state.routes["GET /metrics/accounts"] = page([{ accountId: "a-fb", metrics: { followers: 1210 } }]);
    await readMetrics();
    const r = await socialReport(30);
    expect(r).toMatchObject({ posts: 1, views: 100, engagement: 7 });
    expect(r.channels.find((c) => c.platform === "facebook")).toMatchObject({ followers: 1210, gained: 10, posts: 1 });
  });
  it("a plan without them is said, not thrown", async () => {
    z.state.routes["GET /metrics/accounts"] = { status: 402, body: { error: { message: "Add-on" } } };
    await readMetrics();
    expect((await getConnection("social"))!.state.metricsOff).toContain("Add-on");
  });
});

describe("boosts", () => {
  const start = () => posted("/ad-accounts/ad1/boosts");
  const input = (targetId: string, over: object = {}) => ({ targetId, adAccountId: "ad1", budget: 50, days: 5, goal: "engagement" as const, linkUrl: "https://shop.example", countries: ["ie", "de"], ageMin: 18, ageMax: 65, payer: "Tea Shop Ltd", ...over });
  beforeEach(() => {
    Object.assign(z.state.routes, {
      "GET /ad-accounts": page([{ id: "ad1", name: "Main", currency: "EUR", platform: "facebook" }]),
      "POST /ad-accounts/ad1/boosts/validations": { body: { nodes: [{ node: "campaign", status: "validated" }] } },
      "POST /ad-accounts/ad1/boosts": { status: 202, body: { id: "job1", status: "queued", type: "ad_boost" } },
    });
  });
  const prepare = async (keyId?: string) => {
    const t = await publishedTarget();
    const r = await prepareBoost(input(t.id), keyId);
    if (!r.ok) throw new Error(r.error);
    return (await getBoost(r.id))!;
  };

  it("are checked first, and spend only what the owner confirmed, once", async () => {
    const b = await prepare();
    expect(b).toMatchObject({ status: "checked", budgetCents: 5000, currency: "EUR", countries: ["DE", "IE"] });
    expect(start()).toHaveLength(0);
    expect(await confirmBoost(b.id, "other", me)).toMatchObject({ ok: false });
    const seen = boostHash(b);
    await db.update(socialBoosts).set({ budgetCents: 500_000 });
    expect(await confirmBoost(b.id, seen, me)).toMatchObject({ ok: false });
    expect(start()).toHaveLength(0);
    await db.update(socialBoosts).set({ budgetCents: 5000 });
    const rs = await Promise.all([confirmBoost(b.id, seen, me), confirmBoost(b.id, seen, me)]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(start()).toHaveLength(1);
    expect(start()[0].body).toMatchObject({ budget: { amount: 50, type: "lifetime" }, targeting: { countries: ["DE", "IE"] }, dsaPayor: "Tea Shop Ltd" });
    expect(start()[0].headers["idempotency-key"]).toBe(b.idempotencyKey);
    expect((await db.select().from(auditLog)).map((l) => l.action)).toContain("boost.confirmed");
  });
  it("refuses what Meta refuses, at the start and again right before", async () => {
    const t = await publishedTarget();
    const no = { status: 422, body: { error: { code: "x", message: "Post cannot be boosted" } } };
    z.state.routes["POST /ad-accounts/ad1/boosts/validations"] = no;
    expect(await prepareBoost(input(t.id))).toEqual({ ok: false, error: "Zernio: Post cannot be boosted" });
    z.state.routes["POST /ad-accounts/ad1/boosts/validations"] = { body: { nodes: [] } };
    expect(await prepareBoost(input(t.id, { adAccountId: "other" }))).toMatchObject({ ok: false });
    expect(await prepareBoost(input(t.id, { budget: 0 }))).toMatchObject({ ok: false });
    const r = await prepareBoost(input(t.id));
    if (!r.ok) throw new Error(r.error);
    z.state.routes["POST /ad-accounts/ad1/boosts/validations"] = no;
    expect(await confirmBoost(r.id, boostHash((await getBoost(r.id))!), me)).toMatchObject({ ok: false });
    expect(start()).toHaveLength(0);
    expect((await getBoost(r.id))!.status).toBe("checked");
  });
  it("an unclear start is never repeated by itself", async () => {
    const b = await prepare();
    z.state.routes["POST /ad-accounts/ad1/boosts"] = { status: 502, body: {} };
    expect(await confirmBoost(b.id, boostHash(b), me)).toMatchObject({ ok: false, error: expect.stringContaining("Ads Manager") });
    await followBoosts();
    expect(await confirmBoost(b.id, boostHash(b), me)).toMatchObject({ ok: false });
    expect(start()).toHaveLength(1);
    expect((await getBoost(b.id))!.status).toBe("unconfirmed");
  });
  it.each([201, 408])("an unreadable %i is not a failure", async (status) => {
    const b = await prepare();
    z.state.routes["POST /ad-accounts/ad1/boosts"] = { status, body: {} };
    await confirmBoost(b.id, boostHash(b), me);
    expect((await getBoost(b.id))!.status).toBe("unconfirmed");
  });
  it("do not stay starting for ever", async () => {
    const b = await prepare();
    await confirmBoost(b.id, boostHash(b), me);
    await db.update(socialBoosts).set({ startedAt: new Date(Date.now() - 2 * 86_400_000) });
    await recoverBoosts();
    expect((await getBoost(b.id))!.status).toBe("unconfirmed");
  });
  it("are followed to the end, with what they cost, and can be stopped", async () => {
    const b = await prepare();
    await confirmBoost(b.id, boostHash(b), me);
    z.state.routes["GET /jobs/job1"] = { body: { status: "succeeded", result: { ads: [{ adId: "ad9", platformAdId: null }] } } };
    await followBoosts();
    expect((await getBoost(b.id))!).toMatchObject({ status: "running", adId: "ad9" });
    z.state.routes["GET /metrics/ads"] = page([{ status: "active", summary: { spend: 12.34, reach: 900 } }]);
    await followBoosts();
    expect((await getBoost(b.id))!).toMatchObject({ spentCents: 1234, results: { reach: 900 } });
    expect(await stopBoost(b.id, me)).toMatchObject({ ok: false });
    expect((await getBoost(b.id))!.status).toBe("running");
    z.state.routes["PATCH /ads/ad9"] = { body: {} };
    expect(await stopBoost(b.id, me)).toEqual({ ok: true });
    expect((await getBoost(b.id))!.status).toBe("stopped");
  });
  it("of an agent wait for the owner, and die with the key", async () => {
    const b = await prepare(key.key.id);
    expect(b.status).toBe("awaiting_approval");
    expect(start()).toHaveLength(0);
    expect(await confirmBoost(b.id, boostHash(b), me)).toEqual({ ok: true });
    expect(start()).toHaveLength(1);
    const c = await prepare(key.key.id).catch(async () => null);
    if (c) {
      expect(await dropBoost(c.id, "Too much", me)).toEqual({ ok: true });
      expect(await confirmBoost(c.id, boostHash(c), me)).toMatchObject({ ok: false });
    }
    const d = await prepare(key.key.id);
    await db.update(approvals).set({ status: "applying", createdAt: new Date(Date.now() - 3600_000) }).where(eq(approvals.subjectId, d.id));
    await recoverBoosts();
    expect((await openApproval("social_boost", d.id))!.status).toBe("pending");
    await revokeKey(key.key.id);
    expect((await getBoost(d.id))!.status).toBe("declined");
    expect(await confirmBoost(d.id, boostHash(d), me)).toMatchObject({ ok: false });
    expect(start()).toHaveLength(1);
  });
  it("through the tools: read, suggest, and never answer or spend", async () => {
    await pollInbox();
    const t = await publishedTarget();
    const c = await connect(key.secret);
    const inbox = (await call(c, "list_social_inbox", { kind: "message" })).data;
    expect((await call(c, "request_social_reply", { item_id: inbox[0].id, text: "Hello" })).data.status).toBe("awaiting_approval");
    expect((await call(c, "list_ad_accounts")).data).toEqual([{ id: "ad1", name: "Main", currency: "EUR" }]);
    const b = await call(c, "request_boost", { post_channel_id: t.id, ad_account_id: "ad1", budget: 20, days: 3, goal: "traffic", link_url: "https://shop.example", countries: ["IE"], payer: "Tea Shop Ltd" });
    expect(b.data.status).toBe("awaiting_approval");
    expect((await call(c, "get_social_report")).ok).toBe(true);
    await c.close();
    expect(posted("/messages")).toHaveLength(0);
    expect(start()).toHaveLength(0);
  });
});
