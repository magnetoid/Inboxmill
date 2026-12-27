import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "./helpers/db";
import { startFakeSmtp } from "./helpers/smtp";
import { createOwner, getAuth, signIn } from "@/lib/auth";
import { allowIp, resetSiteLimits, TOTAL_PER_MINUTE } from "@/lib/site/limit";
import { saveProvider } from "@/lib/providers";

const PW = "correct horse battery";
const WRONG = "wrong password here";
const OWNER = "owner@example.com";
const TOO_MANY = { error: "Too many tries. Wait a minute and try again." };
const owner = () => createOwner({ name: "Test Owner", email: OWNER, password: PW });
// What a caller who reaches the app without a proxy can do: write any address into the header.
const invented = (n: number) => new Headers({ "x-forwarded-for": `203.0.113.${n % 250}` });
const post = (path: string, headers: Headers, body: object) => {
  headers.set("content-type", "application/json");
  return getAuth().handler(new Request(`${process.env.APP_URL}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
};
/** Uses up a total without the work behind each request: a password check alone takes a good part of a second. */
const useUp = (kind: "sign-in" | "password-reset", left: number) => {
  const total = TOTAL_PER_MINUTE[kind];
  for (let i = 0; i < total - left; i++) allowIp(`${kind}-total`, "*", total);
};

beforeEach(async () => {
  await resetDb();
  resetSiteLimits();
});

describe("sign-ins from invented addresses", () => {
  it("run into a limit, also when the last guess is right", async () => {
    await owner();
    useUp("sign-in", 3);
    for (let i = 0; i < 3; i++) expect(await signIn(OWNER, WRONG, invented(i))).toEqual({ error: "Email or password is wrong." });
    expect(await signIn(OWNER, PW, invented(3))).toEqual(TOO_MANY);
  });

  it("run into the same limit when they skip the form and post to /api/auth", async () => {
    await owner();
    useUp("sign-in", 3);
    for (let i = 0; i < 3; i++) expect((await post("/sign-in/email", invented(i), { email: OWNER, password: WRONG })).status).toBe(401);
    expect((await post("/sign-in/email", invented(3), { email: OWNER, password: PW })).status).toBe(429);
  });

  it("an address refused for its own tries does not use up everyone's sign-ins", async () => {
    await owner();
    useUp("sign-in", 11);
    // Half through the form, half around it: the same ten either way.
    for (let i = 0; i < 15; i++) {
      await signIn(OWNER, WRONG, invented(0));
      await post("/sign-in/email", invented(0), { email: OWNER, password: WRONG });
    }
    expect((await post("/sign-in/email", invented(0), { email: OWNER, password: PW })).status).toBe(429);
    expect(await signIn(OWNER, PW, invented(1))).toEqual({ ok: true });
  });

  it("do not lock out a browser the owner signed in with before", async () => {
    await owner();
    const first = await post("/sign-in/email", invented(1), { email: OWNER, password: PW });
    const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.includes("known_browser"));
    expect(cookie).toBeTruthy();
    useUp("sign-in", 0);
    const from = (n: number, c: string) => {
      const h = invented(n);
      h.set("cookie", c);
      return h;
    };
    // A stranger behind the same proxy has used up the tries of the address they share.
    for (let i = 0; i < 10; i++) allowIp("sign-in", "203.0.113.20", 10);
    expect(await signIn(OWNER, PW, invented(20))).toEqual(TOO_MANY);
    expect(await signIn(OWNER, PW, from(20, cookie!))).toEqual({ ok: true });
    expect(await signIn(OWNER, PW, invented(2))).toEqual(TOO_MANY);
    expect(await signIn(OWNER, PW, from(2, "better-auth.known_browser=made-up.signature"))).toEqual(TOO_MANY);
    expect(await signIn(OWNER, PW, from(3, cookie!))).toEqual({ ok: true });
    // The cookie is no free pass for guessing from many addresses.
    for (let i = 4; i < 13; i++) await signIn(OWNER, WRONG, from(i, cookie!));
    expect(await signIn(OWNER, PW, from(14, cookie!))).toEqual(TOO_MANY);
  });
});

describe("password reset emails", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  const ask = (n: number, email: string) => post("/request-password-reset", invented(n), { email, redirectTo: "/reset-password" });
  const sentAtLeast = async (n: number) => {
    await expect.poll(() => smtp.messages.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(n);
    await new Promise((r) => setTimeout(r, 500));
    return smtp.messages.length;
  };
  beforeEach(async () => {
    smtp ??= await startFakeSmtp({});
    smtp.messages.length = 0;
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await owner();
  });
  afterAll(async () => smtp?.stop());

  it("stop going out after a number a minute, and the answer stays the same", async () => {
    useUp("password-reset", 2);
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await (await ask(i, OWNER)).text());
    answers.push(await (await ask(5, "nobody@example.com")).text());
    expect(new Set(answers).size).toBe(1);
    expect(await sentAtLeast(2)).toBe(2);
  });

  it("go to one account a few times a minute, so nobody can use up everyone's by naming one", async () => {
    for (let i = 0; i < 9; i++) expect((await ask(i, OWNER)).status).toBe(200);
    expect(await sentAtLeast(5)).toBe(5);
    const total = TOTAL_PER_MINUTE["password-reset"];
    let left = 0;
    while (allowIp("password-reset-total", "*", total)) left++;
    expect(left).toBe(total - 5);
  });

  it("still go out after many tries with addresses that have no account", async () => {
    useUp("password-reset", 1);
    for (let i = 0; i < 5; i++) await ask(i, `nobody${i}@example.com`);
    await ask(5, OWNER);
    await expect.poll(() => smtp.messages.map((x) => x.to), { timeout: 30_000 }).toEqual([OWNER]);
  });

  it("are refused to an address that asks again and again, also around the form", async () => {
    for (let i = 0; i < 5; i++) expect((await ask(0, `nobody${i}@example.com`)).status).toBe(200);
    expect((await ask(0, OWNER)).status).toBe(429);
    expect((await ask(1, OWNER)).status).toBe(200);
  });
});
