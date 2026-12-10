import { beforeEach, expect, test } from "vitest";
import { createOwner, ownerExists, signIn } from "@/lib/auth";
import { resetDb } from "./helpers/db";
import { resetSiteLimits } from "@/lib/site/limit";

beforeEach(async () => {
  await resetDb();
  // Sign-ins from tests share one address and one limit across files.
  resetSiteLimits();
});

test("first account can be created, second is refused", async () => {
  expect(await ownerExists()).toBe(false);
  await createOwner({ name: "Test Owner", email: "owner@example.com", password: "correct horse battery" });
  expect(await ownerExists()).toBe(true);
  await expect(createOwner({ name: "X", email: "x@example.com", password: "another long password" })).rejects.toThrow(/already set up/i);
  expect(await ownerExists()).toBe(true);
});

test("password shorter than 10 characters is refused", async () => {
  await expect(createOwner({ name: "Test Owner", email: "owner@example.com", password: "short" })).rejects.toThrow(/10 characters/i);
  expect(await ownerExists()).toBe(false);
});

test("wrong password gives a plain message, right password signs in", async () => {
  await createOwner({ name: "Test Owner", email: "owner@example.com", password: "correct horse battery" });
  expect(await signIn("owner@example.com", "wrong password here", new Headers())).toEqual({ error: "Email or password is wrong." });
  expect(await signIn("nobody@example.com", "correct horse battery", new Headers())).toEqual({ error: "Email or password is wrong." });
  expect(await signIn("owner@example.com", "correct horse battery", new Headers())).toEqual({ ok: true });
});
