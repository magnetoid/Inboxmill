import { execFileSync } from "node:child_process";
import path from "node:path";

// Runs once before all test files: apply migrations to the test database.
export default function setup() {
  const url = process.env.DATABASE_URL ?? "postgres://localhost:5432/inboxmill_test";
  execFileSync("pnpm", ["exec", "tsx", path.resolve(__dirname, "../../db/migrate.ts")], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url },
  });
}
