import { afterAll, beforeEach, expect, it, vi } from "vitest";

const caller = vi.hoisted(() => ({ ip: "203.0.113.1" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": caller.ip }), cookies: async () => ({ get: () => undefined, set: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";

// Other test files share this module cache (isolate: false) and may have loaded these with the real
// next/headers. Load them again, after the mocks above.
vi.resetModules();
const { createOwner } = await import("@/lib/auth");
const { saveProvider } = await import("@/lib/providers");
const { resetSiteLimits } = await import("@/lib/site/limit");
const { forgotAction } = await import("@/app/(auth)/actions");

let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
beforeEach(async () => {
  await resetDb();
  resetSiteLimits();
});
afterAll(async () => smtp?.stop());

it("the forgotten password form takes five tries a minute from one address, and says so", async () => {
  smtp = await startFakeSmtp({});
  await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  await createOwner({ name: "Test Owner", email: "owner@example.com", password: "correct horse battery" });
  const ask = (email: string) => {
    const form = new FormData();
    form.set("email", email);
    return forgotAction(undefined, form);
  };
  const same = { ok: "If an account uses this address, we emailed it a link. The link works for an hour." };
  for (let i = 0; i < 5; i++) expect(await ask(`nobody${i}@example.com`)).toEqual(same);
  expect(await ask("owner@example.com")).toEqual({ error: "Too many tries. Wait a minute and try again." });
  caller.ip = "203.0.113.2";
  expect(await ask("owner@example.com")).toEqual(same);
  await expect.poll(() => smtp.messages.map((x) => x.to)).toEqual(["owner@example.com"]);
});
