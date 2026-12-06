import { handleSns, type SnsMessage } from "@/lib/campaigns/sns";

/** Amazon SNS posts SES bounce and complaint notices here. */
export async function POST(req: Request) {
  let msg: SnsMessage;
  try {
    const text = await req.text();
    if (text.length > 256_000) return new Response("Too large", { status: 413 });
    msg = JSON.parse(text);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  return handleSns(msg);
}
