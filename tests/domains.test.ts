import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sendingDomains } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { checkDomain, type Resolver } from "@/lib/domains/check";
import { addDomain, listDomains, recheckDue, removeDomain } from "@/lib/domains/service";

/** A stand-in for DNS: name → TXT strings. A thrown code stands for a failed lookup. */
const dns = (records: Record<string, string[] | string>): Resolver => ({
  async resolveTxt(name) {
    const r = records[name];
    if (typeof r === "string") throw Object.assign(new Error(r), { code: r });
    if (!r) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return r.map((t) => [t]);
  },
});
const good = {
  "mail.shop.com": ["v=spf1 include:mailgun.org ~all", "google-site-verification=abc"],
  "k1._domainkey.mail.shop.com": ["k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC"],
  "_dmarc.mail.shop.com": ["v=DMARC1; p=quarantine; rua=mailto:d@shop.com"],
};

describe("checking a domain", () => {
  it("passes a domain with SPF, a DKIM key under the given name, and DMARC", async () => {
    const r = await checkDomain("mail.shop.com", "k1", dns(good));
    expect(r.status).toBe("pass");
    expect([r.spf.status, r.dkim.status, r.dmarc.status]).toEqual(["pass", "pass", "pass"]);
    expect(r.spf.record).toBe("v=spf1 include:mailgun.org ~all");
  });

  it("finds a DKIM key under a common name when none is given", async () => {
    const r = await checkDomain("mail.shop.com", null, dns({ ...good, "k1._domainkey.mail.shop.com": undefined as never, "s1._domainkey.mail.shop.com": ["v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GN"] }));
    expect(r.dkim).toMatchObject({ status: "pass", selector: "s1" });
  });

  it("warns when no DKIM key is found under a common name, and fails when the given name has none", async () => {
    const without = { ...good, "k1._domainkey.mail.shop.com": undefined as never };
    expect((await checkDomain("mail.shop.com", null, dns(without))).dkim.status).toBe("warn");
    expect((await checkDomain("mail.shop.com", "k1", dns(without))).dkim.status).toBe("fail");
    expect((await checkDomain("mail.shop.com", "k1", dns({ ...good, "k1._domainkey.mail.shop.com": ["v=DKIM1; p="] }))).dkim.status).toBe("fail");
  });

  it("fails two SPF records, and warns on none or one that lets anyone send", async () => {
    expect((await checkDomain("mail.shop.com", "k1", dns({ ...good, "mail.shop.com": ["v=spf1 a ~all", "v=spf1 mx ~all"] }))).spf.status).toBe("fail");
    expect((await checkDomain("mail.shop.com", "k1", dns({ ...good, "mail.shop.com": ["other"] }))).spf.status).toBe("warn");
    expect((await checkDomain("mail.shop.com", "k1", dns({ ...good, "mail.shop.com": ["v=spf1 +all"] }))).spf.status).toBe("warn");
  });

  it("fails without DMARC, and passes a policy of none with a note", async () => {
    const none = await checkDomain("mail.shop.com", "k1", dns({ ...good, "_dmarc.mail.shop.com": undefined as never }));
    expect([none.dmarc.status, none.status]).toEqual(["fail", "fail"]);
    const watch = await checkDomain("mail.shop.com", "k1", dns({ ...good, "_dmarc.mail.shop.com": ["v=DMARC1; p=none"] }));
    expect(watch.dmarc).toMatchObject({ status: "pass", policy: "none" });
    expect(watch.dmarc.note).toMatch(/only reports/);
  });

  it("says it could not check when DNS does not answer, rather than calling it missing", async () => {
    const r = await checkDomain("mail.shop.com", "k1", dns({ ...good, "_dmarc.mail.shop.com": "ETIMEOUT" }));
    expect([r.dmarc.status, r.status]).toEqual(["unknown", "unknown"]);
  });
});

describe("the owner's domains", () => {
  beforeEach(resetDb);

  it("adds a domain cleaned up, checks it at once, and refuses junk and doubles", async () => {
    const d = await addDomain({ name: "  Mail.Shop.com. ", selector: "K1" }, dns(good));
    expect(d).toMatchObject({ name: "mail.shop.com", dkimSelector: "k1", status: "pass" });
    await expect(addDomain({ name: "mail.shop.com" }, dns(good))).rejects.toThrow("already");
    await expect(addDomain({ name: "not a domain" }, dns(good))).rejects.toThrow("Enter a domain");
    await expect(addDomain({ name: "https://shop.com/x" }, dns(good))).rejects.toThrow("Enter a domain");
    expect((await listDomains()).map((x) => x.name)).toEqual(["mail.shop.com"]);
  });

  it("checks again those not checked for a day, a few at a time", async () => {
    const d = await addDomain({ name: "mail.shop.com", selector: "k1" }, dns({}));
    expect(d.status).toBe("fail");
    await db.update(sendingDomains).set({ checkedAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(sendingDomains.id, d.id));
    expect(await recheckDue(dns(good))).toBe(1);
    expect((await listDomains())[0].status).toBe("pass");
    expect(await recheckDue(dns(good))).toBe(0);
    await removeDomain(d.id);
    expect(await listDomains()).toEqual([]);
  });
});
