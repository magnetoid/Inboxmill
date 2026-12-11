import { getAuth } from "@/lib/auth";
import { exportContacts } from "@/lib/contacts/export";
import { getSavedFilter } from "@/lib/contacts/saved-filters";

/** Downloads contacts as CSV, all of them or those a saved filter keeps (?filter=<id>). Owner only. */
export async function GET(req: Request): Promise<Response> {
  if (!(await getAuth().api.getSession({ headers: req.headers }))) return new Response("Sign in again.", { status: 401 });
  const id = new URL(req.url).searchParams.get("filter");
  let filter = null;
  let name = "contacts";
  if (id) {
    const saved = /^[0-9a-f-]{36}$/i.test(id) ? await getSavedFilter(id) : null;
    if (!saved) return new Response("That saved filter no longer exists.", { status: 404 });
    filter = saved.filter;
    name = saved.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "contacts";
  }
  const rows = exportContacts(filter);
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const next = await rows.next();
        if (next.done) ctrl.close();
        else ctrl.enqueue(enc.encode(next.value));
      } catch (e) {
        console.error("[export] stopped", e);
        ctrl.error(e);
      }
    },
    async cancel() {
      await rows.return(undefined);
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}-${day}.csv"`,
      "cache-control": "no-store",
    },
  });
}
