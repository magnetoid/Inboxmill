import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, invitations, session, user } from "@/db/schema";
import { createOwner, getAuth, INVITATION_GONE, INVITE_ONLY, signIn, signUpInvited } from "@/lib/auth";
import { saveProvider } from "@/lib/providers";
import { can } from "@/lib/roles";
import { activity, findInvitation, invite, listInvitations, listMembers, removeMember, revokeInvitation, setRole } from "@/lib/team";
import { resetDb } from "./helpers/db";
import { resetSiteLimits } from "@/lib/site/limit";
import { startFakeSmtp } from "./helpers/smtp";

beforeEach(async () => {
  await resetDb();
  // Sign-ins from tests share one address and one limit across files.
  resetSiteLimits();
});

const PW = "correct horse battery";
async function owner() {
  await createOwner({ name: "Olga Owner", email: "owner@example.com", password: PW });
  const [o] = await db.select().from(user);
  return { id: o.id, role: "owner" as const };
}
const tokenOf = (link: string) => link.split("/invite/")[1];

async function join(email: string, role: string, by: { id: string; role: "owner" | "admin" }) {
  const r = await invite(by, { email, role });
  if (!("ok" in r)) throw new Error(r.error);
  const inv = await findInvitation(tokenOf(r.link));
  await signUpInvited(inv!.id, { name: email.split("@")[0], email, password: PW });
  const [u] = await db.select().from(user).where(eq(user.email, email));
  return { id: u.id, role: u.role };
}

describe("roles", () => {
  it("give each role its permissions", () => {
    expect(["view", "edit", "send", "manage"].map((p) => can("owner", p as never))).toEqual([true, true, true, true]);
    expect(["view", "edit", "send", "manage"].map((p) => can("admin", p as never))).toEqual([true, true, true, true]);
    expect(["view", "edit", "send", "manage"].map((p) => can("editor", p as never))).toEqual([true, true, false, false]);
    expect(["view", "edit", "send", "manage"].map((p) => can("viewer", p as never))).toEqual([true, false, false, false]);
    expect(can("someone", "view")).toBe(false);
    expect(can(null, "view")).toBe(false);
  });
});

describe("making accounts", () => {
  it("setup makes the owner", async () => {
    await owner();
    expect((await listMembers()).map((m) => m.role)).toEqual(["owner"]);
  });

  it("a sign-up request on its own is refused, before and after setup", async () => {
    await expect(getAuth().api.signUpEmail({ body: { name: "X", email: "x@example.com", password: PW } })).rejects.toThrow(INVITE_ONLY);
    await owner();
    await expect(getAuth().api.signUpEmail({ body: { name: "X", email: "x@example.com", password: PW } })).rejects.toThrow(INVITE_ONLY);
    expect(await listMembers()).toHaveLength(1);
  });

  it("an invitation makes one account, for its own address, with its role", async () => {
    const o = await owner();
    const r = await invite(o, { email: "Ed@Example.com", role: "editor" });
    expect(r).toMatchObject({ ok: true, emailed: false });
    if (!("ok" in r)) return;
    expect(r.link).toMatch(/\/invite\/[\w-]{40,}$/);
    // Only the hash is kept.
    expect(JSON.stringify(await db.select().from(invitations))).not.toContain(tokenOf(r.link));

    const inv = await findInvitation(tokenOf(r.link));
    expect(inv).toMatchObject({ email: "ed@example.com", role: "editor" });
    await expect(signUpInvited(inv!.id, { name: "Mallory", email: "mallory@example.com", password: PW })).rejects.toThrow(INVITATION_GONE);
    await signUpInvited(inv!.id, { name: "Ed", email: "ed@example.com", password: PW });
    expect((await listMembers()).map((m) => [m.email, m.role])).toEqual([["owner@example.com", "owner"], ["ed@example.com", "editor"]]);
    expect(await findInvitation(tokenOf(r.link))).toBeNull();
    expect(await listInvitations()).toEqual([]);
    expect(await signIn("ed@example.com", PW, new Headers())).toEqual({ ok: true });
  });

  it("a withdrawn, replaced or expired invitation does not work", async () => {
    const o = await owner();
    const a = await invite(o, { email: "a@example.com", role: "viewer" });
    const b = await invite(o, { email: "a@example.com", role: "admin" });
    if (!("ok" in a) || !("ok" in b)) throw new Error("invite failed");
    expect(await findInvitation(tokenOf(a.link))).toBeNull();
    expect((await listInvitations()).map((i) => i.role)).toEqual(["admin"]);

    const inv = await findInvitation(tokenOf(b.link));
    await revokeInvitation(o, inv!.id);
    await expect(signUpInvited(inv!.id, { name: "A", email: "a@example.com", password: PW })).rejects.toThrow(INVITATION_GONE);

    const c = await invite(o, { email: "c@example.com", role: "viewer" });
    if (!("ok" in c)) throw new Error("invite failed");
    const cInv = await findInvitation(tokenOf(c.link));
    await db.update(invitations).set({ expiresAt: sql`now() - interval '1 minute'` }).where(eq(invitations.id, cInv!.id));
    expect(await findInvitation(tokenOf(c.link))).toBeNull();
    await expect(signUpInvited(cInv!.id, { name: "C", email: "c@example.com", password: PW })).rejects.toThrow(INVITATION_GONE);
    expect(await listMembers()).toHaveLength(1);
  });

  it("refuses an invitation for someone who already has an account, and a bad role", async () => {
    const o = await owner();
    expect(await invite(o, { email: "owner@example.com", role: "viewer" })).toEqual({ error: "This person is already in this workspace." });
    expect(await invite(o, { email: "x@example.com", role: "owner" })).toEqual({ error: "Choose a role." });
    expect(await invite(o, { email: "not an address", role: "viewer" })).toEqual({ error: "Enter a valid email address." });
  });

  it("there is never a second owner", async () => {
    const o = await owner();
    await join("v@example.com", "viewer", o);
    await expect(db.update(user).set({ role: "owner" }).where(eq(user.email, "v@example.com"))).rejects.toThrow();
  });

  it("emails the link when a mail provider is connected", async () => {
    const smtp = await startFakeSmtp({});
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const o = await owner();
      const r = await invite(o, { email: "new@example.com", role: "editor" });
      expect(r).toMatchObject({ ok: true, emailed: true });
      if (!("ok" in r)) return;
      expect(smtp.messages).toHaveLength(1);
      expect(smtp.messages[0]).toMatchObject({ to: "new@example.com", subject: "You are invited to Inboxmill" });
      expect(smtp.messages[0].html).toContain(r.link);
    } finally {
      await smtp.stop();
    }
  });
});

