// The address of the page where someone reviews what they ordered. Only their own email or text has it.
import { signToken, verifyToken } from "@/lib/crypto";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const reviewUrl = (base: string, orderId: string, contactId: string): string => `${base}/r/${signToken({ k: "r", s: orderId, l: contactId })}`;

export function readReviewLink(token: string): { orderId: string; contactId: string } | null {
  const t = verifyToken(token);
  return t?.k === "r" && UUID.test(t.s) && UUID.test(t.l ?? "") ? { orderId: t.s, contactId: t.l! } : null;
}
