import { poolFor } from "@/db/pools";

export const dynamic = "force-dynamic";

/** Docker's check gives up after four seconds, and a refused answer says more than none. */
const WAIT_MS = 3000;

/** For the host: does the app answer, and does its database? Anyone may ask, so it says nothing else. */
export async function GET(): Promise<Response> {
  let late: ReturnType<typeof setTimeout> | undefined;
  const ok = await Promise.race([
    // query_timeout also lets go of a connection that has died without a word.
    poolFor(null).query({ text: "select 1", query_timeout: WAIT_MS } as { text: string }),
    new Promise<never>((_, reject) => (late = setTimeout(() => reject(new Error("no answer in time")), WAIT_MS))),
  ])
    .then(() => true)
    .catch((e: unknown) => {
      console.error("[health] the database does not answer:", e instanceof Error ? e.message : e);
      return false;
    })
    .finally(() => clearTimeout(late));
  return new Response(ok ? "ok" : "unavailable", { status: ok ? 200 : 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
