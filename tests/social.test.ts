import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { approvals, media, socialPosts, socialPostTargets } from "@/db/schema";
import { fingerprint, openApproval } from "@/lib/approvals";
import { getConnection, saveConnection } from "@/lib/connectors/store";
import { deleteMedia } from "@/lib/media/service";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { currentProfile, finishConnect, listAccounts, pendingConnect, setHidden, startConnect, syncAccounts } from "@/lib/social/accounts";
import { countChars, problems } from "@/lib/social/platforms";
import { approvePost, createPost, declinePost, getPost, recoverApprovals, requestPost, retryTarget, schedulePost, snapshot, unschedulePost, updatePost, withdrawPost } from "@/lib/social/posts";
import { publishRound, requestFor, workWaiting } from "@/lib/social/publish";
import { resetDb } from "./helpers/db";
import { call, connect } from "./helpers/mcp";
import { startFakeZernio, zAccount, ZERNIO_KEY } from "./helpers/zernio";

const me = { kind: "user" as const, id: "owner" };
let z: Awaited<ReturnType<typeof startFakeZernio>>;
beforeEach(async () => {
  await resetDb();
  z = await startFakeZernio();
  await saveConnection({ kind: "social", connector: "zernio", config: {}, secret: ZERNIO_KEY });
  z.state.accounts = [zAccount("a-x", "twitter"), zAccount("a-fb", "facebook")];
  await syncAccounts();
});
afterEach(() => z.stop());

const ids = async () => Object.fromEntries((await listAccounts()).map((a) => [a.platform, a.id])) as Record<string, string>;
const draft = async (over: object = {}) => {
  const a = await ids();
  return createPost({ text: "Hello", targets: [{ accountId: a.twitter }, { accountId: a.facebook }], ...over });
};
const sent = () => z.requests.filter((r) => r.method === "POST" && r.path === "/posts");
const later = (min: number) => new Date(Date.now() + min * 60_000);
const byPlatform = async (id: string) => Object.fromEntries((await getPost(id))!.targets.map((t) => [t.account.platform, t]));

describe("channels", () => {
  it("come from one profile, follow Zernio, and can be hidden without leaving Zernio", async () => {
    z.state.accounts = [zAccount("a-x", "twitter", { status: "disconnected" }), zAccount("other", "facebook", { profileId: "p2" }), zAccount("sl", "slack")];
    expect(await syncAccounts()).toEqual({ ok: true, count: 1 });
    const [x, ...rest] = await listAccounts();
    expect(rest).toEqual([]);
    expect(x).toMatchObject({ platform: "twitter", status: "reconnect", handle: "twitteruser" });
    await setHidden(x.id, true);
    await syncAccounts();
    expect(await listAccounts()).toEqual([]);
    expect(z.requests.some((r) => r.method === "DELETE")).toBe(false);
  });
  it("picks a profile afresh when the saved one is gone", async () => {
    const c = (await getConnection("social"))!;
    expect(c.state.profileId).toBe("p1");
    z.state.profiles = [{ id: "p9", name: "New", isDefault: true }];
    z.state.accounts = [zAccount("n", "linkedin", { profileId: "p9" })];
    z.state.next = { status: 404, body: { error: { code: "profile_not_found", message: "Gone" } } };
    expect(await syncAccounts()).toEqual({ ok: true, count: 1 });
    expect(await currentProfile()).toBe("p9");
  });
  it("sends the owner to the network's login, and lets them choose a page after it", async () => {
    expect(await startConnect("facebook")).toEqual({ ok: true, url: "https://network.example/login" });
    expect(z.requests.at(-1)!.body).toMatchObject({ platform: "facebook", profileId: "p1", redirectUrl: expect.stringContaining("/social/connected") });
    z.state.connection = { ...z.state.connection, status: "awaiting_selection", options: [{ id: "pg", name: "My page", kind: "page", detail: null }] };
    expect((await pendingConnect())!.options).toHaveLength(1);
    z.state.accounts.push(zAccount("a-li", "linkedin"));
    expect(await finishConnect(["pg"])).toEqual({ ok: true });
    expect((await ids()).linkedin).toBeTruthy();
  });
  it("never sends the owner to an address that is not a web page", async () => {
    z.state.connection = { status: "awaiting_authorization", authUrl: "javascript:alert(1)" };
    expect(await startConnect("facebook")).toMatchObject({ ok: false });
    expect(await startConnect("bluesky", { identifier: "me" })).toMatchObject({ ok: false });
  });
  it("says so when the key stops working", async () => {
    z.state.next = { status: 401, body: {} };
    expect(await syncAccounts()).toMatchObject({ ok: false, error: expect.stringContaining("refused") });
    expect((await getConnection("social"))!.lastError).toContain("refused");
    await syncAccounts();
    expect((await getConnection("social"))!.lastError).toBeNull();
  });
});

