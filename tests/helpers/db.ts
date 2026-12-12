import { sql } from "drizzle-orm";
import { db } from "@/db";

/** Empties every app table (not migrations or job queue tables). Only a business address stays: without one nothing may be sent. */
export async function resetDb() {
  const rows = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public' and tablename not like '__drizzle%'`,
  );
  const names = rows.rows.map((r) => `"${r.tablename}"`);
  if (names.length) await db.execute(sql.raw(`truncate ${names.join(", ")} restart identity cascade`));
  await db.execute(sql`insert into settings (key, value) values ('brand', ${JSON.stringify({ footer: "Test shop, 1 Test Street" })}::jsonb)`);
}