describe("changing the team", () => {
  it("an admin changes and removes others, never the owner or themselves", async () => {
    const o = await owner();
    const admin = await join("ad@example.com", "admin", o);
    const ed = await join("ed@example.com", "editor", o);
    const by = { id: admin.id, role: "admin" as const };

    expect(await setRole(by, o.id, "viewer")).toEqual({ error: "Nobody can change or remove the owner." });
    expect(await removeMember(by, o.id)).toEqual({ error: "Nobody can change or remove the owner." });
    expect(await setRole(by, admin.id, "viewer")).toEqual({ error: "You cannot change your own account here." });
    expect(await setRole(by, ed.id, "owner")).toEqual({ error: "Choose admin, editor or viewer." });

    expect(await setRole(by, ed.id, "viewer")).toEqual({ ok: true });
    expect((await listMembers()).find((m) => m.id === ed.id)?.role).toBe("viewer");

    await signIn("ed@example.com", PW, new Headers());
    expect((await db.select().from(session).where(eq(session.userId, ed.id))).length).toBeGreaterThan(0);
    expect(await removeMember(by, ed.id)).toEqual({ ok: true });
    expect((await listMembers()).map((m) => m.email)).toEqual(["owner@example.com", "ad@example.com"]);
    expect(await db.select().from(session).where(eq(session.userId, ed.id))).toEqual([]);
  });

  it("the activity log names who did what", async () => {
    const o = await owner();
    await join("ed@example.com", "editor", o);
    await db.insert(auditLog).values({ actorKind: "system", action: "x.y", summary: "Something on its own" });
    const rows = await activity();
    expect(rows.map((r) => [r.who, r.action])).toEqual([
      ["Inboxmill", "x.y"],
      ["Olga Owner", "member.invited"],
    ]);
    expect(rows[1].summary).toBe("Invited ed@example.com as Editor");
  });
});

