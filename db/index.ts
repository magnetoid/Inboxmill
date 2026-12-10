import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { closePools, poolFor } from "./pools";
import { currentWorkspace } from "@/lib/workspace/context";

export { controlDb } from "./control";

/**
 * Stands in for the pool of the current workspace's database (lib/workspace/context.ts).
 * `query` and `connect` find the workspace first, then call that database's pool; those are the only two
 * Drizzle uses. Methods are bound to the real pool: pg keeps its bookkeeping on `this`, and if `this` were
 * this stand-in, the real pool would never learn that a connection had closed.
 */
const routedPool = new Proxy({} as Pool, {
  get(_, key) {
    if (key === "query" || key === "connect") {
      return async (...args: unknown[]) => {
        const p = poolFor((await currentWorkspace()).database);
        return (p[key] as (...a: unknown[]) => unknown).apply(p, args);
      };
    }
    const p = poolFor(null);
    const value = Reflect.get(p, key, p);
    return typeof value === "function" ? value.bind(p) : value;
  },
  // Drizzle asks "is this a Pool?" before a transaction. Only then does it hold one
  // connection for the whole transaction; otherwise each statement could land on a different one.
  getPrototypeOf: () => Pool.prototype,
});

/** The current workspace's database. Accounts and workspaces themselves are in `controlDb`. */
export const db = drizzle({ client: routedPool, schema });
export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function closeDb() {
  await closePools();
}