describe("what a network accepts", () => {
  const d = (over: object) => problems({ text: "Hi", link: "", options: {}, media: [], targets: [{ platform: "twitter" }], ...over });
  it("counts like X does", () => {
    expect(countChars("twitter", "a https://example.com/a-very-long-address-that-is-long b")).toBe(4 + 23);
    expect(countChars("twitter", "👍")).toBe(2);
    expect(countChars("bluesky", "👨‍👩‍👧")).toBe(1);
  });
  it("names each thing that stops a post", () => {
    expect(d({})).toEqual([]);
    expect(d({ targets: [] })).toHaveLength(1);
    expect(d({ text: "x".repeat(281) })).toEqual(["X: the text is 1 characters too long."]);
    expect(d({ text: "x".repeat(270), link: "https://example.com" })).toHaveLength(1);
    expect(d({ link: "javascript:x" })).toHaveLength(1);
    expect(d({ targets: [{ platform: "instagram" }] })).toEqual(["Instagram: add a picture or video."]);
    expect(d({ targets: [{ platform: "youtube" }], media: [{ kind: "image" }], options: { title: "T" } })).toEqual(["YouTube: only a video can be posted."]);
    expect(d({ media: [{ kind: "document" }] })).toEqual(["X: a PDF cannot be posted."]);
    expect(d({ targets: [{ platform: "reddit" }] })).toHaveLength(1);
  });
});

