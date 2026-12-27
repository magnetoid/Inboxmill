import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { connections } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";
import { createSmtpProvider } from "@/lib/providers/smtp";
import { createSesProvider } from "@/lib/providers/ses";
import { getActiveProvider, saveProvider } from "@/lib/providers";
import type { OutgoingEmail } from "@/lib/providers/types";

const mail = (to: string): OutgoingEmail => ({
  to,
  subject: "Hello there",
  html: "<p>Hi</p>",
  text: "Hi",
  headers: { "List-Unsubscribe": "<https://example.com/u/abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
});
const from = { fromName: "Shop", fromEmail: "shop@example.com" };

describe("SMTP provider", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeAll(async () => {
    smtp = await startFakeSmtp({ rejectRecipients: ["nobody@example.com"] });
  });
  afterAll(() => smtp.stop());

  it("delivers with headers intact", async () => {
    const p = createSmtpProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "" }, from);
    const r = await p.send(mail("ana@example.com"));
    expect(r.ok).toBe(true);
    const got = smtp.messages.at(-1)!;
    expect(got.to).toBe("ana@example.com");
    expect(got.subject).toBe("Hello there");
    expect(got.headers["list-unsubscribe"]).toBe("<https://example.com/u/abc>");
    expect(got.headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
  });

  it("treats a rejected recipient as permanent", async () => {
    const p = createSmtpProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "" }, from);
    const r = await p.send(mail("nobody@example.com"));
    expect(r).toMatchObject({ ok: false, permanent: true });
  });

  it("treats a 4xx reply as temporary", async () => {
    const flaky = await startFakeSmtp({ failNext: 1 });
    const p = createSmtpProvider({ kind: "smtp", host: "127.0.0.1", port: flaky.port, secure: false, user: "", password: "" }, from);
    expect(await p.send(mail("ana@example.com"))).toMatchObject({ ok: false, permanent: false });
    await flaky.stop();
  });

  it("treats a server that is down as temporary", async () => {
    const p = createSmtpProvider({ kind: "smtp", host: "127.0.0.1", port: 1, secure: false, user: "", password: "" }, from);
    expect(await p.send(mail("ana@example.com"))).toMatchObject({ ok: false, permanent: false });
  });
});

describe("SES provider", () => {
  const sesError = (name: string, status = 400) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
  const withClient = (fn: () => Promise<unknown>) =>
    createSesProvider({ kind: "ses", region: "eu-west-1", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "x" }, from, { send: fn } as never);

  it("returns the message id", async () => {
    expect(await withClient(async () => ({ MessageId: "m-1" })).send(mail("a@example.com"))).toEqual({ ok: true, messageId: "m-1" });
  });
  it("a key that may only send passes the check, a wrong key does not", async () => {
    const check = (name: string) => withClient(async () => { throw sesError(name, 403); }).verify();
    expect(await check("AccessDeniedException")).toEqual({ ok: true });
    for (const name of ["UnrecognizedClientException", "InvalidSignatureException", "SignatureDoesNotMatch"]) expect(await check(name)).toEqual({ ok: false, error: name });
  });
  it("maps throttling to temporary", async () => {
    const r = await withClient(async () => { throw sesError("ThrottlingException"); }).send(mail("a@example.com"));
    expect(r).toMatchObject({ ok: false, permanent: false });
  });
  it("maps a server error to temporary", async () => {
    const r = await withClient(async () => { throw sesError("InternalFailure", 500); }).send(mail("a@example.com"));
    expect(r).toMatchObject({ ok: false, permanent: false });
  });
  it("maps MessageRejected to permanent", async () => {
    const r = await withClient(async () => { throw sesError("MessageRejected"); }).send(mail("a@example.com"));
    expect(r).toMatchObject({ ok: false, permanent: true });
  });
});

