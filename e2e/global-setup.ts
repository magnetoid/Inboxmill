import { execFileSync } from "node:child_process";
import path from "node:path";
import { Client } from "pg";
import { E2E } from "../playwright.config";

// Start from an empty, migrated database with no leftover jobs.
export default async function setup() {
  const url = E2E.env.DATABASE_URL;
  execFileSync("pnpm", ["exec", "tsx", path.resolve(__dirname, "../db/migrate.ts")], { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
  const db = new Client({ connectionString: url });
  await db.connect();
  const { rows } = await db.query("select tablename from pg_tables where schemaname = 'public' and tablename not like '__drizzle%'");
  if (rows.length) await db.query(`truncate ${rows.map((r) => `"${r.tablename}"`).join(", ")} restart identity cascade`);
  await db.query("drop schema if exists pgboss cascade");
  // The workspace the run makes: its database is left from the run before.
  await db.query(`drop database if exists "inboxmill_ws_e2e_tea" with (force)`);
  await db.end();
}
