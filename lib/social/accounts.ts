import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { socialAccounts } from "@/db/schema";
import { ServiceError } from "@/lib/connectors/http";
import { noteState } from "@/lib/connectors/store";
import { m } from "@/lib/i18n/translate";
import { publicUrl } from "@/lib/public-ref";
import { PLATFORMS } from "./platforms";
import { NOT_CONNECTED, zernioAll, zernioCall, zernioConnection, type ZAccount, type ZConnection, type ZProfile } from "./zernio";

export type SocialAccount = typeof socialAccounts.$inferSelect;
type Fail = { ok: false; error: string };
const fail = (e: unknown): Fail => {
  if (e instanceof ServiceError) return { ok: false, error: e.message };
  throw e;
};

/** The channels the owner can post to. Ones that are gone stay out, unless asked for. */
export async function listAccounts(opts: { hidden?: boolean } = {}): Promise<SocialAccount[]> {
  return db
    .select()
    .from(socialAccounts)
    .where(opts.hidden ? sql`${socialAccounts.status} <> 'gone'` : and(sql`${socialAccounts.status} <> 'gone'`, eq(socialAccounts.hidden, false)))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.name));
}

export const listProfiles = () => zernioAll<ZProfile>("/profiles");

/** A Zernio profile groups the channels of one brand. Inboxmill works with one of them, so another brand's channels never show up here. */
export async function currentProfile(): Promise<string> {
  const c = await zernioConnection();
  if (!c) throw new ServiceError(NOT_CONNECTED, 401);
  if (typeof c.state.profileId === "string") return c.state.profileId;
  const all = await listProfiles();
  const pick = all.find((p) => p.isDefault) ?? all[0] ?? (await zernioCall<ZProfile>("/profiles", { method: "POST", json: { name: "Inboxmill" }, idempotencyKey: `inboxmill-profile-${c.id}` }));
  await noteState(c.id, { profileId: pick.id });
  return pick.id;
}

export async function chooseProfile(id: string): Promise<{ ok: true } | Fail> {
  try {
    const c = await zernioConnection();
    if (!c) return { ok: false, error: NOT_CONNECTED };
    if (!(await listProfiles()).some((p) => p.id === id)) return { ok: false, error: m("That profile is not in your Zernio account.") };
    await noteState(c.id, { profileId: id });
    const r = await syncAccounts();
    return r.ok ? { ok: true } : r;
  } catch (e) {
    return fail(e);
  }
}

/** Reads the channels again from Zernio. */
export async function syncAccounts(): Promise<{ ok: true; count: number } | Fail> {
  try {
    const read = async () => zernioAll<ZAccount>("/accounts", { profileId: await currentProfile() });
    const all = await read().catch(async (e) => {
      // The profile is gone, or the key now belongs to another Zernio account. Choose afresh.
      const c = e instanceof ServiceError && e.status === 404 ? await zernioConnection() : null;
      if (!c) throw e;
      await noteState(c.id, { profileId: null });
      return read();
    });
    const rows = all.filter((a) => PLATFORMS[a.platform] && a.status !== "parked");
    await db.transaction(async (tx) => {
      for (const a of rows) {
        const values = {
          platform: a.platform,
          name: a.displayName || a.username || PLATFORMS[a.platform].label,
          handle: (a.username ?? "").replace(/^@/, ""),
          picture: a.profilePicture?.startsWith("https://") ? a.profilePicture : null,
          url: a.profileUrl && /^https?:\/\//.test(a.profileUrl) ? a.profileUrl : null,
          status: a.status === "connected" ? "connected" : "reconnect",
        };
        await tx.insert(socialAccounts).values({ externalId: a.id, ...values }).onConflictDoUpdate({ target: socialAccounts.externalId, set: values });
      }
      await tx.update(socialAccounts).set({ status: "gone" }).where(rows.length ? notInArray(socialAccounts.externalId, rows.map((a) => a.id)) : undefined);
    });
    return { ok: true, count: rows.length };
  } catch (e) {
    return fail(e);
  }
}

/** Takes a channel off Inboxmill's list or puts it back. It stays connected at Zernio, where other apps may use it. */
export async function setHidden(id: string, hidden: boolean): Promise<void> {
  await db.update(socialAccounts).set({ hidden }).where(eq(socialAccounts.id, id));
}

export async function startConnect(platform: string, values: Record<string, string> = {}): Promise<{ ok: true; url?: string; choose?: string } | Fail> {
  const p = PLATFORMS[platform];
  if (!p) return { ok: false, error: m("Inboxmill cannot post there.") };
  const extra: Record<string, string> =
    p.connect === "bluesky" ? { identifier: (values.identifier ?? "").trim().replace(/^@/, ""), appPassword: (values.appPassword ?? "").trim() } : p.connect === "telegram" ? { chatId: (values.chatId ?? "").trim() } : { redirectUrl: await publicUrl("/social/connected") };
  if (Object.values(extra).some((v) => !v)) return { ok: false, error: m("Fill in every field.") };
  try {
    const c = await zernioCall<ZConnection>("/connections", { method: "POST", json: { platform, profileId: await currentProfile(), ...extra } });
    if (c.status === "failed" || c.status === "expired") return { ok: false, error: c.error?.message?.slice(0, 300) || m("The channel could not be connected.") };
    const conn = await zernioConnection();
    if (conn) await noteState(conn.id, { connecting: c.id });
    if (c.status === "awaiting_selection") return { ok: true, choose: c.id };
    if (c.status === "awaiting_authorization") {
      // The owner's browser is sent here, so it must be a web address and nothing else.
      return c.authUrl?.startsWith("https://") ? { ok: true, url: c.authUrl } : { ok: false, error: m("Zernio gave no page to log in on.") };
    }
    const r = await syncAccounts();
    return r.ok ? { ok: true } : r;
  } catch (e) {
    return fail(e);
  }
}

/** The login that was started last, as Zernio sees it now. */
export async function pendingConnect(): Promise<ZConnection | null> {
  const id = (await zernioConnection())?.state.connecting;
  if (typeof id !== "string" || !id) return null;
  try {
    return await zernioCall<ZConnection>(`/connections/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof ServiceError) return null;
    throw e;
  }
}

/** The owner picked which pages to connect. */
export async function finishConnect(optionIds: string[]): Promise<{ ok: true } | Fail> {
  const id = (await zernioConnection())?.state.connecting;
  if (typeof id !== "string" || !id) return { ok: false, error: m("That login is over. Connect the channel again.") };
  if (!optionIds.length) return { ok: false, error: m("Choose at least one.") };
  try {
    await zernioCall(`/connections/${encodeURIComponent(id)}/complete`, { method: "POST", json: { optionIds: optionIds.slice(0, 25) } });
    const r = await syncAccounts();
    return r.ok ? { ok: true } : r;
  } catch (e) {
    return fail(e);
  }
}
