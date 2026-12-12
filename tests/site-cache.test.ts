import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "./helpers/db";

describe("the list of the owner's sites", () => {
  beforeEach(resetDb);

  it("is current at once everywhere, though each part of the app loads its own copy of the code", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const page = await import("@/lib/site/sites");
      vi.resetModules();
      const endpoint = await import("@/lib/site/sites");
      expect(endpoint.addSite).not.toBe(page.addSite);
      expect(await endpoint.isOwnSite("https://tea.example.com/x")).toBe(false);
      await page.addSite("tea.example.com");
      expect(await endpoint.isOwnSite("https://tea.example.com/x")).toBe(true);
      await page.removeSite("tea.example.com");
      expect(await endpoint.isOwnSite("https://tea.example.com/x")).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
