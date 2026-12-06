import { listLiveForms, publicForm } from "@/lib/site/forms";
import { CORS } from "@/lib/site/limit";

export const dynamic = "force-dynamic";

/** The forms the website script should show. Public: it holds only what a visitor would see anyway. */
export async function GET(): Promise<Response> {
  const forms = (await listLiveForms()).map(publicForm);
  return new Response(JSON.stringify({ forms }), { headers: { ...CORS, "content-type": "application/json", "cache-control": "public, max-age=60" } });
}

export const OPTIONS = async () => new Response(null, { status: 204, headers: CORS });
