import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookie: "" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(jar.cookie ? { cookie: jar.cookie } : {}), cookies: async () => ({ get: () => undefined, set: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/schema";
import { resetDb } from "./helpers/db";

// Other test files share this module cache (isolate: false) and may have loaded these with the real
// next/headers. Load them again, after the mocks above.
vi.resetModules();
const { createOwner, getAuth, signUpInvited } = await import("@/lib/auth");
const { NOT_ALLOWED } = await import("@/lib/session");
const { findInvitation, invite } = await import("@/lib/team");
const { newCampaignAction, saveDraftAction, sendTestAction, startCampaignAction } = await import("@/app/(app)/campaigns/actions");
const { newChatAction } = await import("@/app/(app)/janus/actions");
const { deleteFlowAction, flowStatusAction } = await import("@/app/(app)/flows/actions");
const { addSiteAction, deleteFormAction, saveFormAction } = await import("@/app/(app)/forms/actions");
const { createKeyAction } = await import("@/app/(app)/settings/agent-actions");
const { inviteAction, setRoleAction } = await import("@/app/(app)/settings/team-actions");

const PW = "correct horse battery";

async function signInAs(email: string) {
  const r = await getAuth().api.signInEmail({ body: { email, password: PW }, returnHeaders: true });
  jar.cookie = (r.headers.getSetCookie?.() ?? [r.headers.get("set-cookie") ?? ""]).map((c) => c.split(";")[0]).join("; ");
}

async function team() {
  await createOwner({ name: "Owner", email: "owner@example.com", password: PW });
  const [o] = await db.select().from(user);
  for (const [email, role] of [["admin@example.com", "admin"], ["ed@example.com", "editor"], ["vi@example.com", "viewer"]] as const) {
    const r = await invite({ id: o.id, role: "owner" }, { email, role });
    if (!("ok" in r)) throw new Error(r.error);
    const inv = await findInvitation(r.link.split("/invite/")[1]);
    await signUpInvited(inv!.id, { name: role, email, password: PW });
  }
}

beforeEach(async () => {
  await resetDb();
  jar.cookie = "";
});

describe("server actions check the role", () => {
  it("nobody signed in is sent to sign in", async () => {
    await team();
    await expect(newCampaignAction("x")).rejects.toThrow("NEXT_REDIRECT /sign-in");
  });

  it("a viewer can change nothing", async () => {
    await team();
    await signInAs("vi@example.com");
    await expect(newCampaignAction("x")).rejects.toThrow(NOT_ALLOWED);
  });

  it("an editor writes, but does not send, turn flows on, or touch settings", async () => {
    await team();
    await signInAs("ed@example.com");
    const c = await newCampaignAction("Spring");
    expect(c).toHaveProperty("id");
    if (!("id" in c)) return;
    await expect(startCampaignAction(c.id)).rejects.toThrow(NOT_ALLOWED);
    await expect(flowStatusAction("00000000-0000-0000-0000-000000000000", "live")).rejects.toThrow(NOT_ALLOWED);
    await expect(createKeyAction({ name: "k", access: "read" })).rejects.toThrow(NOT_ALLOWED);
    await expect(inviteAction("x@example.com", "admin")).rejects.toThrow(NOT_ALLOWED);

    // A scheduled campaign is the owner's or an admin's to change.
    const { campaigns } = await import("@/db/schema");
    await db.update(campaigns).set({ status: "scheduled", scheduledAt: new Date(Date.now() + 86_400_000) }).where(eq(campaigns.id, c.id));
    expect(await saveDraftAction(c.id, { subject: "Changed behind their back" })).toHaveProperty("error");
    expect((await db.select().from(campaigns).where(eq(campaigns.id, c.id)))[0].subject).not.toBe("Changed behind their back");

    // Janus can hold full control of the server: owner and admins only.
    const { POST: janusChat } = await import("@/app/api/janus/chat/route");
    const chat = await janusChat(new Request("http://localhost/api/janus/chat", { method: "POST", headers: { cookie: jar.cookie, "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) }));
    expect(chat.status).toBe(403);
    await expect(newChatAction()).rejects.toThrow(NOT_ALLOWED);

    // Tests reach only the team; text tests cost money and need send.
    expect(await sendTestAction(c.id, "stranger@example.com")).toEqual({ error: "Editors can send tests only to people on the team." });
    const sms = await newCampaignAction("Text", "sms");
    if (!("id" in sms)) return;
    expect(await sendTestAction(sms.id, "+15550100")).toEqual({ error: NOT_ALLOWED });
  });

  it("an editor cannot change, delete or remove live forms and flows", async () => {
    await team();
    const { createForm } = await import("@/lib/site/forms");
    const { createFlow } = await import("@/lib/flows/service");
    const { flows, forms } = await import("@/db/schema");
    const f = await createForm({ name: "Pop", kind: "popup" });
    const fl = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
    await db.update(forms).set({ status: "live" }).where(eq(forms.id, f.id));
    await db.update(flows).set({ status: "live" }).where(eq(flows.id, fl.id));
    await signInAs("ed@example.com");
    await expect(saveFormAction(f.id, { name: "Changed" })).rejects.toThrow(NOT_ALLOWED);
    await expect(deleteFormAction(f.id)).rejects.toThrow(NOT_ALLOWED);
    await expect(addSiteAction("shop.example.com")).rejects.toThrow(NOT_ALLOWED);
    await expect(deleteFlowAction(fl.id)).rejects.toThrow(NOT_ALLOWED);
  });

  it("an admin manages the team and settings, a role change applies at once", async () => {
    await team();
    await signInAs("admin@example.com");
    expect(await createKeyAction({ name: "k", access: "read" })).toHaveProperty("secret");
    expect(await inviteAction("new@example.com", "viewer")).toMatchObject({ ok: true });
    const [ed] = await db.select().from(user).where(eq(user.email, "ed@example.com"));
    expect(await setRoleAction(ed.id, "viewer")).toEqual({ ok: true });

    await signInAs("ed@example.com");
    await expect(newCampaignAction("x")).rejects.toThrow(NOT_ALLOWED);
  });
});

describe("every server action", () => {
  it("checks the person's role before anything else", () => {
    const files = readdirSync("app", { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith("actions.ts"))
      .map((f) => `app/${f}`)
      .filter((f) => readFileSync(f, "utf8").startsWith('"use server"'));
    expect(files.length).toBeGreaterThan(15);
    const unchecked: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      // A helper like `const me = async () => ... requireUser(...)` counts when the function calls it first.
      const helpers = [...src.matchAll(/const (\w+) = async \([^)]*\) => [^\n]*requireUser\(/g)].map((m) => m[1]);
      const parts = src.split(/\nexport async function /).slice(1);
      for (const part of parts) {
        const name = part.slice(0, part.indexOf("("));
        // The body starts after the line that ends the signature with "{".
        const body = part.slice(part.indexOf("{\n") + 2);
        const first = body.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("//"));
        const ok = !!first && (/requireUser\(|needsSetup|ownerExists/.test(first) || helpers.some((h) => first.includes(`${h}(`)));
        // The sign-in pages, a subscriber's own unsubscribe page and the customer page are for people without an account. The customer page has its own session (tests/hub.test.ts).
        if (!ok && !f.startsWith("app/(auth)/") && !f.startsWith("app/u/") && f !== "app/account/actions.ts") unchecked.push(`${f} ${name}`);
      }
    }
    expect(unchecked).toEqual([]);
  });
});
