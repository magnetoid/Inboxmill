import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import { db } from "@/db";

describe("database pool", () => {
  it("forgets a connection that was closed, so later queries get a live one", async () => {
    const pool = db.$client as Pool;
    await db.execute(sql`select 1`);
    const before = pool.totalCount;
    expect(before).toBeGreaterThan(0);

    // Close one connection the way the pool does when it has been idle too long or broke.
    const client = await pool.connect();
    client.release(true);
    await new Promise((r) => setTimeout(r, 50));

    expect(pool.totalCount).toBe(before - 1);
    expect(pool.idleCount).toBe(before - 1);
    const r = await db.execute<{ n: number }>(sql`select 1 as n`);
    expect(r.rows[0].n).toBe(1);
  });
});
