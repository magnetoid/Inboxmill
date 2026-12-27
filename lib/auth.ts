import { AsyncLocalStorage } from "node:async_hooks";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { controlDb } from "@/db/control";
import { workspaces } from "@/db/schema/workspaces";
import * as schema from "@/db/schema";
import { getEnv } from "./env";
import { allowIp, allowTotal, callerIp } from "./site/limit";
import { recordAudit } from "./audit";
import { getActiveProvider } from "./providers";
import { isLocale } from "./i18n/locales";
import { m, makeT } from "./i18n/translate";

export const SETUP_DONE = m("Inboxmill is already set up. Sign in instead.");
const SIGN_INS_PER_MINUTE = 10;
const RESETS_PER_MINUTE = 5;
/** Better Auth's name for a cookie that says who has signed in with this browser before. */
const KNOWN_BROWSER = "known_browser";
export const TOO_MANY_TRIES = m("Too many tries. Wait a minute and try again.");
export const PASSWORD_TOO_SHORT = m("Use a password of at least 10 characters.");
export const INVITE_ONLY = m("Accounts are made by invitation. Ask the owner of this Inboxmill to invite you.");
export const INVITATION_GONE = m("This invitation is no longer valid. Ask for a new one.");
/** The role of an account that belongs to other workspaces but not to the default one. */
export const NO_ROLE = "none";
export const NO_MAIL = m("No mail provider is connected, so Inboxmill cannot email a reset link.");

type SignUpReason = { kind: "owner" } | { kind: "invite"; invitationId: string };
/**
 * Set only by Inboxmill's own code around a sign-up. Better Auth's hooks refuse a sign-up without it.
 * Kept beside the auth instance on globalThis: a second copy of this module (dev reloads) must see the same one.
 */
const signUpReason = ((globalThis as unknown as { __inboxmillSignUp?: AsyncLocalStorage<SignUpReason> }).__inboxmillSignUp ??= new AsyncLocalStorage<SignUpReason>());

/**
 * An invitation that can still be used: not used, not withdrawn, not run out, and its maker may still manage
 * the team of the workspace it is for. Invitations, like accounts, are kept in the control database.
 */
export const openInvitation = () =>
  and(
    isNull(schema.invitations.acceptedAt),
    isNull(schema.invitations.revokedAt),
    gt(schema.invitations.expiresAt, sql`now()`),
    sql`(case when ${schema.invitations.workspaceId} is null
      then exists (select 1 from "user" m where m.id = ${schema.invitations.invitedBy} and m.role in ('owner', 'admin'))
      else exists (select 1 from workspace_members wm where wm.workspace_id = ${schema.invitations.workspaceId} and wm.user_id = ${schema.invitations.invitedBy} and wm.role in ('owner', 'admin'))
    end)`,
  );

/**
 * Marks an invitation used and gives `userId` its role: in the default workspace on the account itself,
 * elsewhere as a membership. False when it was used, withdrawn or ran out in the same moment.
 */
async function acceptInvitation(invitationId: string, userId: string): Promise<boolean> {
  return controlDb.transaction(async (tx) => {
    const [inv] = await tx
      .update(schema.invitations)
      .set({ acceptedAt: sql`now()` })
      .where(and(eq(schema.invitations.id, invitationId), openInvitation()))
      .returning({ role: schema.invitations.role, workspaceId: schema.invitations.workspaceId });
    if (!inv) return false;
    if (inv.workspaceId) {
      await tx.insert(schema.workspaceMembers).values({ workspaceId: inv.workspaceId, userId, role: inv.role }).onConflictDoUpdate({
        target: [schema.workspaceMembers.workspaceId, schema.workspaceMembers.userId],
        set: { role: inv.role },
        // The owner stays the owner.
        setWhere: sql`${schema.workspaceMembers.role} <> 'owner'`,
      });
    } else {
      await tx.update(schema.user).set({ role: inv.role, updatedAt: new Date() }).where(and(eq(schema.user.id, userId), sql`${schema.user.role} <> 'owner'`));
    }
    return true;
  });
}

/**
 * Someone who already has an account takes up an invitation while signed in.
 * Only the person it was sent to: the signed-in address must be the invited one.
 */
export async function joinWithInvitation(invitationId: string, me: { id: string; email: string }): Promise<boolean> {
  const [inv] = await controlDb
    .select({ email: schema.invitations.email })
    .from(schema.invitations)
    .where(and(eq(schema.invitations.id, invitationId), openInvitation()));
  if (!inv || inv.email !== me.email.toLowerCase()) return false;
  return acceptInvitation(invitationId, me.id);
}

