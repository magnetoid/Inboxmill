// Checks an audience filter. No database imports, so blocks can use it in browser code too.
import { z } from "zod";
import { CUSTOMER_GROUPS } from "@/lib/predictions/groups";
import type { Filter } from "./filter-types";
import { PROPERTY_OPS, THING_KEYS, THINGS } from "./things";

const MAX_DEPTH = 3;

/** "In the last N days": a whole number, up to ten years. */
const daysArg = z.number().int().min(1).max(3650);

const idArg = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i).toLowerCase();
const amountArg = z.number().min(0).max(1_000_000_000_000);
const whereSchema = z
  .object({ property: z.string().trim().min(1).max(100), op: z.enum(PROPERTY_OPS), value: z.string().trim().min(1).max(300) })
  .strict()
  .refine((w) => !(w.op === "at_least" || w.op === "at_most") || /^-?\d{1,15}(\.\d{1,6})?$/.test(w.value), "That needs a number.");
const didSchema = z
  .object({
    type: z.literal("did"),
    what: z.enum(THING_KEYS),
    name: z.string().trim().min(1).max(100).optional(),
    op: z.enum(["at_least", "at_most", "exactly"]),
    count: z.number().int().min(0).max(100_000),
    days: daysArg.optional(),
    where: z.array(whereSchema).max(3).optional(),
  })
  .strict()
  .refine((c) => (c.what === "custom") === !!c.name, "Your own event needs its name, and nothing else has one.")
  .refine((c) => !(c.op === "at_least" && c.count === 0), "At least 0 times is everyone.")
  .refine((c) => (c.where ?? []).every((w) => !THINGS[c.what].properties || (THINGS[c.what].properties as readonly string[]).includes(w.property)), "It has no such property.");

const conditionSchema = z.union([
  z.object({ type: z.literal("field"), field: z.string().trim().min(1).max(100), op: z.enum(["equals", "not_equals", "contains"]), value: z.string().max(500) }).strict(),
  z.object({ type: z.literal("field"), field: z.string().trim().min(1).max(100), op: z.enum(["is_set", "is_not_set"]) }).strict(),
  z.object({ type: z.literal("tag"), op: z.enum(["has", "has_not"]), tag: z.string().trim().min(1).max(100) }).strict(),
  z.object({ type: z.literal("orders"), op: z.enum(["at_least", "at_most", "exactly"]), count: z.number().int().min(0).max(100_000), days: daysArg.optional() }).strict(),
  z.object({ type: z.literal("spent"), op: z.enum(["at_least", "at_most"]), amount: z.number().min(0).max(1_000_000_000_000), days: daysArg.optional() }).strict(),
  z.object({ type: z.literal("bought"), op: z.enum(["has", "has_not"]), product: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), name: z.string().max(300).optional(), days: daysArg.optional() }).strict(),
  z.object({ type: z.literal("visited"), op: z.enum(["has", "has_not"]), days: daysArg }).strict(),
  z.object({ type: z.literal("viewed_product"), op: z.enum(["has", "has_not"]), text: z.string().trim().min(1).max(100), days: daysArg }).strict(),
  z.object({ type: z.literal("email"), op: z.enum(["opened", "clicked", "not_opened"]), days: daysArg }).strict(),
  z.object({ type: z.literal("quiet"), op: z.enum(["is", "is_not"]) }).strict(),
  z.object({ type: z.literal("added"), op: z.enum(["within", "before"]), days: daysArg }).strict(),
  z.object({ type: z.literal("churn_risk"), risk: z.enum(["low", "medium", "high"]) }).strict(),
  z.object({ type: z.literal("customer_group"), group: z.enum(CUSTOMER_GROUPS) }).strict(),
  z.object({ type: z.literal("next_order"), days: daysArg }).strict(),
  z.object({ type: z.literal("expected_spend"), min: z.number().min(0).max(1_000_000_000_000) }).strict(),
  didSchema,
  z
    .object({ type: z.literal("place"), part: z.enum(["country", "city"]), op: z.enum(["is", "is_not"]), value: z.string().trim().min(1).max(100) })
    .strict()
    .refine((c) => c.part === "city" || /^[a-z]{2}$/i.test(c.value), "A country is two letters, for example RS."),
  z.object({ type: z.literal("consent"), channel: z.enum(["email", "sms", "whatsapp", "push"]), op: z.enum(["has", "has_not"]) }).strict(),
  z.object({ type: z.literal("signup_form"), op: z.enum(["has", "has_not"]), form: idArg.optional(), name: z.string().max(200).optional() }).strict(),
  z.object({ type: z.literal("category"), op: z.enum(["has", "has_not"]), category: z.string().trim().min(1).max(200), days: daysArg.optional() }).strict(),
  z.object({ type: z.literal("average_order"), op: z.enum(["at_least", "at_most"]), amount: amountArg }).strict(),
  z.object({ type: z.literal("engagement"), op: z.enum(["at_least", "at_most"]), score: z.number().int().min(0).max(100) }).strict(),
  z.object({ type: z.literal("moved_group"), to: z.enum(CUSTOMER_GROUPS), from: z.enum(CUSTOMER_GROUPS).optional(), days: daysArg }).strict(),
]);

const segment = { type: z.literal("segment"), op: z.enum(["in", "not_in"]), segment: idArg, name: z.string().trim().min(1).max(200) };
/** What people and agents may write: a segment by its id, never with another filter slipped in under its name. */
const segmentSchema = z.object(segment).strict();
const frozenSegmentSchema = z.lazy(() => z.object({ ...segment, filter: frozenSchema.nullable() }).strict());

const groupOf = (c: z.ZodType): z.ZodType<Filter> => z.lazy(() => z.object({ version: z.literal(1), match: z.enum(["all", "any"]), conditions: z.array(z.union([c, groupOf(c)])).max(50) }).strict()) as z.ZodType<Filter>;
const filterSchema = groupOf(z.union([conditionSchema, segmentSchema]));
const frozenSchema: z.ZodType<Filter> = groupOf(z.union([conditionSchema, frozenSegmentSchema]));

const depth = (f: Filter): number => 1 + Math.max(0, ...f.conditions.map((c) => ("conditions" in c ? depth(c) : 0)));

/** Validates unknown input as a Filter. Throws on a bad shape or nesting deeper than 3 groups. */
export function parseFilter(input: unknown): Filter {
  const f = filterSchema.parse(input);
  if (depth(f) > MAX_DEPTH) throw new Error(`Filters can nest at most ${MAX_DEPTH} groups deep.`);
  return f;
}

/** A filter as the owner is still writing it: null until every condition is finished. */
export function readFilter(input: unknown): Filter | null {
  try {
    return parseFilter(input);
  } catch {
    return null;
  }
}

/** A filter with the segments it leads to written into it, as `freezeFilter` made it. Only for what Inboxmill itself stored. */
export const parseFrozenFilter = (input: unknown): Filter => frozenSchema.parse(input);
