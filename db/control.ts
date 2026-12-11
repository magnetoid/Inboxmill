import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { poolFor } from "./pools";

/** A stand-in for a pool that is only made on first use (the build has no DATABASE_URL). See db/index.ts. */
export function lazyPool(pick: () => Pool): Pool {
  return new Proxy({} as Pool, {
    get(_, key) {
      const p = pick();
      const value = Reflect.get(p, key, p);
      return typeof value === "function" ? value.bind(p) : value;
    },
    getPrototypeOf: () => Pool.prototype,
  });
}

/**
 * The control database: accounts, sessions, workspaces and who belongs to them.
 * Use it for those tables only; everything else goes through `db`, which follows the current workspace.
 */
export const controlDb = drizzle({ client: lazyPool(() => poolFor(null)), schema });
