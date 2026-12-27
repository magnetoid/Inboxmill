import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement, type ReactNode } from "react";
import { prerender } from "react-dom/static";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { NO_BRAND } from "@/lib/email/theme";
import type { Role } from "@/lib/roles";
import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";

const who = { id: "u1", email: "owner@example.com", name: "Owner", role: "owner" };
vi.mock("@/lib/session", () => ({ requireUser: async () => who }));
vi.mock("next/cache", async (original) => ({ ...(await original<object>()), revalidatePath: () => {} }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), usePathname: () => "/", useRouter: () => ({}) }));

// Loaded after the mocks: other test files share this module cache (isolate: false).
type Load = {
  actions: typeof import("@/app/(app)/settings/actions");
  settings: typeof import("@/app/(app)/settings/page");
  forms: typeof import("@/app/(app)/forms/page");
  home: typeof import("@/app/(app)/page");
  campaigns: typeof import("@/app/(app)/campaigns/page");
  newCampaign: typeof import("@/app/(app)/campaigns/list-client");
  campaign: typeof import("@/app/(app)/campaigns/[id]/page");
  role: typeof import("@/components/role");
  providers: typeof import("@/lib/providers");
  store: typeof import("@/lib/connectors/store");
  brand: typeof import("@/lib/email/brand");
  text: typeof import("@/lib/channels/settings");
  siteForms: typeof import("@/lib/site/forms");
  charts: typeof import("@/components/dashboard-charts");
  shell: typeof import("@/components/shell");
  reviews: typeof import("@/app/r/[token]/form");
};
let app: Load;
beforeAll(async () => {
  vi.resetModules();
  app = {
    actions: await import("@/app/(app)/settings/actions"),
    settings: await import("@/app/(app)/settings/page"),
    forms: await import("@/app/(app)/forms/page"),
    home: await import("@/app/(app)/page"),
    campaigns: await import("@/app/(app)/campaigns/page"),
    newCampaign: await import("@/app/(app)/campaigns/list-client"),
    campaign: await import("@/app/(app)/campaigns/[id]/page"),
    role: await import("@/components/role"),
    providers: await import("@/lib/providers"),
    store: await import("@/lib/connectors/store"),
    brand: await import("@/lib/email/brand"),
    text: await import("@/lib/channels/settings"),
    siteForms: await import("@/lib/site/forms"),
    charts: await import("@/components/dashboard-charts"),
    shell: await import("@/components/shell"),
    reviews: await import("@/app/r/[token]/form"),
  };
});
beforeEach(resetDb);
afterEach(() => {
  who.role = "owner";
  vi.unstubAllGlobals();
});
afterAll(() => {
  vi.doUnmock("@/lib/session");
  vi.doUnmock("next/cache");
  vi.doUnmock("next/navigation");
  vi.resetModules();
});

/** The page as the browser gets it, with the parts that wait for the database. */
async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  // React puts comments between pieces of text.
  return (await new Response(prelude as ReadableStream).text()).replace(/<!--.*?-->/g, "").replace(/&#x27;/g, "'");
}

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const from = { fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 10 };
const smtpTo = (port: number, user = "") => ({ kind: "smtp" as const, host: "127.0.0.1", port, secure: false, user, password: user && "secret", ...from });

describe("a test email that fails", () => {
  const failing = async () => (await app.actions.sendTestEmailAction())?.error ?? "";

  test("because the login is refused names the fields to check, then what the server said", async () => {
    const smtp = await startFakeSmtp({ rejectLogin: true });
    try {
      await app.providers.saveProvider(smtpTo(smtp.port, "shop"));
      expect(await failing()).toMatch(/^Your mail provider refused to send for you\. Check the server, the port, the username and the password\. .*The answer was: .*Invalid login/);
    } finally {
      await smtp.stop();
    }
  });

  test("because nothing answers there says to check the server and the port", async () => {
    await app.providers.saveProvider(smtpTo(1));
    expect(await failing()).toMatch(/^The test could not be sent\. Check the server, the port.*The answer was: .*ECONNREFUSED/);
  });

  test("because this email is refused does not send the owner to the password", async () => {
    const smtp = await startFakeSmtp({ rejectRecipients: [who.email] });
    try {
      await app.providers.saveProvider(smtpTo(smtp.port));
      const said = await failing();
      expect(said).toMatch(/^Your mail provider refused the test email\. .*from address.*The answer was: .*Mailbox unavailable/);
      expect(said).not.toMatch(/password|port/);
    } finally {
      await smtp.stop();
    }
  });

  test("with a broken line says that it may still arrive", async () => {
    const smtp = await startFakeSmtp({ dropOnData: 1 });
    try {
      await app.providers.saveProvider(smtpTo(smtp.port));
      // A server that hangs up on us looks the same, and then nothing will arrive.
      expect(await failing()).toMatch(/It may still arrive.*If it does not arrive: Check the server, the port, the username and the password\./);
    } finally {
      await smtp.stop();
    }
  });

  test("at a service with a key speaks of the key, never of a server or a port", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ Message: "Bad token {x}" }), { status: 401 }));
    await app.providers.saveProvider({ kind: "postmark", serverToken: "t", messageStream: "broadcast", ...from });
    const said = await failing();
    expect(said).toMatch(/Check the server API token.*The answer was: Postmark said 401: Bad token \{x\}/);
    expect(said).not.toMatch(/port|username/);
  });
});

