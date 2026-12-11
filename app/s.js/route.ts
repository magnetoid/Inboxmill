import { baseUrl } from "@/lib/workspace/context";
import { customerT } from "@/lib/i18n/server";
import { scriptWords, siteScript } from "@/lib/site/script";

export const dynamic = "force-dynamic";

/** The one script a shop adds to its site. Its built-in words are in the workspace's customer language. */
export async function GET(): Promise<Response> {
  return new Response(siteScript(`${await baseUrl()}/api/site`, scriptWords(await customerT())), {
    headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" },
  });
}
