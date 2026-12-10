import { userForRoute } from "@/lib/session";
import { env } from "@/lib/env";
import { saveUpload, toView } from "@/lib/media/service";

/**
 * Takes one file as the request body; its name is in ?name=. proxy.ts lets this address through untouched
 * (it would hold the whole file in memory), so the sign-in and role check here is the only one.
 */
export async function POST(req: Request): Promise<Response> {
  const who = await userForRoute(req, "edit");
  if (who instanceof Response) return who;
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(env.APP_URL).origin) return Response.json({ error: "Not allowed from another site." }, { status: 403 });
  if (!req.body) return Response.json({ error: "The file is empty." }, { status: 400 });
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  try {
    const r = await saveUpload({ filename: new URL(req.url).searchParams.get("name") ?? "", type, body: req.body });
    return r.ok ? Response.json({ media: toView(r.media) }) : Response.json({ error: r.error }, { status: 400 });
  } catch (e) {
    console.error("[media] upload failed", e);
    return Response.json({ error: "The file could not be saved." }, { status: 500 });
  }
}
