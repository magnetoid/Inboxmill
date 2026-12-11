import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const WOO_KEY = "ck_test_key";
export const WOO_SECRET = "cs_test_secret";
type Row = Record<string, unknown> & { id: number; date_modified_gmt: string };

export const wooProduct = (id: number, over: Record<string, unknown> = {}): Row => ({
  id,
  name: `Tea ${id}`,
  sku: `tea-${id}`,
  price: "12.50",
  permalink: `https://shop.example.com/tea-${id}`,
  images: [{ src: `https://shop.example.com/tea-${id}.jpg` }],
  status: "publish",
  date_modified_gmt: "2026-11-01T10:00:00",
  ...over,
});

export const wooOrder = (id: number, email: string, over: Record<string, unknown> = {}): Row => ({
  id,
  number: String(1000 + id),
  status: "completed",
  currency: "EUR",
  total: "25.00",
  date_created_gmt: "2026-11-20T10:00:00",
  date_modified_gmt: "2026-11-20T10:00:00",
  billing: { email, first_name: "Test", last_name: "Buyer" },
  line_items: [{ product_id: 1, name: "Tea 1", sku: "tea-1", quantity: 2, total: "25.00" }],
  ...over,
});

/** A small stand-in for a WooCommerce shop's REST API. */
export async function startFakeWoo(opts: { products?: Row[]; orders?: Row[] } = {}) {
  const state = { products: opts.products ?? [], orders: opts.orders ?? [], webhooks: [] as Record<string, unknown>[], coupons: [] as Record<string, unknown>[], requests: [] as string[], mode: "ok" as "ok" | "html" | "error" | "no-webhooks", delayMs: 0, ignoreModifiedAfter: false };
  const server: Server = createServer((req, res) => {
    if (state.delayMs) return void setTimeout(() => handle(req, res), state.delayMs);
    handle(req, res);
  });
  const handle = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
    const u = new URL(req.url ?? "/", "http://x");
    state.requests.push(`${req.method} ${u.pathname}${u.search}`);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (state.mode === "html") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end("<html><body>Welcome to my blog</body></html>");
    }
    if (state.mode === "error") return json(500, { code: "internal", message: "Something broke" });
    const auth = Buffer.from((req.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    if (auth !== `${WOO_KEY}:${WOO_SECRET}`) return json(401, { code: "woocommerce_rest_cannot_view", message: "Sorry, you cannot list resources." });
    const list = (rows: Row[]) => {
      const after = state.ignoreModifiedAfter ? null : u.searchParams.get("modified_after");
      const per = Number(u.searchParams.get("per_page") ?? 10);
      const page = Number(u.searchParams.get("page") ?? 1);
      const sorted = rows.filter((r) => !after || r.date_modified_gmt > after.replace(/Z$/, "")).sort((a, b) => a.date_modified_gmt.localeCompare(b.date_modified_gmt) || a.id - b.id);
      return json(200, sorted.slice((page - 1) * per, page * per));
    };
    if (u.pathname === "/wp-json/wc/v3/products") return list(state.products);
    if (u.pathname === "/wp-json/wc/v3/orders") return list(state.orders);
    if (u.pathname === "/wp-json/wc/v3/settings/general/woocommerce_currency") return json(200, { id: "woocommerce_currency", value: "EUR" });
    if (u.pathname === "/wp-json/wc/v3/webhooks" && req.method === "GET") return json(200, state.webhooks);
    if (u.pathname === "/wp-json/wc/v3/coupons" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      return req.on("end", () => {
        const c = JSON.parse(raw) as Record<string, unknown>;
        if (state.coupons.some((x) => String(x.code).toLowerCase() === String(c.code).toLowerCase())) return json(400, { code: "woocommerce_rest_coupon_code_already_exists", message: "The coupon code already exists" });
        const coupon = { id: state.coupons.length + 1, ...c };
        state.coupons.push(coupon);
        json(201, coupon);
      });
    }
    if (u.pathname === "/wp-json/wc/v3/webhooks" && req.method === "POST") {
      if (state.mode === "no-webhooks") return json(401, { code: "woocommerce_rest_cannot_create", message: "Sorry, you are not allowed to create resources." });
      let raw = "";
      req.on("data", (c) => (raw += c));
      return req.on("end", () => {
        const hook = { id: state.webhooks.length + 1, ...JSON.parse(raw) };
        state.webhooks.push(hook);
        json(201, hook);
      });
    }
    return json(404, { code: "rest_no_route", message: "No route" });
  };
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise<void>((r) => server.close(() => r())) };
}
