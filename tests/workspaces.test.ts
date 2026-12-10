import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { controlDb, db } from "@/db";
import { endPool } from "@/db/pools";
import { contacts, user, workspaceMembers } from "@/db/schema";
import { publicUrl, runInWorkspace, workspaceForHost, WorkspaceNotFound, type Workspace } from "@/lib/workspace/context";
import { checkCustomDomain, createWorkspace, databaseName, roleIn, setCustomDomain, workspacesFor } from "@/lib/workspace/service";
import { joinWithInvitation, signUpInvited } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { getBoss } from "@/lib/queue";
import { resetSiteLimits } from "@/lib/site/limit";
import { activity, findInvitation, invite, listMembers, removeMember } from "@/lib/team";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";

const made = new Set<string>();
const dbName = async () => (await db.execute<{ n: string }>(sql`select current_database() as n`)).rows[0]!.n;

async function owner() {
  await controlDb.insert(user).values({ id: "u-owner", name: "Owner", email: "owner@example.com", role: "owner" });
  return { id: "u-owner" };
}

async function make(slug: string, by: { id: string }): Promise<Workspace> {
  made.add(databaseName(slug));
  const r = await createWorkspace(by, { name: slug, slug });
  if (!("ok" in r)) throw new Error(r.error);
  return r.workspace;
}

beforeEach(async () => {
  await resetDb();
  resetSiteLimits();
});
afterAll(async () => {
  await resetDb();
  for (const d of made) {
    await endPool(d);
    await controlDb.execute(sql.raw(`drop database if exists "${d}" with (force)`));
  }
});

