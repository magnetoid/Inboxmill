import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import nextConfig from "@/next.config";

const fixed = async (path: string) => (await unstable_getResponseFromNextConfig({ url: `https://mail.example.com${path}`, nextConfig })).headers;

const was = process.env.APP_URL;
/** The proxy as it starts with this APP_URL: the settings are read once. */
async function proxyAt(appUrl: string) {
  vi.resetModules();
  process.env.APP_URL = appUrl;
  const [{ proxy }, { closePools }] = [await import("@/proxy"), await import("@/db/pools")];
  return { proxy, closePools };
}
afterEach(() => {
  process.env.APP_URL = was;
});
afterAll(() => vi.resetModules());

describe("headers on every answer", () => {
  it("protects the app's own screens", async () => {
    for (const path of ["/", "/sign-in", "/campaigns/1/edit", "/settings", "/account", "/u/abc", "/audience", "/media", "/pages", "/reviews"]) {
      const h = await fixed(path);
      expect([path, h.get("x-content-type-options"), h.get("referrer-policy"), h.get("x-frame-options")]).toEqual([path, "nosniff", "strict-origin-when-cross-origin", "SAMEORIGIN"]);
    }
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  it("leaves alone what others load, and what sets its own", async () => {
    // Next keeps the value set here over the one a route sets, so these may not get one.
    for (const path of ["/s.js", "/inboxmill-sw.js", "/api/site/forms", "/p/spring", "/m/1/tea.jpg", "/a/token"]) {
      const h = await fixed(path);
      expect([path, h.get("x-content-type-options"), h.get("referrer-policy"), h.get("x-frame-options")]).toEqual([path, "nosniff", null, null]);
    }
  });

  it("asks for HTTPS only when the app's address is https, decided when it runs", async () => {
    const at = (host: string, path = "/sign-in") => new NextRequest(`http://${host}${path}`, { headers: { host } });
    const safe = await proxyAt("https://mail.example.com");
    try {
      // A page, a redirect to sign-in, and an address nobody has.
      for (const [host, path] of [["mail.example.com", "/sign-in"], ["mail.example.com", "/campaigns"], ["nobody.mail.example.com", "/"]])
        expect((await safe.proxy(at(host, path))).headers.get("strict-transport-security")).toBe("max-age=31536000");
    } finally {
      await safe.closePools();
    }
    const plain = await proxyAt("http://localhost:3999");
    try {
      expect((await plain.proxy(at("localhost:3999"))).headers.get("strict-transport-security")).toBeNull();
    } finally {
      await plain.closePools();
    }
  });
});
