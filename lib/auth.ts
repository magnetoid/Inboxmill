import { AsyncLocalStorage } from "node:async_hooks";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { APIError } from "better-auth/api";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { getEnv } from "./env";
import { allowIp, callerIp } from "./site/limit";
import { recordAudit } from "./audit";
import { getActiveProvider } from "./providers";

export const SETUP_DONE = "Inboxmill is already set up. Sign in instead.";
const SIGN_INS_PER_MINUTE = 10;
export const PASSWORD_TOO_SHORT = "Use a password of at least 10 characters.";
export const INVITE_ONLY = "Accounts are made by invitation. Ask the owner of this Inboxmill to invite you.";
export const INVITATION_GONE = "This invitation is no longer valid. Ask for a new one.";
export const NO_MAIL = "No mail provider is connected, so Inboxmill cannot email a reset link.";

type SignUpReason = { kind: "owner" } | { kind: "invite"; invitationId: string };
/**
 * Set only by Inboxmill's own code around a sign-up. Better Auth's hooks refuse a sign-up without it.
 * Kept beside the auth instance on globalThis: a second copy of this module (dev reloads) must see the same one.
 */
const signUpReason = ((globalThis as unknown as { __inboxmillSignUp?: AsyncLocalStorage<SignUpReason> }).__inboxmillSignUp ??= new AsyncLocalStorage<SignUpReason>());

/** An invitation that can still be used: not used, not withdrawn, not run out, and its maker may still manage the team. */
export const openInvitation = () =>
  and(
    isNull(schema.invitations.acceptedAt),
    isNull(schema.invitations.revokedAt),
    gt(schema.invitations.expiresAt, sql`now()`),
    sql`exists (select 1 from "user" m where m.id = ${schema.invitations.invitedBy} and m.role in ('owner', 'admin'))`,
  );

/** Marks an invitation used. False when it was used, withdrawn or ran out in the same moment. */
async function acceptInvitation(invitationId: string): Promise<boolean> {
  const done = await db
    .update(schema.invitations)
    .set({ acceptedAt: sql`now()` })
    .where(and(eq(schema.invitations.id, invitationId), openInvitation()))
    .returning({ id: schema.invitations.id });
  return done.length > 0;
}

async function sendResetEmail(to: string, url: string) {
  const active = await getActiveProvider();
  if (!active) throw new Error(NO_MAIL);
  const text = `Someone asked to set a new password for your Inboxmill account.\n\nOpen this link within an hour to choose one:\n${url}\n\nIf it was not you, ignore this email. Your password stays as it is.`;
  const r = await active.provider.send({
    to,
    subject: "Set a new Inboxmill password",
    html: `<p>Someone asked to set a new password for your Inboxmill account.</p><p><a href="${url}">Choose a new password</a>. The link works for an hour.</p><p>If it was not you, ignore this email. Your password stays as it is.</p>`,
    text,
    headers: {},
  });
  if (!r.ok) throw new Error(r.error);
}

/** Set up means an owner exists. A stray account without one does not count. */
export async function ownerExists(): Promise<boolean> {
  const [r] = await db.select({ n: count() }).from(schema.user).where(eq(schema.user.role, "owner"));
  return r.n > 0;
}

function makeAuth() {
  const env = getEnv();
  return betterAuth({
    secret: env.APP_SECRET,
    baseURL: env.APP_URL,
    database: drizzleAdapter(db, {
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
        void sendResetEmail(user.email, url).catch((e) => console.error("[auth] reset email failed", e));
      },
      onPasswordReset: async ({ user }) => {
        await recordAudit({ kind: "user", id: user.id }, "password.reset", user.id, `${user.email} set a new password`);
      },
    },
    telemetry: { enabled: false },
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
            const [inv] = await db
              .select({ role: schema.invitations.role })
              .from(schema.invitations)
              .where(and(eq(schema.invitations.id, why.invitationId), eq(schema.invitations.email, u.email.toLowerCase()), openInvitation()));
            if (!inv) throw new APIError("FORBIDDEN", { message: INVITATION_GONE });
            return { data: { ...u, role: inv.role } };
          },
          after: async (u) => {
            const why = signUpReason.getStore();
            if (why?.kind !== "invite") return;
            if (await acceptInvitation(why.invitationId)) return;
            // The invitation was used, withdrawn or ran out in the same moment.
            await db.delete(schema.user).where(eq(schema.user.id, u.id));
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

export async function signIn(email: string, password: string, headers: Headers): Promise<{ ok: true } | { error: string }> {
  if (!allowIp("sign-in", callerIp({ headers }), SIGN_INS_PER_MINUTE)) return { error: "Too many tries. Wait a minute and try again." };
  try {
    await getAuth().api.signInEmail({ body: { email, password }, headers });
    return { ok: true };
  } catch (e) {
    if (isApiError(e)) return { error: "Email or password is wrong." };
    throw e;
  }
}

/** Makes an account from an invitation. Throws a readable error if not allowed. */
export async function signUpInvited(invitationId: string, input: { name: string; email: string; password: string }, headers?: Headers) {
  if (input.password.length < 10) throw new Error(PASSWORD_TOO_SHORT);
  try {
    return await signUpReason.run({ kind: "invite", invitationId }, () => getAuth().api.signUpEmail({ body: input, headers }));
  } catch (e) {
    if (isApiError(e)) throw new Error(/already exists/i.test(e.message) ? "An account with this email already exists. Sign in instead." : e.message || INVITATION_GONE);
    throw e;
  }
}
