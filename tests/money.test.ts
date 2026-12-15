// Short amounts on chart axes: written the same on the server and in every browser.
import { describe, expect, it } from "vitest";
import { moneyShort } from "@/lib/money";

describe("moneyShort", () => {
  it("leaves out a decimal that says nothing", () => {
    expect(moneyShort(0, "EUR", "en")).toBe("€0");
    expect(moneyShort(4000, "EUR", "en")).toBe("€40");
    expect(moneyShort(200_000, "EUR", "en")).toBe("€2K");
  });

  it("keeps one that does", () => {
    expect(moneyShort(250, "EUR", "en")).toBe("€2.5");
    expect(moneyShort(150_000, "EUR", "en")).toBe("€1.5K");
  });
});
