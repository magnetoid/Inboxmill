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
  control.on("error", (e) => console.error("The connection to the database broke:", e.message));
  try {
    const { rows } = await control.query<{ slug: string; database: string }>(`select slug, database from workspaces where status = 'ready' order by created_at`);
    const failed: string[] = [];
    for (const ws of rows) {
      const u = new URL(url);
      u.pathname = `/${ws.database}`;
      let error: string | null = null;
      try {
        await migrateOne(u.toString());
        console.log(`Workspace ${ws.slug} is up to date.`);
      } catch (e) {
        // One broken workspace must not keep every other one, and the main one, from starting.
        error = reason(e);
        failed.push(ws.slug);
        console.error(`Workspace ${ws.slug} could not be brought up to date: ${error}`);
      }
      // Kept for Settings, and gone again once it works. It stays "ready": marked failed, nobody could open it and it could be removed.
      await control
        .query("update workspaces set error = $1 where database = $2 and error is distinct from $1", [error, ws.database])
        .catch((e) => console.error(`Could not note that on workspace ${ws.slug}: ${reason(e)}`));
    }
    if (failed.length) console.error(`${failed.length} of ${rows.length} workspaces could not be brought up to date: ${failed.join(", ")}. The rest start as usual. The reasons are above, and in Settings under Workspaces.`);
    else console.log("Database is up to date.");
  } finally {
    await control.end();
  }
}

/** What Postgres said. The error around it holds the whole statement. */
function reason(e: unknown): string {
  const inner = e instanceof Error && e.cause instanceof Error ? e.cause : e;
  return (inner instanceof Error ? inner.message : String(inner)).slice(0, 500);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