describe("saveProvider", () => {
  beforeEach(resetDb);

  it("stores no plaintext secret", async () => {
    await saveProvider({ kind: "smtp", host: "smtp.example.com", port: 587, secure: false, user: "u", password: "hunter2-very-secret", ...from, ratePerSecond: 5 });
    const [row] = await db.select().from(connections);
    expect(row.secret).not.toContain("hunter2-very-secret");
    expect(JSON.stringify(row.config)).not.toContain("hunter2");
    expect(row.config).not.toHaveProperty("password");
    const active = await getActiveProvider();
    expect(active).toMatchObject({ kind: "smtp", fromEmail: "shop@example.com", ratePerSecond: 5 });
  });

  it("keeps exactly one active provider", async () => {
    await saveProvider({ kind: "smtp", host: "smtp.example.com", port: 587, secure: false, user: "u", password: "p1-secret", ...from, ratePerSecond: 5 });
    await saveProvider({ kind: "ses", region: "eu-west-1", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "s-secret", ...from, ratePerSecond: 14 });
    const rows = await db.select().from(connections).where(eq(connections.active, true));
    expect(rows).toHaveLength(1);
    expect(rows[0].connector).toBe("ses");
    expect((await getActiveProvider())?.kind).toBe("ses");
  });

  it("keeps the saved secret when the new one is left empty", async () => {
    await saveProvider({ kind: "smtp", host: "smtp.example.com", port: 587, secure: false, user: "u", password: "keep-me-secret", ...from, ratePerSecond: 5 });
    await saveProvider({ kind: "smtp", host: "smtp2.example.com", port: 587, secure: false, user: "u", password: "", ...from, ratePerSecond: 5 });
    const [row] = await db.select().from(connections).where(eq(connections.active, true));
    const { decryptSecret } = await import("@/lib/crypto");
    expect(decryptSecret(row.secret)).toBe("keep-me-secret");
    expect(row.config).toMatchObject({ host: "smtp2.example.com" });
  });

  it("saves an SMTP server that needs no login and sends through it", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", ...from, ratePerSecond: 5 });
      const active = await getActiveProvider();
      expect((await active!.provider.send(mail("ana@example.com"))).ok).toBe(true);
      expect(smtp.messages).toHaveLength(1);
    } finally {
      await smtp.stop();
    }
  });

  it("asks for the password when a username is given without one", async () => {
    await expect(
      saveProvider({ kind: "smtp", host: "smtp.example.com", port: 587, secure: false, user: "u", password: "", ...from, ratePerSecond: 5 }),
    ).rejects.toThrow("Enter the SMTP password.");
  });

  it("returns null when nothing is connected", async () => {
    expect(await getActiveProvider()).toBeNull();
  });
});

describe("failures that are not about the recipient", () => {
  it("SMTP: a rejected login is an account problem, not a failed recipient", async () => {
    const smtp = await startFakeSmtp({ rejectLogin: true });
    try {
      const p = createSmtpProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "shop", password: "wrong-one" }, from);
      expect(await p.send(mail("ana@example.com"))).toMatchObject({ ok: false, permanent: false, scope: "account" });
    } finally {
      await smtp.stop();
    }
  });

  it("SMTP: a connection lost after the message was transmitted has an unknown outcome", async () => {
    const smtp = await startFakeSmtp({ dropOnData: 1 });
    try {
      const p = createSmtpProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "" }, from);
      expect(await p.send(mail("ana@example.com"))).toMatchObject({ ok: false, permanent: false, scope: "unknown" });
    } finally {
      await smtp.stop();
    }
  });

  it("SES: a suspended account is an account problem; a timeout has an unknown outcome", async () => {
    const failing = (name: string) => ({
      send: async () => {
        throw Object.assign(new Error(name), { name });
      },
    });
    const cfg = { kind: "ses" as const, region: "eu-west-1", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "s" };
    expect(await createSesProvider(cfg, from, failing("AccountSuspendedException")).send(mail("ana@example.com"))).toMatchObject({ ok: false, permanent: false, scope: "account" });
    expect(await createSesProvider(cfg, from, failing("TimeoutError")).send(mail("ana@example.com"))).toMatchObject({ ok: false, permanent: false, scope: "unknown" });
  });
});
