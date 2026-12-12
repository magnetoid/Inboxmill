// An order as an email or a text shows it. Safe to import in browser code.

export type OrderLine = { name: string; quantity: number; price: string; image?: string; url?: string };
/** Everything is text, ready to show, in the customer language. Empty when the shop did not say. */
export type OrderShown = { number: string; total: string; date: string; refund: string; trackingNumber: string; trackingUrl: string; carrier: string; lines: OrderLine[] };

export const SAMPLE_ORDER: OrderShown = {
  number: "1001",
  total: "€49.00",
  date: "1 Dec 2026",
  refund: "€49.00",
  trackingNumber: "AB123456789",
  trackingUrl: "https://example.com/track",
  carrier: "DHL",
  lines: [
    { name: "Product 1", quantity: 2, price: "€29.00" },
    { name: "Product 2", quantity: 1, price: "€20.00" },
  ],
};

const FIELDS: Record<string, keyof Omit<OrderShown, "lines">> = { order_number: "number", order_total: "total", order_date: "date", order_refund: "refund", tracking_number: "trackingNumber", tracking_url: "trackingUrl", carrier: "carrier" };
/** The personal fields about an order, as they are written between the double braces. */
export const ORDER_FIELDS = Object.keys(FIELDS);
export const orderField = (name: string, o: OrderShown | null | undefined): string | undefined => (o && Object.hasOwn(FIELDS, name) ? o[FIELDS[name]] : undefined);
const ANY = new RegExp(`\\{\\{\\s*(${ORDER_FIELDS.join("|")})\\s*(\\|[^}]*)?\\}\\}`);
export const usesOrder = (...texts: string[]) => texts.some((t) => ANY.test(t));
/** A link that is only the tracking link, with nothing to fall back on. */
export const onlyTracking = (href: string) => /^\{\{\s*tracking_url\s*\}\}$/.test(href.trim());
