import type { Delivery } from "./deliver";

/** Sends a push to every browser of this contact that agreed. Filled in by the push part. */
export async function sendPushTo(_input: { runId: string; stepId: string; contactId: string; title: string; text: string; url: string }): Promise<Delivery> {
  return "skipped";
}
