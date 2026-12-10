import { Pool } from "pg";
import { getEnv } from "@/lib/env";

const g = globalThis as unknown as { __inboxmillPools?: Map<string, Pool> };
const pools = () => (g.__inboxmillPools ??= new Map());

/** DATABASE_URL with another database name: every workspace lives on the same Postgres server. */
export function databaseUrl(database: string | null): string {
  const url = getEnv().DATABASE_URL;
  if (!database) return url;
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

/**
 * One pool per database, made on first use and kept. `null` is the control database (DATABASE_URL),
 * which is also the default workspace. Workspaces get smaller pools: there can be many of them.
 */
export function poolFor(database: string | null): Pool {
  const key = database ?? "";
  let p = pools().get(key);
  if (!p) {
    p = new Pool({ connectionString: databaseUrl(database), max: database ? 4 : 10, connectionTimeoutMillis: 10_000 });
    // Without a listener, an error on an idle connection would stop the whole process.
    p.on("error", (e: Error) => console.error(`[db] idle connection error (${database ?? "control"}):`, e.message));
    pools().set(key, p);
  }
  return p;
}

export async function closePools() {
  const all = [...pools().values()];
  pools().clear();
  await Promise.all(all.map((p) => p.end().catch(() => {})));
}

/** Closes one database's pool, for example before that database is dropped. */
export async function endPool(database: string) {
  const p = pools().get(database);
  pools().delete(database);
  await p?.end().catch(() => {});
}
