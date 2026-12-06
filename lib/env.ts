import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is not set. Point it at your Postgres database."),
  APP_URL: z.url("APP_URL must be the public address of this app, for example https://mail.example.com"),
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters. Generate one with: openssl rand -hex 32"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

/** Validated environment. Throws a readable error naming what is missing. */
export function getEnv(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse({
    DATABASE_URL: process.env.DATABASE_URL,
    APP_URL: process.env.APP_URL,
    APP_SECRET: process.env.APP_SECRET,
  });
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Inboxmill is not configured:\n${msg}`);
  }
  cached = { ...parsed.data, APP_URL: parsed.data.APP_URL.replace(/\/+$/, "") };
  return cached;
}

export const env = new Proxy({} as Env, { get: (_, k: keyof Env) => getEnv()[k] });
