// An order as an email or a text shows it. Safe to import in browser code.

export type ToReview = { /** The shop's id. */ product: string; name: string; image?: string };
export type OrderLine = { name: string; quantity: number; price: string; image?: string; url?: string };
/** Everything is text, ready to show, in the customer language. Empty when the shop did not say. */
export type OrderShown = { number: string; total: string; date: string; refund: string; trackingNumber: string; trackingUrl: string; carrier: string; /** Where they review it, and what they have not reviewed yet. Empty when there is nothing to review. */ reviewUrl: string; toReview: ToReview[]; lines: OrderLine[] };

export const SAMPLE_ORDER: OrderShown = {
  number: "1001",
  total: "€49.00",
  date: "1 Dec 2026",
  refund: "€49.00",
  trackingNumber: "AB123456789",
  trackingUrl: "https://example.com/track",
  carrier: "DHL",
  reviewUrl: "https://example.com/review",
  toReview: [
    { product: "1", name: "Product 1" },
    { product: "2", name: "Product 2" },
  ],
  lines: [
    { name: "Product 1", quantity: 2, price: "€29.00" },
    { name: "Product 2", quantity: 1, price: "€20.00" },
  ],
};

const FIELDS: Record<string, keyof Omit<OrderShown, "lines" | "toReview">> = { order_number: "number", order_total: "total", order_date: "date", order_refund: "refund", tracking_number: "trackingNumber", tracking_url: "trackingUrl", carrier: "carrier", review_url: "reviewUrl" };
/** The personal fields about an order, as they are written between the double braces. */
export const ORDER_FIELDS = Object.keys(FIELDS);
export const orderField = (name: string, o: OrderShown | null | undefined): string | undefined => (o && Object.hasOwn(FIELDS, name) ? o[FIELDS[name]] : undefined);
const ANY = new RegExp(`\\{\\{\\s*(${ORDER_FIELDS.join("|")})\\s*(\\|[^}]*)?\\}\\}`);
export const usesOrder = (...texts: string[]) => texts.some((t) => ANY.test(t));
/** Whether a text, or the blocks of an email as text, ask for a review. */
export const asksForReview = (...texts: string[]) => texts.some((t) => /\{\{\s*review_url\b|"type":"ask_review"/.test(t));
/** Which address of the order a link is, when it is nothing else and has nothing to fall back on. */
export const orderLink = (href: string): "trackingUrl" | "reviewUrl" | null => {
  const x = /^\{\{\s*(tracking|review)_url\s*\}\}$/.exec(href.trim());
  return x && (x[1] === "review" ? "reviewUrl" : "trackingUrl");
};
