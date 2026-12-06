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

  it("runs every statement of a transaction on one connection, also when other queries are busy", async () => {
    const pid = sql`select pg_backend_pid() as pid`;
    // Warm several connections so the pool has a choice.
    await Promise.all([db.execute(pid), db.execute(pid), db.execute(pid)]);
    const pids = await db.transaction(async (tx) => {
      const rows = await Promise.all([tx.execute<{ pid: number }>(pid), tx.execute<{ pid: number }>(pid), tx.execute<{ pid: number }>(pid)]);
      return rows.map((r) => r.rows[0].pid);
    });
    expect(new Set(pids).size).toBe(1);
  });

  it("rolls back everything in a failed transaction while other queries run", async () => {
    await db.execute(sql`drop table if exists tx_probe_real`);
    await db.execute(sql`create table tx_probe_real (n int)`);
    try {
      const noise = Promise.all(Array.from({ length: 6 }, () => db.execute(sql`select pg_sleep(0.05)`)));
      await expect(
        db.transaction(async (tx) => {
          await Promise.all([tx.execute(sql`insert into tx_probe_real values (1)`), tx.execute(sql`insert into tx_probe_real values (2)`)]);
          throw new Error("stop");
        }),
      ).rejects.toThrow("stop");
      await noise;
      const left = await db.execute<{ n: string }>(sql`select count(*) as n from tx_probe_real`);
      expect(Number(left.rows[0].n)).toBe(0);
    } finally {
      await db.execute(sql`drop table if exists tx_probe_real`);
    }
  });
});
