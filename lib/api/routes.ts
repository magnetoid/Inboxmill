// The REST API is a second door to the same tools agents use over MCP: each route names a tool, and the
// path parameters, query (GET) and JSON body (other methods) become the tool's input. So a key can do
// exactly the same here as there, and nothing here sends, posts or spends without the owner's approval.
export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export type Route = { method: Method; path: string; tool: string; group: string };

const r = (method: Method, path: string, tool: string, group: string): Route => ({ method, path, tool, group });

export const ROUTES: Route[] = [
  r("GET", "/overview", "get_overview", "Account"),
  r("GET", "/setup", "get_setup", "Account"),

  r("GET", "/contacts", "search_contacts", "Contacts"),
  r("POST", "/contacts", "add_contact", "Contacts"),
  r("GET", "/contacts/:id", "get_contact", "Contacts"),
  r("PATCH", "/contacts/:id", "update_contact", "Contacts"),
  r("PUT", "/contacts/:id/tags", "set_contact_tags", "Contacts"),
  r("POST", "/contacts/:id/unsubscribe", "unsubscribe_contact", "Contacts"),
  r("GET", "/contacts/:id/events", "list_contact_events", "Contacts"),
  r("GET", "/tags", "list_tags", "Contacts"),
  r("GET", "/fields", "list_fields", "Contacts"),
  r("GET", "/filters", "list_filters", "Contacts"),
  r("POST", "/filters", "save_filter", "Contacts"),
  r("POST", "/filters/count", "count_filter", "Contacts"),
  r("POST", "/filters/check", "prepare_filter", "Contacts"),
  r("GET", "/filters/options", "list_filter_options", "Contacts"),
  r("GET", "/filters/:id/growth", "filter_growth", "Contacts"),
  r("GET", "/customer-groups/moves", "customer_group_moves", "Contacts"),

  r("POST", "/events", "track_event", "Events"),

  r("GET", "/campaigns", "list_campaigns", "Campaigns"),
  r("POST", "/campaigns", "create_campaign", "Campaigns"),
  r("GET", "/campaigns/:id", "get_campaign", "Campaigns"),
  r("PATCH", "/campaigns/:id", "update_campaign", "Campaigns"),
  r("GET", "/campaigns/:id/preview", "preview_campaign", "Campaigns"),
  r("GET", "/campaigns/:id/report", "get_campaign_report", "Campaigns"),
  r("GET", "/campaigns/:id/survey", "get_survey_results", "Campaigns"),
  r("POST", "/campaigns/:id/duplicate", "duplicate_campaign", "Campaigns"),
  r("POST", "/campaigns/:id/resend", "resend_to_non_openers", "Campaigns"),
  r("POST", "/campaigns/:id/test", "send_test", "Campaigns"),
  r("POST", "/campaigns/:id/send-request", "request_send", "Campaigns"),
  r("DELETE", "/campaigns/:id/send-request", "withdraw_send_request", "Campaigns"),
  r("POST", "/campaigns/:id/pause", "pause_campaign", "Campaigns"),
  r("POST", "/campaigns/:id/cancel-schedule", "cancel_schedule", "Campaigns"),
  r("GET", "/templates", "list_templates", "Campaigns"),
  r("GET", "/saved-blocks", "list_saved_blocks", "Campaigns"),
  r("POST", "/saved-blocks", "prepare_saved_block", "Campaigns"),

  r("GET", "/shop", "get_shop_overview", "Shop"),
  r("GET", "/shop/sales", "get_sales_report", "Shop"),
  r("GET", "/shop/product-report", "get_product_report", "Shop"),
  r("GET", "/shop/customer-value", "get_customer_value", "Shop"),
  r("GET", "/products", "list_products", "Shop"),
  r("GET", "/orders", "list_orders", "Shop"),
  r("GET", "/reviews", "list_reviews", "Shop"),
  r("GET", "/wishlists", "list_wishlists", "Shop"),
  r("POST", "/reviews/:review_id/reply-request", "request_review_reply", "Shop"),

  r("GET", "/flows", "list_flows", "Flows and forms"),
  r("POST", "/flows", "create_flow", "Flows and forms"),
  r("GET", "/flows/:id", "get_flow", "Flows and forms"),
  r("PATCH", "/flows/:id", "update_flow", "Flows and forms"),
  r("POST", "/flows/:id/pause", "pause_flow", "Flows and forms"),
  r("GET", "/forms", "list_forms", "Flows and forms"),
  r("POST", "/forms", "create_form", "Flows and forms"),
  r("GET", "/forms/:id", "get_form", "Flows and forms"),
  r("PATCH", "/forms/:id", "update_form", "Flows and forms"),
  r("POST", "/forms/:id/pause", "pause_form", "Flows and forms"),
  r("GET", "/landing-pages", "list_landing_pages", "Flows and forms"),
  r("POST", "/landing-pages", "create_landing_page", "Flows and forms"),
  r("GET", "/landing-pages/:id", "get_landing_page", "Flows and forms"),
  r("PATCH", "/landing-pages/:id", "update_landing_page", "Flows and forms"),

  r("GET", "/social/channels", "list_social_channels", "Social"),
  r("GET", "/social/posts", "list_social_posts", "Social"),
  r("POST", "/social/posts", "create_social_post", "Social"),
  r("GET", "/social/posts/:post_id", "get_social_post", "Social"),
  r("PATCH", "/social/posts/:post_id", "update_social_post", "Social"),
  r("POST", "/social/posts/:post_id/request", "request_social_post", "Social"),
  r("DELETE", "/social/posts/:post_id/request", "withdraw_social_post", "Social"),
  r("GET", "/social/inbox", "list_social_inbox", "Social"),
  r("POST", "/social/inbox/:item_id/reply-request", "request_social_reply", "Social"),
  r("GET", "/social/report", "get_social_report", "Social"),
  r("GET", "/media", "list_media", "Social"),
  r("GET", "/domains", "list_sending_domains", "Account"),
];

/** The route for this method and path, with its path parameters. */
export function matchRoute(method: string, path: string): { route: Route; params: Record<string, string> } | { allowed: Method[] } | null {
  const parts = path.split("/").filter(Boolean);
  const allowed: Method[] = [];
  for (const route of ROUTES) {
    const want = route.path.split("/").filter(Boolean);
    if (want.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const fits = want.every((w, i) => {
      if (!w.startsWith(":")) return w === parts[i];
      try {
        params[w.slice(1)] = decodeURIComponent(parts[i]);
        return true;
      } catch {
        return false;
      }
    });
    if (!fits) continue;
    if (route.method === method) return { route, params };
    allowed.push(route.method);
  }
  return allowed.length ? { allowed } : null;
}
