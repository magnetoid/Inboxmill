import type { ProductSource } from "./blocks";

/** These sources are about the person's own products, so nothing is left out of them. Apart from blocks.ts, for screens in the browser. */
export const OWN_SOURCES: readonly ProductSource[] = ["cart", "subject"];
