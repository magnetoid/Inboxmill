import { spawnSync } from "node:child_process";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { controlDb } from "@/db/control";
import { workspaces } from "@/db/schema/workspaces";
import { databaseName } from "@/lib/workspace/service";
import { resetDb } from "./helpers/db";

const root = path.resolve(__dirname, "..");
const run = (cmd: string, args: string[], env: Record<string, string>) => {
  const r = spawnSync(cmd, args, { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" });
  return { status: r.status, said: `${r.stdout}${r.stderr}` };
};
const migrate = () => run("pnpm", ["exec", "tsx", "db/migrate.ts"], {});

describe("the settings are checked when the app starts", () => {
  // A database that is not there: a start that gets past the check says so.
  const start = (env: Record<string, string>) => run("sh", ["scripts/start.sh"], { DATABASE_URL: "postgres://127.0.0.1:1/none", WORKER_IN_APP: "", ...env });

  it("stops with a readable reason, before the database is touched", () => {
    const short = start({ APP_SECRET: "too-short" });
    expect(short.said).toContain("Inboxmill is not configured");
    expect(short.said).toContain("APP_SECRET must be at least 32 characters");
    expect(short.said).not.toContain("ECONNREFUSED");
    expect(short.said).not.toMatch(/^\s+at /m);
    expect(short.status).toBe(1);
    expect(start({ APP_URL: "mail.example.com" }).said).toContain("APP_URL must be the public address");
  });

  it("lets every install through that works today", () => {
    for (const APP_URL of ["https://mail.example.com", "https://mail.example.com/", "http://10.0.0.4:3000", "http://localhost:3000"]) {
      const r = start({ APP_URL });
      expect(r.said).not.toContain("not configured");
      expect(r.said).toContain("ECONNREFUSED");
    }
  });
});

describe("a workspace that cannot be brought up to date", () => {
  const good = databaseName("start-good");
  const bad = databaseName("start-bad");
  const drop = async () => {
    for (const d of [good, bad]) await controlDb.execute(sql.raw(`drop database if exists "${d}" with (force)`));
  };
  const errorOf = async (slug: string) => (await controlDb.select().from(workspaces).where(eq(workspaces.slug, slug)))[0];

  beforeAll(async () => {
    await resetDb();
    await drop();
    await controlDb.execute(sql.raw(`create database "${good}"`));
    // The bad one is first in line, and its database is missing.
    await controlDb.insert(workspaces).values({ slug: "start-bad", name: "Bad", database: bad, status: "ready", createdAt: new Date("2026-01-01") });
    await controlDb.insert(workspaces).values({ slug: "start-good", name: "Good", database: good, status: "ready", createdAt: new Date("2026-01-02") });
  });
  afterAll(async () => {
    await drop();
    await resetDb();
  });

  it("is named, keeps the reason, and does not hold up the others", async () => {
    const r = migrate();
    expect(r.status).toBe(0);
    expect(r.said).toContain("Workspace start-good is up to date.");
    expect(r.said).not.toContain("Database is up to date.");
    expect(r.said.trim().split("\n").at(-1)).toMatch(/^1 of 2 workspaces could not be brought up to date: start-bad\./);
    expect(await errorOf("start-bad")).toMatchObject({ status: "ready", error: expect.stringContaining(`"${bad}" does not exist`) });
    expect((await errorOf("start-good"))!.error).toBeNull();
  });

  it("is cleared once it works again", async () => {
    await controlDb.execute(sql.raw(`create database "${bad}"`));
    const r = migrate();
    expect(r.said.trim().split("\n").at(-1)).toBe("Database is up to date.");
    expect(await errorOf("start-bad")).toMatchObject({ status: "ready", error: null });
  });
});