describe("workspaces", () => {
  it("makes a database of its own, and db follows the workspace it runs in", async () => {
    const tea = await make("tea-shop", await owner());
    expect(tea.database).toBe("inboxmill_ws_tea_shop");
    expect(await dbName()).toBe("inboxmill_test");
    expect(await runInWorkspace(tea, dbName)).toBe("inboxmill_ws_tea_shop");
  }, 60_000);

  it("keeps each workspace's data apart, transactions included", async () => {
    const tea = await make("tea-shop", await owner());
    await makeContact({ email: "home@example.com" });
    await runInWorkspace(tea, async () => {
      await db.transaction(async (tx) => {
        await tx.insert(contacts).values({ email: "tea@example.com" });
      });
      expect((await db.select({ e: contacts.email }).from(contacts)).map((r) => r.e)).toEqual(["tea@example.com"]);
    });
    expect((await db.select({ e: contacts.email }).from(contacts)).map((r) => r.e)).toEqual(["home@example.com"]);
  }, 60_000);

  it("refuses bad, reserved and taken addresses", async () => {
    const me = await owner();
    expect(await createWorkspace(me, { name: "x", slug: "ab" })).toEqual({ error: expect.stringMatching(/at least 3/) });
    expect(await createWorkspace(me, { name: "x", slug: "Tea Shop" })).toEqual({ error: expect.stringMatching(/lowercase/) });
    expect(await createWorkspace(me, { name: "x", slug: "admin" })).toEqual({ error: expect.stringMatching(/reserved/) });
    await make("tea-shop", me);
    expect(await createWorkspace(me, { name: "x", slug: "tea-shop" })).toEqual({ error: expect.stringMatching(/already has this address/) });
  }, 60_000);

  it("finds the workspace from the request host", async () => {
    const tea = await make("tea-shop", await owner());
    expect((await workspaceForHost("localhost:3999")).id).toBeNull();
    expect((await workspaceForHost("tea-shop.localhost:3999")).id).toBe(tea.id);
    await expect(workspaceForHost("nobody.localhost:3999")).rejects.toBeInstanceOf(WorkspaceNotFound);
    // A host that is neither (a health check by IP) keeps reaching the default workspace.
    expect((await workspaceForHost("10.0.0.7:3000")).id).toBeNull();
    expect(tea.baseUrl).toBe("http://tea-shop.localhost:3999");
    expect(await runInWorkspace(tea, () => publicUrl("/u/abc"))).toBe("http://tea-shop.localhost:3999/u/abc");
    expect(await publicUrl("/u/abc")).toBe("http://localhost:3999/u/abc");
  }, 60_000);

  it("switches to a custom domain only once its CNAME points here, and keeps the subdomain working", async () => {
    const tea = await make("tea-shop", await owner());
    expect(await setCustomDomain(tea.id!, "https://bad")).toEqual({ error: expect.stringMatching(/Enter a domain/) });
    expect(await setCustomDomain(tea.id!, "x.localhost")).toEqual({ error: expect.stringMatching(/Enter a domain|of your own/) });
    expect(await setCustomDomain(tea.id!, "Mail.TeaShop.com")).toEqual({ ok: true });
    // Not pointing here yet: the domain is refused, links keep the subdomain.
    await expect(workspaceForHost("mail.teashop.com")).rejects.toBeInstanceOf(WorkspaceNotFound);
    expect(await checkCustomDomain(tea.id!, async () => ["elsewhere.example.net"])).toMatchObject({ active: false });
    expect((await workspaceForHost("tea-shop.localhost:3999")).baseUrl).toBe("http://tea-shop.localhost:3999");

    expect(await checkCustomDomain(tea.id!, async () => ["localhost."])).toMatchObject({ active: true });
    const viaDomain = await workspaceForHost("mail.teashop.com");
    expect(viaDomain.id).toBe(tea.id);
    expect(viaDomain.baseUrl).toBe("http://mail.teashop.com");
    expect((await workspaceForHost("tea-shop.localhost:3999")).id).toBe(tea.id);
  }, 60_000);

  it("knows who belongs where", async () => {
    const me = await owner();
    await controlDb.insert(user).values({ id: "u-ed", name: "Ed", email: "ed@example.com", role: "editor" });
    const tea = await make("tea-shop", me);
    expect(await roleIn(tea, me.id)).toBe("owner");
    expect(await roleIn(tea, "u-ed")).toBeNull();
    expect(await roleIn({ ...tea, id: null }, "u-ed")).toBe("editor");
    expect((await workspacesFor(me.id)).map((m) => [m.workspace.slug, m.role])).toEqual([[null, "owner"], ["tea-shop", "owner"]]);
    expect((await workspacesFor("u-ed")).map((m) => m.workspace.slug)).toEqual([null]);
  }, 60_000);

  it("invites to one workspace only: a new person gets no place in the main one", async () => {
    const me = await owner();
    const tea = await make("tea-shop", me);
    const r = await runInWorkspace(tea, () => invite({ id: me.id, role: "owner" }, { email: "new@example.com", role: "editor" }));
    if (!("ok" in r)) throw new Error(r.error);
    expect(r.link).toMatch(/^http:\/\/tea-shop\.localhost:3999\/invite\//);
    const token = r.link.split("/").pop()!;
    // The link only works at the workspace's own address.
    expect(await findInvitation(token)).toBeNull();
    const inv = await runInWorkspace(tea, () => findInvitation(token));
    expect(inv).toMatchObject({ email: "new@example.com", role: "editor", hasAccount: false });
    const made = await runInWorkspace(tea, () => signUpInvited(inv!.id, { name: "New", email: "new@example.com", password: "a-long-password" }));
    expect(await roleIn(tea, made.user.id)).toBe("editor");
    expect(await roleIn({ ...tea, id: null }, made.user.id)).toBeNull();
    expect((await runInWorkspace(tea, listMembers)).map((m) => [m.email, m.role])).toEqual([["owner@example.com", "owner"], ["new@example.com", "editor"]]);
    expect((await listMembers()).map((m) => m.email)).toEqual(["owner@example.com"]);
  }, 60_000);

  it("lets someone with an account join while signed in as the invited address, and only them", async () => {
    const me = await owner();
    await controlDb.insert(user).values({ id: "u-ed", name: "Ed", email: "ed@example.com", role: "editor" });
    const tea = await make("tea-shop", me);
    const r = await runInWorkspace(tea, () => invite({ id: me.id, role: "owner" }, { email: "ed@example.com", role: "viewer" }));
    if (!("ok" in r)) throw new Error(r.error);
    const inv = await runInWorkspace(tea, () => findInvitation(r.link.split("/").pop()!));
    expect(inv?.hasAccount).toBe(true);
    expect(await joinWithInvitation(inv!.id, { id: me.id, email: "owner@example.com" })).toBe(false);
    expect(await joinWithInvitation(inv!.id, { id: "u-ed", email: "ed@example.com" })).toBe(true);
    expect(await roleIn(tea, "u-ed")).toBe("viewer");
    expect(await roleIn({ ...tea, id: null }, "u-ed")).toBe("editor");
    // Already in: a second invitation is refused.
    expect(await runInWorkspace(tea, () => invite({ id: me.id, role: "owner" }, { email: "ed@example.com", role: "viewer" }))).toEqual({ error: expect.stringMatching(/already in this workspace/) });
  }, 60_000);

  it("removing someone from a workspace keeps their account while they belong elsewhere", async () => {
    const me = await owner();
    await controlDb.insert(user).values([
      { id: "u-ed", name: "Ed", email: "ed@example.com", role: "editor" },
      { id: "u-only", name: "Only", email: "only@example.com", role: "none" },
    ]);
    const tea = await make("tea-shop", me);
    await controlDb.insert(workspaceMembers).values([
      { workspaceId: tea.id!, userId: "u-ed", role: "editor" },
      { workspaceId: tea.id!, userId: "u-only", role: "viewer" },
    ]);
    const by = { id: me.id, role: "owner" as const };
    expect(await runInWorkspace(tea, () => removeMember(by, "u-ed"))).toEqual({ ok: true });
    expect(await roleIn(tea, "u-ed")).toBeNull();
    expect((await controlDb.select().from(user).where(sql`id = 'u-ed'`)).length).toBe(1);
    expect(await runInWorkspace(tea, () => removeMember(by, "u-only"))).toEqual({ ok: true });
    expect((await controlDb.select().from(user).where(sql`id = 'u-only'`)).length).toBe(0);
    expect(await runInWorkspace(tea, () => removeMember(by, me.id))).toEqual({ error: expect.any(String) });
  }, 60_000);

  it("names people in a workspace's activity, though they live in the control database", async () => {
    const me = await owner();
    const tea = await make("tea-shop", me);
    await runInWorkspace(tea, () => recordAudit({ kind: "user", id: me.id }, "test.done", "x", "Did a thing"));
    expect((await runInWorkspace(tea, () => activity(5))).map((a) => [a.who, a.summary])).toContainEqual(["Owner", "Did a thing"]);
    expect((await activity(5)).map((a) => a.summary)).not.toContain("Did a thing");
  }, 60_000);

  it("queues a workspace's jobs in its own database", async () => {
    const tea = await make("tea-shop", await owner());
    const boss = await runInWorkspace(tea, getBoss);
    expect(boss).not.toBe(await getBoss());
    await boss.send("import.contacts", { probe: "tea" });
    const n = async () => Number((await db.execute<{ n: string }>(sql`select count(*) as n from pgboss.job where data->>'probe' = 'tea'`)).rows[0]!.n);
    expect(await runInWorkspace(tea, n)).toBe(1);
    expect(await n()).toBe(0);
  }, 60_000);
});
