import type { ProductSource } from "./blocks";

/** These sources are about the person's own products, so nothing is left out of them. Apart from blocks.ts, for screens in the browser. */
export const OWN_SOURCES: readonly ProductSource[] = ["cart", "subject"];
/** Blocks that need a person or an email to make sense: not for landing pages. */
export const ONLY_IN_EMAILS: string[] = ["products", "order", "ask_review", "coupon", "survey", "posts"];
