import { PUSH_WORKER } from "@/lib/site/push-worker";

/** What shows a notification in the visitor's browser. The shop's own one-line file loads it from here. */
export async function GET(): Promise<Response> {
  return new Response(PUSH_WORKER, { headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" } });
}
