import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { getEnv } from "@/lib/env";

const g = globalThis as unknown as { __inboxmillPool?: Pool };

function pool() {
  if (!g.__inboxmillPool) {
    const p = new Pool({ connectionString: getEnv().DATABASE_URL, max: 10, connectionTimeoutMillis: 10_000 });
    // Without a listener, an error on an idle connection would stop the whole process.
    p.on("error", (e) => console.error("[db] idle connection error:", e.message));
    g.__inboxmillPool = p;
  }
  return g.__inboxmillPool;
}

/**
 * Stands in for the pool so it is only created on first use (the build has no DATABASE_URL).
 * Methods are bound to the real pool: pg keeps its bookkeeping on `this`, and if `this` were
 * this stand-in, the real pool would never learn that a connection had closed and the next
 * query would wait forever on a dead one.
 */
const lazyPool = new Proxy({} as Pool, {
  get(_, key) {
    const p = pool();
    const value = Reflect.get(p, key, p);
    return typeof value === "function" ? value.bind(p) : value;
  },
  set(_, key, value) {
    return Reflect.set(pool(), key, value);
  },
  // Drizzle asks "is this a Pool?" before a transaction. Only then does it hold one
  // connection for the whole transaction; otherwise each statement could land on a different one.
  getPrototypeOf: () => Pool.prototype,
});

export const db = drizzle({ client: lazyPool, schema });
export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function closeDb() {
  await g.__inboxmillPool?.end();
  g.__inboxmillPool = undefined;
}