describe("saving the mail provider", () => {
  const save = (extra: Record<string, string>) => app.actions.saveProviderAction(null, form({ kind: "smtp", host: "127.0.0.1", port: "1", user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: "10", ...extra }));

  test("says what to check when the details do not work", async () => {
    const r = await save({});
    expect(r?.ok).toBe("Saved.");
    expect(r?.warning).toMatch(/^Saved, but the check of these details failed\. Check the server, the port.*The answer was: .*ECONNREFUSED/);
    expect(await html(await app.settings.default())).toMatch(/The last check of these details failed\. Check the server, the port/);
  });

  test("keeps the plain sentence about a missing password", async () => {
    expect(await save({ user: "shop" })).toEqual({ error: "Enter the SMTP password." });
  });

  test("never shows a database error", async () => {
    // Postgres keeps no zero character in JSON.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await save({ fromName: "Shop\u0000x" });
    log.mockRestore();
    expect(r?.error).toMatch(/^Could not save/);
    expect(r?.error).not.toMatch(/insert|query|unicode/i);
  });
});

const ROOT = path.resolve(__dirname, "..");
const files = (dir: string): string[] => readdirSync(path.join(ROOT, dir)).flatMap((n) => (statSync(path.join(ROOT, dir, n)).isDirectory() ? files(`${dir}/${n}`) : [`${dir}/${n}`]));

