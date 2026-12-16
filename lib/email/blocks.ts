import { z } from "zod";
import { SIZES } from "./sizes";
import { sanitizeBlockHtml, sanitizeRich } from "./sanitize";
import { isPersonalLink } from "./merge";
import { everyBlock } from "./tree";
import { ONLY_IN_EMAILS } from "./sources";
import { SOCIAL_NAMES } from "./social-names";
import { parseFilter } from "@/lib/contacts/filter-schema";
import type { Filter } from "@/lib/contacts/filter-types";
import { m } from "@/lib/i18n/translate";

const url = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => /^https?:\/\/[^\s]+$/i.test(u), m("Use a link that starts with http:// or https://."));
/** Where a click goes: a web address, or the product the email is about. */
const linkUrl = z.string().trim().max(2000).refine((u) => /^https?:\/\/[^\s]+$/i.test(u) || isPersonalLink(u), "Use a link that starts with http:// or https://, or {{product_url}}, {{tracking_url}}, {{review_url}} or {{account_url}}.");
const maybeLink = linkUrl.optional().or(z.literal("").transform(() => undefined));
const maybeUrl = url.optional().or(z.literal("").transform(() => undefined));
/** Cleaned HTML. Cleaning can make it longer, so the length is checked again after it: what is stored can always be read back. */
const clean = (max: number, fn: (html: string) => string) => z.string().max(max).transform(fn).refine((h) => h.length <= max, m("That is too long."));
/** Empty until the owner chooses a picture. An empty one is left out of the email. */
const pictureUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => !u || /^https?:\/\/[^\s]+$/i.test(u), m("Use a link that starts with http:// or https://."));
const size = z.enum(SIZES);
const id = z.string().min(1).max(64);
const color = z.string().regex(/^#[0-9a-f]{6}$/i, m("Use a colour like #2347e6."));
const align = z.enum(["left", "center", "right"]);
/** How one block differs from the email's own look. */
const style = z.object({ align: align.optional(), color: color.optional(), background: color.optional(), pad: z.enum(["s", "m", "l"]).optional() }).optional();

/** Who gets this block: a copy of a saved filter, so an approved email stays as it was when the filter changes later. Empty: everyone. */
const showTo = z
  .object({
    name: z.string().trim().min(1).max(200),
    filter: z.unknown().transform((f, ctx): Filter => {
      try {
        return parseFilter(f);
      } catch {
        ctx.addIssue({ code: "custom", message: m("That filter is not valid.") });
        return z.NEVER;
      }
    }),
  })
  .optional();
/** What every block may have. `saved`: the saved block this is a copy of (lib/email/saved-blocks.ts). */
const common = { style, showTo, saved: z.uuid().optional() };
export const SURVEY_KINDS = ["nps", "stars", "choice"] as const;
export type SurveyKind = (typeof SURVEY_KINDS)[number];
export const PRODUCT_SOURCES = ["cart", "subject", "for_you", "viewed", "wishlist", "best_sellers", "newest"] as const;
export type ProductSource = (typeof PRODUCT_SOURCES)[number];

/** Which of the shop's products a block may pick from. Prices are in the shop's currency. `sale`: only those whose price went down. */
const only = z
  .object({ category: z.string().trim().max(200).transform((c) => c || undefined).optional(), min: z.number().min(0).max(10_000_000).optional(), max: z.number().min(0).max(10_000_000).optional(), sale: z.literal(true).optional() })
  .strict()
  .refine((o) => o.min === undefined || o.max === undefined || o.min <= o.max, m("The highest price is below the lowest."))
  .optional();
export type OnlyProducts = NonNullable<z.infer<typeof only>>;
export { OWN_SOURCES } from "./sources";

const leaves = [
  z.object({ id, type: z.literal("heading"), text: z.string().max(300), align: align.default("left"), size: size.optional(), ...common }),
  /** `html` is what the visual editor writes. Without it, `text` is used. */
  z.object({ id, type: z.literal("text"), text: z.string().max(20_000), html: clean(60_000, sanitizeRich).optional(), ...common }),
  z.object({ id, type: z.literal("image"), src: pictureUrl, alt: z.string().max(300).default(""), href: maybeLink, width: z.number().int().min(10).max(100).optional(), ...common }),
  z.object({ id, type: z.literal("button"), label: z.string().min(1).max(100), href: linkUrl, size: size.optional(), /** As wide as the email. */ wide: z.literal(true).optional(), ...common }),
  z.object({ id, type: z.literal("divider"), ...common }),
  z.object({ id, type: z.literal("spacer"), size: z.enum(["s", "m", "l"]).default("m"), ...common }),
  z.object({ id, type: z.literal("product"), name: z.string().min(1).max(300), price: z.string().max(60).default(""), image: maybeUrl, href: linkUrl, label: z.string().max(100).default("Shop now"), ...common }),
  z.object({ id, type: z.literal("social"), links: z.array(z.object({ network: z.enum(Object.keys(SOCIAL_NAMES) as [keyof typeof SOCIAL_NAMES]), url })).max(8), ...common }),
  z.object({ id, type: z.literal("html"), html: clean(100_000, sanitizeBlockHtml), ...common }),
  /** Products from the shop, chosen for each person when the email is sent. See lib/email/personal.ts. */
  z.object({ id, type: z.literal("products"), source: z.enum(PRODUCT_SOURCES), only, max: z.number().int().min(1).max(9).default(3), perRow: z.number().int().min(1).max(3).default(1), label: z.string().max(100).default("Shop now"), ...common }),
  /** The person's order: what they bought and the total. Filled in when the email is sent. */
  z.object({ id, type: z.literal("order"), pictures: z.boolean().default(true), ...common }),
  /** The products of their order they have not reviewed, each with five stars to click. Filled in when the email is sent. */
  z.object({ id, type: z.literal("ask_review"), pictures: z.boolean().default(true), ...common }),
  /** Reviews the owner chose. Shown as they are when the email is made, and only while published. See lib/reviews/email.ts. */
  z.object({ id, type: z.literal("reviews"), reviews: z.array(z.uuid()).max(6), pictures: z.boolean().default(true), ...common }),
  /** The newest posts of a blog, read from its feed. See lib/email/feed.ts. */
  z.object({ id, type: z.literal("posts"), feed: url, max: z.number().int().min(1).max(6).default(3), pictures: z.boolean().default(true), label: z.string().max(100).default("Read more"), ...common }),
  /** The discount code in a box, with when it ends. */
  z.object({ id, type: z.literal("coupon"), text: z.string().max(200).default(""), ...common }),
  /** Time left until a moment, a number of hours after each person's email is made, or the end of the person's own code. */
  z
    .object({ id, type: z.literal("countdown"), ends: z.enum(["date", "hours", "coupon"]).default("date"), at: z.iso.datetime({ offset: true }).optional(), hours: z.number().int().min(1).max(720).default(48), ...common })
    .refine((b) => b.ends !== "date" || !!b.at, m("Choose when the countdown ends.")),
  /** A question answered with one click: 0 to 10, stars, or a few words. See lib/surveys. */
  z
    .object({
      id,
      type: z.literal("survey"),
      question: z.string().trim().max(200),
      kind: z.enum(SURVEY_KINDS).default("nps"),
      options: z.array(z.string().trim().min(1, m("Write every answer.")).max(60)).max(5).default([]),
      /** The answer also goes to the contact's field survey_<field>. */
      field: z.string().regex(/^[a-z0-9_]{1,30}$/, m("Name each answer with small letters, numbers and _ only.")).optional().or(z.literal("").transform(() => undefined)),
      ...common,
    })
    .refine((b) => b.kind !== "choice" || b.options.length >= 2, m("Each question needs at least two answers.")),
  /** One of the owner's embedded forms. Only on landing pages. */
  z.object({ id, type: z.literal("form"), form: z.uuid(), ...common }),
] as const;
const leaf = z.discriminatedUnion("type", leaves);
const block = z.discriminatedUnion("type", [...leaves, z.object({ id, type: z.literal("columns"), columns: z.array(z.array(leaf).max(20)).min(2).max(3), /** With two columns: the side that takes two thirds. */ wide: z.enum(["left", "right"]).optional(), ...common })]);

export type Leaf = z.infer<typeof leaf>;
export type Block = z.infer<typeof block>;
export type BlockStyle = NonNullable<z.infer<typeof style>>;

/** Validates editor content. Throws on anything that is not a known block or uses a non-http link. */
export function parseBlocks(input: unknown): Block[] {
  return z.array(block).max(200).refine((l) => !has(l, ["form"]), m("A form fits only on a landing page.")).parse(input);
}
const has = (list: Block[], types: string[]) => everyBlock(list).some((b) => types.includes(b.type));
/** The same for a landing page: nothing that differs from person to person. */
export function parsePageBlocks(input: unknown): Block[] {
  return z
    .array(block)
    .max(200)
    .refine((l) => !has(l, ONLY_IN_EMAILS) && !everyBlock(l).some((b) => b.showTo || (b.type === "countdown" && b.ends !== "date") || ((b.type === "button" || b.type === "product") && isPersonalLink(b.href))), m("A landing page is the same for everyone: leave out blocks made for emails or for one person."))
    .parse(input);
}

export const isHttpUrl = (u: string) => /^https?:\/\/[^\s]+$/i.test(u);

/** Blocks that show products, orders, codes or reviews from a connected shop. Offered only with one. */
export const SHOP_BLOCKS: readonly Block["type"][] = ["product", "products", "order", "coupon", "ask_review", "reviews"];
