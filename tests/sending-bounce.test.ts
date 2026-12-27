import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, sends, suppressions } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import * as providers from "@/lib/providers";
import { deleteContact } from "@/lib/contacts/service";
import { classifySmtpError } from "@/lib/providers/smtp";
import { createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { stopBoss } from "@/lib/queue";

const refusal = (responseCode: number, text: string, command = "RCPT TO") => Object.assign(new Error(`Can't send mail - all recipients were rejected: ${responseCode} ${text}`), { responseCode, command, response: `${responseCode} ${text}` });

describe("an address the mail server says does not exist", () => {
  it("is told apart from every other refusal", () => {
    expect(classifySmtpError(refusal(550, "Mailbox unavailable"))).toMatchObject({ permanent: true, recipient: true });
    expect(classifySmtpError(refusal(550, "5.1.1 The email account that you tried to reach does not exist"))).toMatchObject({ permanent: true, recipient: true });
    expect(classifySmtpError(refusal(551, "User not local"))).toMatchObject({ permanent: true, recipient: true });
    expect(classifySmtpError(refusal(553, "5.1.3 Bad address"))).toMatchObject({ permanent: true, recipient: true });
    expect(classifySmtpError(refusal(550, "<blackfuller@example.com>: no such user"))).toMatchObject({ permanent: true, recipient: true });
    for (const text of ["<x@example.com>: Recipient address rejected: User unknown in virtual mailbox table", "5.1.1 <x@example.com>: Recipient address rejected: User unknown in relay recipient table", "Requested action not taken: mailbox unavailable", "Unknown user", "No such recipient here", "Invalid recipient", "5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup", "#5.1.0 Unknown recipient"])
      expect(classifySmtpError(refusal(550, text)), text).toMatchObject({ permanent: true, recipient: true });
    expect(classifySmtpError(refusal(550, "5.1.1 The email account that you tried to reach does not exist. Please try double-checking the recipient's email address for typos or unnecessary spaces. For more information, go to https://support.google.com/mail/?p=NoSuchUser a1-2b3c.45 - gsmtp"))).toMatchObject({ recipient: true });
    // Policy, a full mailbox, or the message itself: the address may be fine.
    for (const e of [
      refusal(550, "5.7.1 Relaying denied"),
      refusal(550, "5.7.1 Service unavailable; client host blocked using a blocklist"),
      refusal(550, "5.2.2 Mailbox full"),
      refusal(550, "relay not permitted"),
      refusal(550, "Access denied"),
      refusal(550, "Your address 5.1.2.3 is blocked"),
      refusal(553, "sorry, that domain isn't in my list of allowed rcpthosts (#5.7.1)"),
      refusal(553, "5.1.8 Sender address rejected: Domain not found"),
      refusal(552, "Mailbox full"),
      refusal(554, "Transaction failed"),
      refusal(550, "Message rejected as spam", "DATA"),
      refusal(450, "Mailbox busy"),
      // About the sender. Many servers hold that back until they are told the recipient.
      refusal(550, "Sender verify failed"),
      refusal(550, "Verification failed for <shop@example.com>\n550-No such user here\n550 Sender verify failed"),
      refusal(550, "5.1.0 <shop@example.com>: Sender address rejected: User unknown in virtual mailbox table"),
      refusal(550, "5.1.1 <shop@example.com>: Sender address rejected: undeliverable address"),
      refusal(550, "5.1.0 Address rejected"),
      refusal(550, "Invalid envelope from address"),
      refusal(550, "SMTP AUTH is required for message submission"),
      refusal(550, "Unknown user, please log in first"),
      refusal(550, "From address does not exist"),
      refusal(550, "The From address is invalid"),
      refusal(550, "Return address does not exist"),
      refusal(550, "5.1.1 Return address does not exist"),
      refusal(550, "Invalid return-path address"),
      refusal(550, "Your account is unavailable"),
      refusal(550, "No such domain"),
      refusal(550, "Rejected: SPF fail"),
      refusal(550, "IP address not found in reverse DNS"),
      // Only for now
      refusal(550, "Mailbox temporarily unavailable"),
      refusal(550, "Mailbox unavailable, try again later"),
      refusal(550, "Mailbox currently unavailable, please retry"),
      refusal(550, "Account suspended, mailbox unavailable"),
      refusal(550, "Mailbox unavailable due to maintenance"),
      // Limits and house rules
      refusal(550, "Domain example.com has exceeded the max emails per hour (100/100 (100%)) allowed. Message discarded."),
      refusal(550, "5.1.1 Daily sending limit exceeded, mailbox unavailable"),
      refusal(550, "Administrative prohibition"),
      refusal(550, "Service unavailable"),
      refusal(550, "Unknown error"),
      refusal(550, "Rejected"),
      refusal(550, ""),
    ]) {
      expect(classifySmtpError(e).ok).toBe(false);
      expect("recipient" in classifySmtpError(e), e.message).toBe(false);
    }
  });

  it("is not taken from a reply that names someone else", () => {
    const of = (text: string) => classifySmtpError(Object.assign(refusal(550, text), { rejected: ["ana@example.com"] }));
    expect(of("<shop@example.com>: User unknown")).not.toHaveProperty("recipient");
    expect(of("5.1.1 <Ana@example.com>: User unknown")).toMatchObject({ recipient: true });
    expect(of("5.1.1 User unknown")).toMatchObject({ recipient: true });
  });

  describe("in a campaign", () => {
    let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
    beforeEach(resetDb);
    afterEach(() => smtp?.stop());
    afterAll(stopBoss);

    async function send() {
      const c = await updateCampaign((await createCampaign("News")).id, { subject: "Hello", blocks: [{ id: "t", type: "text", text: "Hi." }] });
      const started = await startCampaign(c.id);
      await runCampaign(c.id, { sleep: async () => {} });
      return { id: c.id, started };
    }

    it("only the refused address is blocked when the person has a new one by now", async () => {
      smtp = await startFakeSmtp({ rejectRecipients: ["old@example.com"] });
      await providers.saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const moved = await makeContact({ email: "old@example.com" });
      const c = await updateCampaign((await createCampaign("News")).id, { subject: "Hello", blocks: [{ id: "t", type: "text", text: "Hi." }] });
      await startCampaign(c.id);
      await db.update(contacts).set({ email: "new@example.com" }).where(eq(contacts.id, moved.id));
      await runCampaign(c.id, { sleep: async () => {} });
      expect((await db.select().from(sends).where(eq(sends.contactId, moved.id)))[0].status).toBe("bounced");
      expect((await db.select().from(contacts).where(eq(contacts.id, moved.id)))[0].status).toBe("subscribed");
      expect((await db.select().from(suppressions)).map((x) => x.email)).toEqual(["old@example.com"]);
    });

    it("is blocked, and the others still get theirs, when the contact is deleted at that moment", async () => {
      const gone = await makeContact({ email: "gone@example.com" });
      await makeContact({ email: "here@example.com" });
      const got: string[] = [];
      vi.spyOn(providers, "getActiveProvider").mockResolvedValue({
        provider: {
          send: async ({ to }: { to: string }) => {
            if (to !== "gone@example.com") return got.push(to), { ok: true as const, messageId: "1" };
            await deleteContact(gone.id);
            return { ok: false as const, permanent: true, recipient: true as const, error: "550 5.1.1 <gone@example.com>: no such user" };
          },
        },
        fromName: "Shop",
        fromEmail: "shop@example.com",
        ratePerSecond: 1000,
      } as never);
      try {
        const { id } = await send();
        expect(got).toEqual(["here@example.com"]);
        expect((await db.select({ status: sends.status }).from(sends).where(eq(sends.campaignId, id))).map((s) => s.status).sort()).toEqual(["bounced", "sent"]);
        expect(JSON.stringify(await db.select().from(sends))).not.toContain("gone@example.com");
        expect(await db.select({ email: suppressions.email, reason: suppressions.reason }).from(suppressions)).toEqual([{ email: "gone@example.com", reason: "bounced" }]);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it.each([
      ["refused for good", { permanent: true }],
      ["to be tried again", { permanent: false }],
      ["cut off", { permanent: false, scope: "unknown" as const }],
    ])("leaves no address behind when the contact is deleted while their email is %s", async (_, how) => {
      const gone = await makeContact({ email: "gone@example.com" });
      vi.spyOn(providers, "getActiveProvider").mockResolvedValue({
        provider: {
          send: async () => {
            await deleteContact(gone.id);
            return { ok: false as const, error: "Not taken: <gone@example.com>", ...how };
          },
        },
        fromName: "Shop",
        fromEmail: "shop@example.com",
        ratePerSecond: 1000,
      } as never);
      try {
        await send();
        const rows = await db.select().from(sends);
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain("gone@example.com");
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("is marked as bounced, and the next campaign leaves it out", async () => {
      smtp = await startFakeSmtp({ rejectRecipients: ["gone@example.com"] });
      await providers.saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const gone = await makeContact({ email: "gone@example.com" });
      const here = await makeContact({ email: "here@example.com" });

      const first = await send();
      expect(first.started).toEqual({ ok: true, recipients: 2 });
      expect(smtp.messages.map((x) => x.to)).toEqual(["here@example.com"]);
      const [row] = await db.select().from(sends).where(eq(sends.contactId, gone.id));
      expect(row.status).toBe("bounced");
      expect(row.error).toContain("550");
      expect(row.sentAt).not.toBeNull(); // the warnings about bounces look at it
      expect((await db.select().from(contacts).where(eq(contacts.id, gone.id)))[0].status).toBe("bounced");
      expect((await db.select().from(contacts).where(eq(contacts.id, here.id)))[0].status).toBe("subscribed");
      expect(await db.select({ email: suppressions.email, reason: suppressions.reason }).from(suppressions)).toEqual([{ email: "gone@example.com", reason: "bounced" }]);

      const second = await send();
      expect(second.started).toEqual({ ok: true, recipients: 1 });
      expect(smtp.messages.map((x) => x.to)).toEqual(["here@example.com", "here@example.com"]);
      expect(await db.select().from(sends).where(eq(sends.contactId, gone.id))).toHaveLength(1);
    });
  });
});