describe("publishing", () => {
  it("posts once to each channel and keeps the link", async () => {
    const a = await ids();
    const p = await createPost({ text: "Hello", link: "https://shop.example/x", options: { firstComment: "First!" }, targets: [{ accountId: a.twitter, textOverride: "Short" }, { accountId: a.facebook }] });
    expect(await schedulePost(p.id, null)).toEqual({ ok: true });
    await publishRound();
    expect((await getPost(p.id))!.status).toBe("published");
    const bodies = sent().map((r) => r.body);
    expect(bodies).toHaveLength(2);
    expect(bodies).toContainEqual({ content: "Short\n\nhttps://shop.example/x", publishNow: true, platforms: [{ platform: "twitter", accountId: "a-x" }] });
    expect(bodies).toContainEqual({ content: "Hello\n\nhttps://shop.example/x", publishNow: true, platforms: [{ platform: "facebook", accountId: "a-fb", platformOptions: { firstComment: "First!" } }] });
    expect((await byPlatform(p.id)).twitter).toMatchObject({ status: "published", url: "https://example.com/post/1" });
    await publishRound();
    expect(sent()).toHaveLength(2);
  });
  it("waits for its time, and can be taken back until then", async () => {
    const p = await draft();
    await schedulePost(p.id, later(30));
    await publishRound();
    expect(await workWaiting()).toBe(false);
    expect(sent()).toHaveLength(0);
    expect(await unschedulePost(p.id)).toEqual({ ok: true });
    await publishRound(later(60));
    expect(sent()).toHaveLength(0);
    await schedulePost(p.id, later(30));
    expect(await workWaiting(later(31))).toBe(true);
    await publishRound(later(31));
    expect(sent()).toHaveLength(2);
    expect(await unschedulePost(p.id)).toMatchObject({ ok: false });
  });
  it("posts once when two rounds run at the same time", async () => {
    const p = await draft();
    await schedulePost(p.id, null);
    await Promise.all([publishRound(), publishRound()]);
    expect(sent()).toHaveLength(2);
  });
  it("one refused channel does not stop the other, and can be tried again alone", async () => {
    z.state.refuse["a-x"] = { status: 400, body: { error: { code: "invalid_field_value", message: "Bad text" } } };
    const p = await draft();
    await schedulePost(p.id, null);
    await publishRound();
    expect((await getPost(p.id))!.status).toBe("partial");
    const before = (await byPlatform(p.id)).twitter;
    expect(before).toMatchObject({ status: "failed", error: "Zernio: Bad text" });
    expect(await retryTarget((await byPlatform(p.id)).facebook.id)).toMatchObject({ ok: false });
    expect(await retryTarget(before.id)).toEqual({ ok: true });
    await publishRound();
    expect((await getPost(p.id))!.status).toBe("published");
    expect(sent()).toHaveLength(3);
    expect(sent()[2].headers["idempotency-key"]).not.toBe(before.idempotencyKey);
  });
  it("repeats with the same key after a lost answer, so nothing is posted twice", async () => {
    z.state.refuse["a-x"] = { status: 503, body: {} };
    const p = await draft();
    await schedulePost(p.id, null);
    await publishRound();
    expect((await getPost(p.id))!.status).toBe("publishing");
    expect((await byPlatform(p.id)).twitter.status).toBe("waiting");
    await publishRound();
    expect(sent()).toHaveLength(2);
    await publishRound(later(5));
    expect((await getPost(p.id))!.status).toBe("published");
    const keys = sent().filter((r) => r.body.platforms[0].accountId === "a-x").map((r) => r.headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });
  it("never calls a post failed once it may be out, and repeats it word for word", async () => {
    const a = await ids();
    const p = await createPost({ text: "Hello", targets: [{ accountId: a.twitter }] });
    z.state.refuse["a-x"] = { status: 502, body: {} };
    await schedulePost(p.id, null);
    await publishRound();
    await db.update(socialPosts).set({ text: "Changed" });
    z.state.refuse["a-x"] = { status: 402, body: { error: { code: "payment_required", message: "Plan limit" } } };
    await publishRound(later(30));
    expect((await byPlatform(p.id)).twitter).toMatchObject({ status: "unconfirmed" });
    expect(sent()[1].body).toEqual(sent()[0].body);
    // The owner looked and tries again: a fresh request, and a plain refusal is a failure.
    z.state.refuse["a-x"] = { status: 402, body: { error: { code: "payment_required", message: "Plan limit" } } };
    await retryTarget((await byPlatform(p.id)).twitter.id);
    await publishRound(later(31));
    expect((await byPlatform(p.id)).twitter.status).toBe("failed");
    expect(sent()[2].body.content).toBe("Changed");
  });
  it("a crash while handing over counts as maybe out", async () => {
    const a = await ids();
    const p = await createPost({ text: "Hello", targets: [{ accountId: a.twitter }] });
    await schedulePost(p.id, null);
    await db.update(socialPosts).set({ status: "publishing" });
    await db.update(socialPostTargets).set({ status: "handing", handedAt: later(-10), firstTriedAt: later(-10), attempts: 1 });
    z.state.refuse["a-x"] = { status: 400, body: { error: { code: "x", message: "No" } } };
    await publishRound();
    expect((await byPlatform(p.id)).twitter.status).toBe("unconfirmed");
  });
  it("posts only the version the owner saved", async () => {
    const p = await draft();
    const saved = new Date();
    await updatePost(p.id, { text: "Owner's words", targets: [] }, saved);
    const a = await ids();
    await new Promise((r) => setTimeout(r, 5));
    await updatePost(p.id, { text: "Slipped in", targets: [{ accountId: a.twitter }] });
    expect(await schedulePost(p.id, null, saved)).toMatchObject({ ok: false });
    expect((await getPost(p.id))!.status).toBe("draft");
  });
  it("picks up after a crash, but not when Zernio has forgotten the key", async () => {
    const p = await draft();
    await schedulePost(p.id, null);
    await publishRound();
    const { twitter, facebook } = await byPlatform(p.id);
    const crash = (id: string, first: Date) => db.update(socialPostTargets).set({ status: "handing", handedAt: later(-10), firstTriedAt: first }).where(eq(socialPostTargets.id, id));
    await crash(twitter.id, later(-10));
    await crash(facebook.id, later(-24 * 60));
    await db.update(socialPosts).set({ status: "publishing" }).where(eq(socialPosts.id, p.id));
    await publishRound();
    const now = await byPlatform(p.id);
    expect(now.twitter.status).toBe("published");
    expect(z.state.posts).toHaveLength(2);
    expect(now.facebook).toMatchObject({ status: "unconfirmed" });
    expect(sent()).toHaveLength(3);
  });
  it("follows a slow post, and marks a channel whose login ran out", async () => {
    z.state.leg = { status: "processing" };
    const p = await draft();
    await schedulePost(p.id, null);
    await publishRound();
    expect((await getPost(p.id))!.status).toBe("publishing");
    for (const x of z.state.posts) x.leg = { status: "failed", error: { message: "token", category: "auth_expired" } };
    await publishRound();
    expect((await getPost(p.id))!.status).toBe("failed");
    expect((await listAccounts()).every((a) => a.status === "reconnect")).toBe(true);
    expect(await schedulePost((await draft()).id, null)).toMatchObject({ ok: false, error: expect.stringContaining("new login") });
  });
  it("asks about every slow post in turn, not only the oldest fifty", async () => {
    z.state.leg = { status: "processing" };
    const posts = [];
    for (let i = 0; i < 30; i++) posts.push(await draft({ text: `Post ${i}` }));
    for (const p of posts) await schedulePost(p.id, null);
    const asked = () => new Set(z.requests.filter((r) => r.method === "GET" && r.path.startsWith("/posts/")).map((r) => r.path));
    await publishRound(later(1));
    expect(asked().size).toBe(50);
    await publishRound(later(2));
    expect(asked().size).toBe(60);
  });
  it("does not change what is already on its way", async () => {
    const p = await draft();
    await schedulePost(p.id, later(30));
    await expect(updatePost(p.id, { text: "Other" })).rejects.toThrow("Only a draft");
  });
  it("keeps files a waiting post needs", async () => {
    const [m] = await db.insert(media).values({ kind: "image", filename: "a.png", mime: "image/png", size: 5, storageKey: "none.png" }).returning();
    const p = await draft({ mediaIds: [m.id] });
    expect(await deleteMedia(m.id)).toMatchObject({ ok: false });
    expect(requestFor(p, p.targets[0], "http://localhost:3999").mediaItems).toEqual([expect.objectContaining({ type: "image", url: expect.stringContaining(`/m/${m.id}/a.png`) })]);
  });
});

describe("posts an agent wrote", () => {
  let key: Awaited<ReturnType<typeof createKey>>;
  beforeEach(async () => void (key = await createKey({ name: "Janus", access: "prepare" })));
  const ask = async () => {
    const p = await draft();
    expect(await requestPost(p.id, key.key.id, "Please")).toEqual({ ok: true });
    return p;
  };
  const hash = async (id: string) => fingerprint(snapshot((await getPost(id))!));

  it("go out only after the owner approves what they saw", async () => {
    const p = await ask();
    await publishRound(later(60));
    expect(sent()).toHaveLength(0);
    await expect(updatePost(p.id, { text: "Sneaky" })).rejects.toThrow();
    expect(await approvePost(p.id, "something else", me)).toMatchObject({ ok: false });
    const seen = await hash(p.id);
    await db.update(socialPosts).set({ text: "Sneaky" }).where(eq(socialPosts.id, p.id));
    expect(await approvePost(p.id, seen, me)).toMatchObject({ ok: false });
    await db.update(socialPosts).set({ text: "Hello" }).where(eq(socialPosts.id, p.id));
    const rs = await Promise.all([approvePost(p.id, seen, me), approvePost(p.id, seen, me)]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    await publishRound();
    expect(sent()).toHaveLength(2);
  });
  it("become drafts again when declined, withdrawn, or when the key is revoked", async () => {
    const p = await ask();
    expect(await declinePost(p.id, "Too loud", me)).toEqual({ ok: true });
    expect(await getPost(p.id)).toMatchObject({ status: "draft", declineReason: "Too loud" });
    await requestPost(p.id, key.key.id);
    const other = await createKey({ name: "Other", access: "prepare" });
    expect(await withdrawPost(p.id, other.key.id)).toMatchObject({ ok: false });
    expect(await withdrawPost(p.id, key.key.id)).toEqual({ ok: true });
    await requestPost(p.id, key.key.id);
    await revokeKey(key.key.id);
    expect((await getPost(p.id))!.status).toBe("draft");
    expect(await openApproval("social_post", p.id)).toBeNull();
    expect(await requestPost(p.id, key.key.id)).toMatchObject({ ok: false });
  });
  it("a crash while approving leaves neither a stuck request nor a second post", async () => {
    const p = await ask();
    await db.update(approvals).set({ status: "applying" });
    await recoverApprovals();
    expect((await openApproval("social_post", p.id))!.status).toBe("pending");
    await db.update(approvals).set({ status: "applying" });
    await db.update(socialPosts).set({ status: "scheduled", scheduledAt: later(5) });
    await recoverApprovals();
    expect((await db.select().from(approvals))[0].status).toBe("approved");
  });
  it("through the tools: write, ask, and never post", async () => {
    const c = await connect(key.secret);
    const channels = (await call(c, "list_social_channels")).data;
    expect(channels).toHaveLength(2);
    const bad = await call(c, "create_social_post", { text: "x".repeat(300), channels: [{ channel_id: channels.find((x: any) => x.platform === "twitter").channel_id }] });
    expect(bad.data.problems).toHaveLength(1);
    expect((await call(c, "request_social_post", { post_id: bad.data.id })).ok).toBe(false);
    const fixed = await call(c, "update_social_post", { post_id: bad.data.id, text: "Short", channels: [{ channel_id: channels[0].channel_id }], scheduled_at: "2030-01-01T10:00:00+01:00" });
    expect(fixed.data).toMatchObject({ text: "Short", problems: [], scheduled_at: "2030-01-01T09:00:00.000Z" });
    expect((await call(c, "request_social_post", { post_id: bad.data.id, note: "Ok?" })).data.status).toBe("awaiting_approval");
    await publishRound(new Date("2031-01-01"));
    expect(sent()).toHaveLength(0);
    const own = await draft();
    expect((await call(c, "update_social_post", { post_id: own.id, text: "Mine", channels: [{ channel_id: channels[0].channel_id }] })).text).toContain("you wrote");
    expect((await call(c, "withdraw_social_post", { post_id: bad.data.id })).data.status).toBe("draft");
    await c.close();
    const reader = await connect((await createKey({ name: "R", access: "read" })).secret);
    expect((await call(reader, "create_social_post", { text: "x", channels: [{ channel_id: channels[0].channel_id }] })).ok).toBe(false);
    await reader.close();
  });
});
