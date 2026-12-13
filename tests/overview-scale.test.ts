import { describe, expect, it } from "vitest";
import { scaleOf } from "@/components/overview";

describe("the scale of the chart on Home", () => {
  it("starts at zero and holds every value, in whole steps for things one counts", () => {
    for (const high of [1, 3, 7, 11, 100, 1234, 98765]) {
      const { min, max } = scaleOf([0, high]);
      expect(min).toBe(0);
      expect(max).toBeGreaterThanOrEqual(high);
      expect(Number.isInteger(max / 4)).toBe(true);
      expect(max).toBeLessThanOrEqual(Math.max(4, high * 2.5));
    }
  });
  it("shows small amounts of money in parts", () => {
    expect(scaleOf([0, 0.5], false, false).max).toBeLessThan(1);
  });
  it("fits a level around its values, and keeps one that never moved off the floor", () => {
    const moved = scaleOf([1000, 1010, 1025], true);
    expect(moved.min).toBeGreaterThan(900);
    expect(moved.max).toBeGreaterThanOrEqual(1025);
    const still = scaleOf([50, 50, 50], true);
    expect(still.min).toBeLessThan(50);
    expect(still.max).toBeGreaterThan(50);
    expect(scaleOf([0, 0], true)).toEqual({ min: 0, max: 4 });
  });
});
