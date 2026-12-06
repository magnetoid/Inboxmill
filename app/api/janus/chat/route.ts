// The Janus chat page posts here. Only the signed-in owner may talk to Janus.
import { getAuth } from "@/lib/auth";
import { askJanus } from "@/lib/janus/chat";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return Response.json({ error: "Sign in first." }, { status: 401 });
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
