import { beforeEach, expect, test } from "vitest";
import { db } from "@/db";
import { campaigns, providers, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";

beforeEach(resetDb);

test("a contact cannot be queued twice for one campaign", async () => {
  const [c] = await db.insert(campaigns).values({ name: "Test" }).returning();
  await db.insert(sends).values({ campaignId: c.id, email: "a@example.com" });
  await expect(db.insert(sends).values({ campaignId: c.id, email: "a@example.com" })).rejects.toThrow();
});

test("only one provider can be active", async () => {
  const p = { kind: "smtp" as const, config: {}, secret: "x", fromName: "Shop", fromEmail: "shop@example.com", active: true };
  await db.insert(providers).values(p);
  await expect(db.insert(providers).values(p)).rejects.toThrow();
  await db.insert(providers).values({ ...p, active: false });
});