/** In the language the account chose; else in the language of whoever asked (it is usually the same person). */
async function resetLocale(userId: string) {
  const [row] = await controlDb.select({ locale: schema.user.locale }).from(schema.user).where(eq(schema.user.id, userId));
  if (isLocale(row?.locale)) return row.locale;
  const { getLocale } = await import("./i18n/server");
  return getLocale();
}

async function sendResetEmail(userId: string, to: string, url: string) {
  const active = await getActiveProvider();
  if (!active) throw new Error(NO_MAIL);
  const locale = await resetLocale(userId);
  const { catalogFor } = await import("./i18n/server");
  const t = makeT(locale, catalogFor(locale));
  const asked = t("Someone asked to set a new password for your Inboxmill account.");
  const ignore = t("If it was not you, ignore this email. Your password stays as it is.");
  const text = `${asked}\n\n${t("Open this link within an hour to choose one:")}\n${url}\n\n${ignore}`;
  const r = await active.provider.send({
    to,
    subject: t("Set a new Inboxmill password"),
    html: `<p>${asked}</p><p><a href="${url}">${t("Choose a new password")}</a>. ${t("The link works for an hour.")}</p><p>${ignore}</p>`,
    text,
    headers: {},
  });
  if (!r.ok) throw new Error(r.error);
}

/** Set up means an owner exists. A stray account without one does not count. */
export async function ownerExists(): Promise<boolean> {
  const [r] = await controlDb.select({ n: count() }).from(schema.user).where(eq(schema.user.role, "owner"));
  return r.n > 0;
}

/** The origins sign-in forms may post from: the app, its workspace subdomains, and workspace domains that are active. */
async function trustedOrigins(request?: Request): Promise<string[]> {
  const app = new URL(getEnv().APP_URL);
  const out = [app.origin, `${app.protocol}//*.${app.host}`];
  const origin = request?.headers.get("origin");
  if (origin) {
    const host = (() => {
      try {
        return new URL(origin).hostname.toLowerCase();
      } catch {
        return null;
      }
    })();
    if (host) {
      const [ws] = await controlDb
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(and(eq(workspaces.customDomain, host), eq(workspaces.domainStatus, "active"), eq(workspaces.status, "ready")));
      if (ws) out.push(origin);
    }
  }
  return out;
}

function makeAuth() {
  const env = getEnv();
  const app = new URL(env.APP_URL);
  return betterAuth({
    secret: env.APP_SECRET,
    // Each workspace subdomain is its own address; a workspace's own domain falls back to APP_URL for the links Better Auth makes.
    baseURL: { allowedHosts: [app.host, `*.${app.host}`], fallback: env.APP_URL, protocol: app.protocol === "https:" ? "https" : "http" },
    trustedOrigins,
    database: drizzleAdapter(controlDb, {
      provider: "pg",
      schema: { user: schema.user, session: schema.session, account: schema.account, verification: schema.verification },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      autoSignIn: true,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      // Not awaited: waiting for the mail provider only for real accounts would tell, by timing, which addresses have one.
      sendResetPassword: async ({ user, url }) => {
        // Said only in the log: an answer that differs would tell which addresses have an account.
        if (!allowIp("password-reset-to", user.id, RESETS_PER_MINUTE) || !allowTotal("password-reset")) return console.error("[auth] too many reset emails this minute, one was not sent");
        void sendResetEmail(user.id, user.email, url).catch((e) => console.error("[auth] reset email failed", e));
      },
      onPasswordReset: async ({ user }) => {
        await recordAudit({ kind: "user", id: user.id }, "password.reset", user.id, `${user.email} set a new password`);
      },
    },
    telemetry: { enabled: false },
    // Here and not in signIn(), because anyone can also post to /api/auth without the form.
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const signingIn = ctx.path === "/sign-in/email";
        if (!signingIn && ctx.path !== "/request-password-reset") return;
        const refused = () => new APIError("TOO_MANY_REQUESTS", { message: TOO_MANY_TRIES });
        // Someone with many addresses can use up the total, and visitors behind one proxy can share an address. A browser that signed in
        // before has its own few tries, so its person still gets in.
        if (signingIn) {
          const known = await ctx.getSignedCookie(ctx.context.createAuthCookie(KNOWN_BROWSER).name, ctx.context.secret);
          if (known && allowIp("sign-in-known", known, SIGN_INS_PER_MINUTE)) return;
        }
        // No headers: Inboxmill's own code asks, not a visitor.
        const ip = ctx.headers && callerIp({ headers: ctx.headers });
        if (ip && !allowIp(signingIn ? "sign-in" : "password-reset", ip, signingIn ? SIGN_INS_PER_MINUTE : RESETS_PER_MINUTE)) throw refused();
        // The total for reset emails is counted where one is sent.
        if (signingIn && !allowTotal("sign-in")) throw refused();
      }),
      after: createAuthMiddleware(async (ctx) => {
        const id = ctx.context.newSession?.user.id;
        if (!id) return;
        const cookie = ctx.context.createAuthCookie(KNOWN_BROWSER, { maxAge: 365 * 24 * 60 * 60 });
        await ctx.setSignedCookie(cookie.name, id, ctx.context.secret, cookie.attributes);
      }),
    },
    user: { additionalFields: { role: { type: "string", required: false, defaultValue: "viewer", input: false } } },
    databaseHooks: {
      user: {
        create: {
          // Accounts are made only by Inboxmill's own code: setup, or accepting an invitation. Never by a bare sign-up request.
          // The role goes in with the row itself, so an account never exists without its role,
          // and the database's one-owner index refuses a second owner on the insert.
          before: async (u) => {
            const why = signUpReason.getStore();
            if (!why) throw new APIError("FORBIDDEN", { message: INVITE_ONLY });
            if (why.kind === "owner") {
              if (await ownerExists()) throw new APIError("FORBIDDEN", { message: SETUP_DONE });
              return { data: { ...u, role: "owner" } };
            }
            const [inv] = await controlDb
              .select({ role: schema.invitations.role, workspaceId: schema.invitations.workspaceId })
              .from(schema.invitations)
              .where(and(eq(schema.invitations.id, why.invitationId), eq(schema.invitations.email, u.email.toLowerCase()), openInvitation()));
            if (!inv) throw new APIError("FORBIDDEN", { message: INVITATION_GONE });
            // Invited to another workspace only: no role in the default one. The membership is made after the insert.
            return { data: { ...u, role: inv.workspaceId ? NO_ROLE : inv.role } };
          },
          after: async (u) => {
            const why = signUpReason.getStore();
            if (why?.kind !== "invite") return;
            if (await acceptInvitation(why.invitationId, u.id)) return;
            // The invitation was used, withdrawn or ran out in the same moment.
            await controlDb.delete(schema.user).where(eq(schema.user.id, u.id));
            throw new APIError("FORBIDDEN", { message: INVITATION_GONE });
          },
        },
      },
    },
    plugins: [nextCookies()],
  });
}

