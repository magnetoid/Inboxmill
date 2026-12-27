import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, messages, sends } from "@/db/schema";
import { normalizePhone, withdrawByPhone } from "@/lib/channels/consent";
import { textCredentials } from "@/lib/channels/settings";
import { STOPPED, verifyTwilio } from "@/lib/channels/twilio";
import { receivedUrl } from "@/lib/workspace/context";

const STOP_WORDS = new Set(["stop", "stopall", "unsubscribe", "cancel", "end", "quit"]);
const answer = (status: number) => new Response(status === 200 ? "<Response></Response>" : null, { status, headers: status === 200 ? { "content-type": "text/xml" } : {} });

/** Twilio calls this for replies (STOP) and delivery reports. Only a correctly signed call is believed. */
export async function POST(req: Request): Promise<Response> {
  if (Number(req.headers.get("content-length") ?? 0) > 50_000) return answer(413);
  const raw = await req.text();
  if (raw.length > 50_000) return answer(413);
  const params = Object.fromEntries(new URLSearchParams(raw));
  const creds = await textCredentials();
  if (!creds || !verifyTwilio(params, req.headers.get("x-twilio-signature"), creds.authToken, receivedUrl(req))) return answer(403);

  if (params.MessageSid && params.MessageStatus) {
    if (params.MessageStatus === "failed" || params.MessageStatus === "undelivered") {
      const code = /^\d{1,6}$/.test(params.ErrorCode ?? "") ? params.ErrorCode : "";
      const failed = { status: "failed" as const, error: `Not delivered${code ? ` (${code})` : ""}.` };
      const [flow] = await db.update(messages).set(failed).where(eq(messages.providerId, params.MessageSid)).returning({ to: messages.to, channel: messages.channel });
      // Or a campaign's. Only its line in the report changes: the campaign itself has ended, or goes on, as before.
      const [text] = flow
        ? []
        : await db
            .update(sends)
            .set(failed)
            .from(campaigns)
            .where(and(eq(sends.providerMessageId, params.MessageSid), eq(sends.campaignId, campaigns.id), isNotNull(sends.phone), eq(sends.status, "sent")))
            .returning({ to: sends.phone, channel: campaigns.channel });
      const m = flow ?? text;
      // The number is no longer in the message when its contact was deleted. Twilio's signed call has it too.
      const to = m?.to || normalizePhone((params.To ?? "").replace(/^whatsapp:/, ""));
      if (m && to && Number(code) === STOPPED && (m.channel === "sms" || m.channel === "whatsapp")) await withdrawByPhone(to, m.channel);
    }
    return answer(200);
  }
  const from = params.From ?? "";
  const channel = from.startsWith("whatsapp:") ? "whatsapp" : "sms";
  const phone = normalizePhone(from.replace(/^whatsapp:/, ""));
  if (phone && STOP_WORDS.has((params.Body ?? "").trim().toLowerCase())) await withdrawByPhone(phone, channel);
  return answer(200);
}
