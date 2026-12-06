import type { Step } from "@/lib/flows/types";

export type ChannelStep = Extract<Step, { type: "sms" | "whatsapp" | "push" }>;
export type Delivery = "sent" | "skipped" | { waitUntil: Date };

/** Sends one SMS, WhatsApp or push step of a flow to one person. */
export async function deliverStep(_input: { runId: string; contactId: string; step: ChannelStep; now: Date }): Promise<Delivery> {
  return "skipped";
}
