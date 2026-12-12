// Checks an audience filter. No database imports, so blocks can use it in browser code too.
import { z } from "zod";
import { CUSTOMER_GROUPS } from "@/lib/predictions/groups";
import type { Filter } from "./filter-types";

const MAX_DEPTH = 3;

/** "In the last N days": a whole number, up to ten years. */
const daysArg = z.number().int().min(1).max(3650);

const conditionSchema = z.union([

  z.object({ type: z.literal("field"), field: z.string().trim().min(1).max(100), op: z.enum(["equals", "not_equals", "contains"]), value: z.string().max(500) }).strict(),
  z.object({ type: z.literal("field"), field: z.string().trim().min(1).max(100), op: z.enum(["is_set", "is_not_set"]) }).strict(),
  z.object({ type: z.literal("tag"), op: z.enum(["has", "has_not"]), tag: z.string().trim().min(1).max(100) }).strict(),
  z.object({ type: z.literal("orders"), op: z.enum(["at_least", "at_most", "exactly"]), count: z.number().int().min(0).max(100_000), days: daysArg.optional() }).strict(),
  z.object({ type: z.literal("spent"), op: z.enum(["at_least", "at_most"]), amount: z.number().min(0).max(1_000_000_000_000), days: daysArg.optional() }).strict(),
  z.object({ type: z.literal("bought"), op: z.enum(["has", "has_not"]), product: z.string().regex(/^\d{1,20}$/), name: z.string().max(300).optional(), days: daysArg.optional() }).strict(),
  z.object({ type: z.literal("visited"), op: z.enum(["has", "has_not"]), days: daysArg }).strict(),
  z.object({ type: z.literal("viewed_product"), op: z.enum(["has", "has_not"]), text: z.string().trim().min(1).max(100), days: daysArg }).strict(),
  z.object({ type: z.literal("email"), op: z.enum(["opened", "clicked", "not_opened"]), days: daysArg }).strict(),
  z.object({ type: z.literal("quiet"), op: z.enum(["is", "is_not"]) }).strict(),
  z.object({ type: z.literal("added"), op: z.enum(["within", "before"]), days: daysArg }).strict(),
  z.object({ type: z.literal("churn_risk"), risk: z.enum(["low", "medium", "high"]) }).strict(),
  z.object({ type: z.literal("customer_group"), group: z.enum(CUSTOMER_GROUPS) }).strict(),
  z.object({ type: z.literal("next_order"), days: daysArg }).strict(),
  z.object({ type: z.literal("expected_spend"), min: z.number().min(0).max(1_000_000_000_000) }).strict(),
]);

const filterSchema: z.ZodType<Filter> = z.lazy(() =>
  z
    .object({
      version: z.literal(1),
      match: z.enum(["all", "any"]),
      conditions: z.array(z.union([conditionSchema, filterSchema])).max(50),
    })
    .strict(),
);

const depth = (f: Filter): number => 1 + Math.max(0, ...f.conditions.map((c) => ("conditions" in c ? depth(c) : 0)));

/** Validates unknown input as a Filter. Throws on a bad shape or nesting deeper than 3 groups. */
export function parseFilter(input: unknown): Filter {
  const f = filterSchema.parse(input);
  if (depth(f) > MAX_DEPTH) throw new Error(`Filters can nest at most ${MAX_DEPTH} groups deep.`);
  return f;
}
