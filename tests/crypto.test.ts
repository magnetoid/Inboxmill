import { describe, expect, test } from "vitest";
import { decryptSecret, encryptSecret, signToken, verifyToken } from "@/lib/crypto";

describe("secrets", () => {
  test("secret round-trips and is not stored readable", () => {
    const s = encryptSecret("hunter2-smtp");
    expect(s).not.toContain("hunter2");
    expect(decryptSecret(s)).toBe("hunter2-smtp");
    expect(encryptSecret("hunter2-smtp")).not.toBe(s);
  });
});

describe("tokens", () => {
  test("token round-trips; tampering returns null", () => {
    const t = signToken({ k: "c", s: "send-1", l: "link-1" });
    expect(verifyToken(t)).toEqual({ k: "c", s: "send-1", l: "link-1" });
    const last = t.at(-1) === "A" ? "B" : "A";
    expect(verifyToken(t.slice(0, -1) + last)).toBeNull();
    expect(verifyToken("garbage")).toBeNull();
    expect(verifyToken("")).toBeNull();
  });
});