describe("Settings", () => {
  test("starts with what a new owner needs, and every link to a part of it leads somewhere", async () => {
    const page = await html(await app.settings.default());
    const ids = [...page.matchAll(/<section id="([a-z]+)"/g)].map((x) => x[1]);
    expect(ids.slice(0, 3)).toEqual(["mail", "brand", "domains"]);
    expect(new Set(ids).size).toBe(ids.length);
    // Texts in the app say "above" and "below".
    expect(ids.indexOf("site")).toBeLessThan(ids.indexOf("customers"));
    expect(ids.indexOf("janus")).toBeLessThan(ids.indexOf("agents"));

    const row = page.match(/<nav[^>]*aria-label="Parts of this page".*?<\/nav>/)?.[0] ?? "";
    const jumps = [...row.matchAll(/href="#([a-z]+)"/g)].map((x) => x[1]);
    expect(jumps.slice(0, 3)).toEqual(["mail", "brand", "domains"]);
    const linked = [...files("app"), ...files("components"), ...files("lib")].filter((f) => /\.tsx?$/.test(f)).flatMap((f) => [...readFileSync(path.join(ROOT, f), "utf8").matchAll(/\/settings#([a-z]+)/g)].map((x) => x[1]));
    const within = [...page.matchAll(/href="#([a-z]+)"/g)].map((x) => x[1]);
    expect(linked.length).toBeGreaterThan(3);
    expect([...jumps, ...within, ...linked].filter((id) => !ids.includes(id))).toEqual([]);
  });

  test("shows an editor no links to parts they do not have", async () => {
    who.role = "editor";
    const page = await html(await app.settings.default());
    expect(page).toContain('<section id="team"');
    expect(page).not.toContain('href="#');
  });

  test("is opened at the mail provider from Home and from the header", async () => {
    await app.brand.saveBrand(NO_BRAND);
    const home = await html(await app.home.default({ searchParams: Promise.resolve({}) }));
    expect(home).toMatch(/such as Postmark, Resend, Mailgun, SendGrid, Amazon SES or any SMTP server.*?href="\/settings#mail"/);
    const header = await html(createElement(app.shell.Shell, { owner: { name: "Owner", email: who.email, role: "owner" }, sending: "no", children: null }));
    expect(header).toMatch(/href="\/settings#mail"[^]*Connect a mail provider/);
  });
});

describe("New campaign", () => {
  const sid = `AC${"0".repeat(32)}`;
  const connect = (smsFrom: string, whatsappFrom: string) => app.text.saveTextSettings({ accountSid: sid, authToken: "x", smsFrom, whatsappFrom });
  /** What the button on the campaigns page knows. */
  const ways = async () => {
    const { textWays } = await import("@/components/new-campaign");
    return textWays();
  };
  const dialog = async (role: Role = "owner") => html(createElement(app.role.RoleProvider, { role, children: createElement(app.newCampaign.SendAs, { text: await ways() }) }));

  test("offers email only, and says where to connect the rest, when no text service is connected", async () => {
    const shown = await dialog();
    expect(shown).not.toMatch(/value="sms"|value="whatsapp"/);
    expect(shown).toMatch(/To send SMS or WhatsApp too.*href="\/settings#text"/);
    expect(shown).not.toContain("right now");
  });

  test("sends an editor to the owner: the part of Settings for text messages is not theirs", async () => {
    const none = await dialog("editor");
    expect(none).toContain("To send SMS or WhatsApp too, the owner or an admin has to set up text messages.");
    expect(none).not.toContain("/settings");
    await connect("+15005550006", "");
    const sms = await dialog("editor");
    expect(sms).toMatch(/value="sms"/);
    expect(sms).toContain("WhatsApp needs a sender number first. The owner or an admin can add it.");
    expect(sms).not.toContain("/settings");
  });

  test("tells someone whose text campaigns are still there that the connection is gone", async () => {
    await db.insert(campaigns).values({ name: "Sale", channel: "sms" });
    const shown = await dialog();
    expect(shown).not.toMatch(/value="sms"/);
    expect(shown).toMatch(/not connected right now.*href="\/settings#text"/);
  });

  test("offers each channel that has a number to send from", async () => {
    await connect("+15005550006", "");
    const sms = await dialog();
    expect(sms).toMatch(/value="email"/);
    expect(sms).toMatch(/value="sms"/);
    expect(sms).not.toMatch(/value="whatsapp"/);
    expect(sms).toMatch(/WhatsApp needs a sender number.*href="\/settings#text"/);
    await connect("+15005550006", "+15005550007");
    const both = await dialog();
    expect(both).toMatch(/value="whatsapp"/);
    expect(both).not.toContain("/settings#text");
  });

  test("is on the campaigns page", async () => {
    expect(await html(await app.campaigns.default({ searchParams: Promise.resolve({}) }))).toMatch(/New campaign<\/button>/);
  });
});

describe("The page of a scheduled campaign", () => {
  const shown = async (recipientsFixedAt: Date | null) => {
    const [c] = await db.insert(campaigns).values({ name: "Sale", subject: "Sale", status: "scheduled", scheduledAt: new Date(Date.now() + 86_400_000), recipientsFixedAt }).returning();
    return html(await app.campaign.default({ params: Promise.resolve({ id: c.id }), searchParams: Promise.resolve({}) } as never));
  };
  test("says whether someone who subscribes now still gets it", async () => {
    expect(await shown(null)).toContain("anyone who subscribes before then is included");
    const fixed = await shown(new Date());
    expect(fixed).toContain("The recipients were fixed when the campaign was approved, so nobody who subscribes after that is included.");
    expect(fixed).not.toContain("anyone who subscribes before then");
  });
});

describe("Forms", () => {
  const buttons = (page: string, name: string) => page.match(new RegExp(`${name}</button>`, "g"))?.length ?? 0;
  test("with nothing on it offers a form and a landing page, which needs no website", async () => {
    const page = await html(await app.forms.default());
    const panel = page.match(/No forms yet\..*?<\/section>/)?.[0] ?? "";
    expect(panel).toMatch(/you need no website/);
    expect([buttons(panel, "New form"), buttons(panel, "New page")]).toEqual([1, 1]);
    // One of each on the whole page.
    expect([buttons(page, "New form"), buttons(page, "New page")]).toEqual([1, 1]);
  });
  test("with a form keeps one button of each kind", async () => {
    await app.siteForms.createForm({ name: "Popup", kind: "popup" });
    const page = await html(await app.forms.default());
    expect([buttons(page, "New form"), buttons(page, "New page")]).toEqual([1, 1]);
  });
});

test("the growth chart has its numbers in a table", async () => {
  const shown = await html(createElement(app.charts.GrowthBars, { weeks: [{ week: "2 Nov", joined: 12, left: 3 }] }));
  expect(shown).toMatch(/<table.*<th[^>]*>2 Nov<\/th><td[^>]*>12<\/td><td[^>]*>3<\/td>/);
  expect(shown).toMatch(/<summary/);
  expect(shown).not.toContain('role="img"');
});

test("an empty star has another shape than a chosen one, in a colour that can be seen", async () => {
  const item = { product: "p", name: "Tea", image: null, mine: null };
  const shown = await html(createElement(app.reviews.Reviews, { token: "t", name: "Ana", items: [item], thanked: null, open: "p", stars: 2 }));
  expect(shown.match(/★/g)).toHaveLength(2);
  expect(shown.match(/<span[^>]*text-muted[^>]*>☆/g)).toHaveLength(3);
});
