import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { checkReady, startCampaign } from "./send";
import { getCampaign, WAITING } from "./service";

export { WAITING };

type R<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const NOT_WAITING = "This campaign is not waiting for approval.";
const waiting = (id: string) => and(eq(campaigns.id, id), eq(campaigns.status, "awaiting_approval"));
const cleared = { requestedSendAt: null, requestNote: null, requestedByKeyId: null, requestedAt: null, requestedRecipients: null };

/**
 * An agent asks the owner to send a draft, now or at a given time. Nothing is sent and nothing can be
 * changed until the owner approves or declines, or the request is withdrawn.
 */
export async function requestSend(campaignId: string, opts: { keyId: string; at?: Date; note?: string }): Promise<R<{ recipients: number }>> {
  const ready = await checkReady(await getCampaign(campaignId), ["draft"], opts.at);
  if (!ready.ok) return ready;
  const [row] = await db
    .update(campaigns)
    .set({
      status: "awaiting_approval",
      requestedSendAt: opts.at ?? null,
      requestNote: opts.note?.trim().slice(0, 500) || null,
      requestedByKeyId: opts.keyId,
      requestedAt: new Date(),
      requestedRecipients: ready.recipients,
      declineReason: null,
    })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "draft")))
    .returning({ id: campaigns.id });
  if (!row) return { ok: false, error: WAITING };
  return { ok: true, recipients: ready.recipients };
}

/** The agent takes its request back. */
export async function withdrawRequest(campaignId: string): Promise<R> {
  const [row] = await db.update(campaigns).set({ status: "draft", ...cleared }).where(waiting(campaignId)).returning({ id: campaigns.id });
  return row ? { ok: true } : { ok: false, error: NOT_WAITING };
}

/** The owner says no. The reason is kept on the draft so the agent can read it. */
export async function declineRequest(campaignId: string, reason?: string): Promise<R> {
  const [row] = await db
    .update(campaigns)
    .set({ status: "draft", ...cleared, declineReason: reason?.trim().slice(0, 500) || "Declined." })
    .where(waiting(campaignId))
    .returning({ id: campaigns.id });
  return row ? { ok: true } : { ok: false, error: NOT_WAITING };
}

/**
 * The owner says yes. For a later time the recipient list is fixed right now, so the owner approves
 * the exact people and nobody added afterwards is included.
 */
export async function approveRequest(
  campaignId: string,
  opts: { sendNow?: boolean; /** What the approval page showed. The approval holds only for exactly that. */ seen?: { requestedAt: string; recipients: number } } = {},
): Promise<R<{ recipients: number; scheduled: boolean }>> {
  const c = await getCampaign(campaignId);
  if (c?.status !== "awaiting_approval") return { ok: false, error: NOT_WAITING };
  const at = opts.sendNow ? null : c.requestedSendAt;
  if (at && at.getTime() <= Date.now()) return { ok: false, error: "The requested time has passed. Send now or decline." };
  const seen = opts.seen ? { requestedAt: new Date(opts.seen.requestedAt), recipients: opts.seen.recipients } : undefined;
  const started = at
    ? await startCampaign(campaignId, { from: "awaiting_approval", at, fixRecipientsNow: true, seen })
    : await startCampaign(campaignId, { from: "awaiting_approval", seen });
  return started.ok ? { ok: true, recipients: started.recipients, scheduled: !!at } : started;
}
