// The Janus chat page posts here. Janus may hold full control of the server, so only the owner and admins talk to it.
import { userForRoute } from "@/lib/session";
import { askJanus } from "@/lib/janus/chat";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const who = await userForRoute(request, "manage");
  if (who instanceof Response) return who;
  // A form post from another site cannot carry JSON without a preflight, which this route never answers.
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return Response.json({ error: "Send JSON." }, { status: 415 });
  if (Number(request.headers.get("content-length")) > 100_000) return Response.json({ error: "That message is too long." }, { status: 413 });
  let text = "";
  try {
    text = String((await request.json())?.text ?? "");
  } catch {
    return Response.json({ error: "Type a message first." }, { status: 400 });
  }
  return askJanus(text);
}
