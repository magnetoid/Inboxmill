// Without a shop, Inboxmill is a plain newsletter app: nothing that needs a shop is offered.
import { describe, expect, it } from "vitest";
import { SHOP_CONDITIONS } from "@/lib/contacts/filter-types";
import { SHOP_THINGS } from "@/lib/contacts/things";
import { SHOP_BLOCKS } from "@/lib/email/blocks";
import { STARTERS } from "@/lib/email/templates";
import { READY_FLOWS, readyFlows, shopFlow } from "@/lib/flows/library";
import { needsShop as needs, type Trigger } from "@/lib/flows/types";
import { CARDS, cardsFor, firstCards, SHOP_CARDS } from "@/lib/reports/cards";

const needsShop = (t: Trigger) => needs(t);

describe("flows without a shop", () => {
  it("knows which triggers need a shop", () => {
    expect(needsShop({ type: "subscribed" })).toBe(false);
    expect(needsShop({ type: "tag_added", tag: "x" })).toBe(false);
    expect(needsShop({ type: "date", field: "birthday", daysBefore: 0 })).toBe(false);
    expect(needsShop({ type: "event", name: "Started trial" })).toBe(false);
    expect(needsShop({ type: "order_placed" })).toBe(true);
    expect(needsShop({ type: "cart_abandoned", hours: 2 })).toBe(true);
    expect(needsShop({ type: "wishlist", days: 3 })).toBe(true);
    expect(needsShop({ type: "no_order", days: 90 })).toBe(true);
  });

  it("offers only the ready flows that work without a shop", () => {
    const ids = readyFlows(false).map((r) => r.id);
    expect(ids).toContain("welcome");
    expect(ids).toContain("goodbye");
    expect(ids).toContain("birthday");
    expect(ids).not.toContain("cart");
    expect(ids).not.toContain("confirmation");
    expect(ids).not.toContain("welcome_shop");
    for (const r of readyFlows(false)) expect(shopFlow(r)).toBe(false);
    expect(readyFlows(true)).toEqual(READY_FLOWS);
  });

  it("writes a welcome that fits any newsletter", () => {
    const welcome = READY_FLOWS.find((r) => r.id === "welcome")!;
    const text = JSON.stringify(welcome.parts);
    expect(text).not.toMatch(/shop|best sellers|buy/i);
    expect(text).not.toContain("products");
    expect(shopFlow(READY_FLOWS.find((r) => r.id === "welcome_shop")!)).toBe(true);
  });
});

describe("editor and filters without a shop", () => {
  it("lists the blocks that need a shop", () => {
    expect([...SHOP_BLOCKS].sort()).toEqual(["ask_review", "coupon", "order", "product", "products", "reviews"]);
  });

  it("lists the conditions that need a shop", () => {
    for (const c of ["orders", "spent", "bought", "category", "average_order", "place", "viewed_product", "customer_group", "moved_group", "churn_risk", "next_order", "expected_spend"]) expect(SHOP_CONDITIONS).toContain(c);
    for (const c of ["field", "tag", "email", "did", "segment", "engagement", "signup_form", "visited"]) expect(SHOP_CONDITIONS).not.toContain(c);
    expect(SHOP_THINGS).toContain("order");
    expect(SHOP_THINGS).not.toContain("email_open");
  });

  it("keeps the starter templates free of shop words", () => {
    expect(JSON.stringify(STARTERS)).not.toMatch(/shop/i);
  });
});

describe("reports without a shop", () => {
  it("starts with email and the audience", () => {
    const first = firstCards(false);
    expect(first[0]).toBe("email");
    expect(first).toContain("growth");
    for (const c of first) expect(SHOP_CARDS).not.toContain(c);
    expect(firstCards(true)).toContain("sales");
  });

  it("drops shop cards from a saved board, and keeps them with a shop", () => {
    expect(cardsFor(["sales", "growth", "products"], false)).toEqual(["growth"]);
    expect(cardsFor(["sales", "growth"], true)).toEqual(["sales", "growth"]);
    expect(cardsFor(["sales"], false)).toEqual(firstCards(false));
    expect(cardsFor([], true)).toEqual(firstCards(true));
  });

  it("names every card either way", () => {
    expect(CARDS.filter((c) => !SHOP_CARDS.includes(c)).length).toBeGreaterThanOrEqual(6);
  });
});
