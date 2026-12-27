import { inArray } from "drizzle-orm";
import { NewCampaignButton, type TextWays } from "@/app/(app)/campaigns/list-client";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { getTextSettings } from "@/lib/channels/settings";

/** What a new campaign can be sent as, besides email. */
export async function textWays(): Promise<TextWays> {
  const s = await getTextSettings();
  if (s) return { connected: true, sms: !!s.smsFrom, whatsapp: !!s.whatsappFrom, had: false };
  const [old] = await db.select({ id: campaigns.id }).from(campaigns).where(inArray(campaigns.channel, ["sms", "whatsapp"])).limit(1);
  return { connected: false, sms: false, whatsapp: false, had: !!old };
}

export async function NewCampaign() {
  return <NewCampaignButton text={await textWays()} />;
}
