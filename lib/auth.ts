import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { APIError } from "better-auth/api";
import { count } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { getEnv } from "./env";
import { allowIp, callerIp } from "./site/limit";

export const SETUP_DONE = "Inboxmill is already set up. Sign in instead.";
const SIGN_INS_PER_MINUTE = 10;
export const PASSWORD_TOO_SHORT = "Use a password of at least 10 characters.";

export async function ownerExists(): Promise<boolean> {
  const [r] = await db.select({ n: count() }).from(schema.user);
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
    emailAndPassword: { enabled: true, minPasswordLength: 10, autoSignIn: true },
    telemetry: { enabled: false },
    databaseHooks: {
      user: {
        create: {
          // Only one account: the owner. Refuse every sign-up after the first.
          before: async () => {
            if (await ownerExists()) throw new APIError("FORBIDDEN", { message: SETUP_DONE });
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
    return await getAuth().api.signUpEmail({ body: input, headers });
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
