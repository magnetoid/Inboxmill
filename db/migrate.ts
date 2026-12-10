import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import path from "node:path";

const migrationsFolder = path.join(__dirname, "migrations");

async function migrateOne(url: string) {
  const pool = new Pool({ connectionString: url });
  try {
    await migrate(drizzle({ client: pool }), { migrationsFolder });
  } finally {
    await pool.end();
  }
}

/** Migrates the control database (DATABASE_URL), then the database of every ready workspace. */
async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  await migrateOne(url);
  const control = new Pool({ connectionString: url });
  const { rows } = await control.query<{ slug: string; database: string }>(`select slug, database from workspaces where status = 'ready' order by created_at`).finally(() => control.end());
  for (const ws of rows) {
    const u = new URL(url);
    u.pathname = `/${ws.database}`;
    try {
      await migrateOne(u.toString());
      console.log(`Workspace ${ws.slug} is up to date.`);
    } catch (e) {
      // One broken workspace must not keep every other one, and the main one, from starting.
      console.error(`Workspace ${ws.slug} could not be brought up to date:`, e instanceof Error ? e.message : e);
    }
  }
  console.log("Database is up to date.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