describe("a forgotten password", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  afterAll(async () => smtp?.stop());

  it("is reset by a link sent through the mail provider, and other sessions end", async () => {
    smtp = await startFakeSmtp({});
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await owner();
    await signIn("owner@example.com", PW, new Headers());

    await getAuth().api.requestPasswordReset({ body: { email: "owner@example.com", redirectTo: "/reset-password" } });
    // An unknown address gets the same answer and no email.
    await getAuth().api.requestPasswordReset({ body: { email: "nobody@example.com", redirectTo: "/reset-password" } });
    // The email goes out in the background, so the answer takes as long for every address.
    await expect.poll(() => smtp.messages.map((m) => m.to)).toEqual(["owner@example.com"]);
    await new Promise((r) => setTimeout(r, 300));
    expect(smtp.messages).toHaveLength(1);
    const url = smtp.messages[0].html.match(/href="([^"]+)"/)![1];
    const token = new URL(url).pathname.split("/").pop()!;

    await getAuth().api.resetPassword({ body: { token, newPassword: "a brand new password" } });
    expect(await db.select().from(session)).toEqual([]);
    expect(await signIn("owner@example.com", PW, new Headers())).toEqual({ error: "Email or password is wrong." });
    expect(await signIn("owner@example.com", "a brand new password", new Headers())).toEqual({ ok: true });
    expect((await activity()).map((r) => r.action)).toContain("password.reset");
    await expect(getAuth().api.resetPassword({ body: { token, newPassword: "yet another password" } })).rejects.toThrow();
  });
});

describe("a password set on the server", () => {
  it("replaces the old one and signs the person out", async () => {
    const { setPasswordByEmail } = await import("@/lib/password");
    await owner();
    await signIn("owner@example.com", PW, new Headers());
    expect(await setPasswordByEmail("nobody@example.com", "a long enough one")).toEqual({ error: "No account uses this email." });
    expect(await setPasswordByEmail("owner@example.com", "short")).toEqual({ error: "Use a password of at least 10 characters." });
    expect(await setPasswordByEmail(" Owner@Example.com ", "set on the server")).toEqual({ ok: true, name: "Olga Owner" });
    expect(await db.select().from(session)).toEqual([]);
    expect(await signIn("owner@example.com", PW, new Headers())).toEqual({ error: "Email or password is wrong." });
    expect(await signIn("owner@example.com", "set on the server", new Headers())).toEqual({ ok: true });
  });
});

describe("after review", () => {
  it("a removed or demoted admin's open invitations stop working", async () => {
    const o = await owner();
    const admin = await join("ad@example.com", "admin", o);
    const by = { id: admin.id, role: "admin" as const };
    const a = await invite(by, { email: "alt1@example.com", role: "admin" });
    const b = await invite(by, { email: "alt2@example.com", role: "admin" });
    if (!("ok" in a) || !("ok" in b)) throw new Error("invite failed");
    const ia = await findInvitation(tokenOf(a.link));

    // Demoted: their invitations are withdrawn.
    expect(await setRole(o, admin.id, "editor")).toEqual({ ok: true });
    expect(await findInvitation(tokenOf(a.link))).toBeNull();
    await expect(signUpInvited(ia!.id, { name: "Alt", email: "alt1@example.com", password: PW })).rejects.toThrow(INVITATION_GONE);

    // Made admin again and invites; then removed: withdrawn too.
    expect(await setRole(o, admin.id, "admin")).toEqual({ ok: true });
    const c = await invite(by, { email: "alt3@example.com", role: "viewer" });
    if (!("ok" in c)) throw new Error("invite failed");
    expect(await removeMember(o, admin.id)).toEqual({ ok: true });
    expect(await findInvitation(tokenOf(c.link))).toBeNull();
    expect((await listMembers()).map((m) => m.email)).toEqual(["owner@example.com"]);
  });

  it("an invitation whose maker may no longer manage the team does not work", async () => {
    const o = await owner();
    const admin = await join("ad@example.com", "admin", o);
    const r = await invite({ id: admin.id, role: "admin" }, { email: "alt@example.com", role: "admin" });
    if (!("ok" in r)) throw new Error("invite failed");
    // Changed behind the app's back, so the withdrawal above did not run.
    await db.update(user).set({ role: "viewer" }).where(eq(user.id, admin.id));
    expect(await findInvitation(tokenOf(r.link))).toBeNull();
  });

  it("only an owner counts as set up; a leftover account without one does not block setup", async () => {
    const { ownerExists } = await import("@/lib/auth");
    await db.insert(user).values({ id: "stray", name: "Stray", email: "stray@example.com" });
    expect(await ownerExists()).toBe(false);
    await createOwner({ name: "Olga Owner", email: "owner@example.com", password: PW });
    expect((await listMembers()).find((m) => m.email === "owner@example.com")?.role).toBe("owner");
  });
});