const g = globalThis as unknown as { __inboxmillAuth?: ReturnType<typeof makeAuth> };
export function getAuth() {
  g.__inboxmillAuth ??= makeAuth();
  return g.__inboxmillAuth;
}

/** Creates the one owner account. Throws a readable error if not allowed. */
export async function createOwner(input: { name: string; email: string; password: string }, headers?: Headers) {
  if (input.password.length < 10) throw new Error(PASSWORD_TOO_SHORT);
  if (await ownerExists()) throw new Error(SETUP_DONE);
  try {
    return await signUpReason.run({ kind: "owner" }, () => getAuth().api.signUpEmail({ body: input, headers }));
  } catch (e) {
    // Someone else finished setting up in the same moment.
    if (await ownerExists()) throw new Error(SETUP_DONE);
    if (isApiError(e)) throw new Error(e.message || SETUP_DONE);
    throw e;
  }
}

/** Better Auth throws its own error class from more than one module copy, so check the shape, not the class. */
export function isApiError(e: unknown): e is Error & { status: unknown } {
  return e instanceof Error && (e.name === "APIError" || "statusCode" in e || "status" in e);
}

/** Refused by the limits in makeAuth, not for what was typed. */
export const isTooMany = (e: unknown) => isApiError(e) && e.status === "TOO_MANY_REQUESTS";

export async function signIn(email: string, password: string, headers: Headers): Promise<{ ok: true } | { error: string }> {
  try {
    await getAuth().api.signInEmail({ body: { email, password }, headers });
    return { ok: true };
  } catch (e) {
    if (isTooMany(e)) return { error: TOO_MANY_TRIES };
    if (isApiError(e)) return { error: m("Email or password is wrong.") };
    throw e;
  }
}

/** Makes an account from an invitation. Throws a readable error if not allowed. */
export async function signUpInvited(invitationId: string, input: { name: string; email: string; password: string }, headers?: Headers) {
  if (input.password.length < 10) throw new Error(PASSWORD_TOO_SHORT);
  try {
    return await signUpReason.run({ kind: "invite", invitationId }, () => getAuth().api.signUpEmail({ body: input, headers }));
  } catch (e) {
    if (isApiError(e)) throw new Error(/already exists/i.test(e.message) ? m("An account with this email already exists. Sign in instead.") : e.message || INVITATION_GONE);
    throw e;
  }
}
