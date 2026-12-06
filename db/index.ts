import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { getEnv } from "@/lib/env";

const g = globalThis as unknown as { __inboxmillPool?: Pool };

function pool() {
  g.__inboxmillPool ??= new Pool({ connectionString: getEnv().DATABASE_URL, max: 10 });
  return g.__inboxmillPool;
}

export const db = drizzle({ client: new Proxy({} as Pool, { get: (_, k) => Reflect.get(pool(), k, pool()) }), schema });
export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function closeDb() {
  await g.__inboxmillPool?.end();
  g.__inboxmillPool = undefined;
}
