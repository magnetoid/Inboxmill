import { mostWished, wishCounts } from "@/lib/hub/wishlist";
import { tool } from "./tool";

export const hubTools = [
  tool({
    name: "list_wishlists",
    title: "List what people wish for",
    description:
      "The products on the most wish lists, with how many people wait for each and how many of those are contacts; the others are visitors whose address is not known yet. " +
      'To write to them, use a flow that starts with {"type":"wishlist"} or {"type":"wishlist_low"}, or a filter with {"type":"did","what":"wishlist"}.',
    access: "read",
    input: {},
    summary: () => "",
    run: async () => {
      const [list, n] = await Promise.all([mostWished(50), wishCounts()]);
      return { lists: n.lists, contacts: n.contacts, products: list.map((p) => ({ product_id: p.productId, name: p.name, url: p.url, people: p.people, contacts: p.contacts, price: p.priceCents === null ? null : p.priceCents / 100, in_stock: p.inStock, left: p.stock })) };
    },
  }),
];
