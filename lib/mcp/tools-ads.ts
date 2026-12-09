import { z } from "zod";
import { createAudience, listAudiences } from "@/lib/ads/service";
import { PLATFORMS, isPlatform } from "@/lib/ads/types";
import { tool, ToolError } from "./tool";

const shownAccount = (platform: string, account: string) => (platform === "google" ? account.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3") : account);

export const adsTools = [
  tool({
    name: "list_ad_audiences",
    title: "List ad audiences",
    description: "Saved filters kept in step with a Meta or Google Ads audience: their state, how many people were last sent, and the network's own count.",
    access: "read",
    input: {},
    summary: () => "",
    run: async () => ({
      audiences: (await listAudiences()).map((a) => ({
        id: a.id,
        name: a.name,
        platform: a.platform,
        network: isPlatform(a.platform) ? PLATFORMS[a.platform].label : a.platform,
        ad_account: shownAccount(a.platform, a.account),
        status: a.status,
        people_sent: a.members,
        synced_at: a.syncedAt?.toISOString() ?? null,
        network_says: a.remote ?? null,
        error: a.lastError,
      })),
    }),
  }),
  tool({
    name: "request_ad_audience",
    title: "Suggest an ad audience",
    description:
      "Suggests sending the subscribed people a saved filter matches to the connected Meta or Google Ads account, as hashed emails, and keeping it in step every night. Nothing is sent until the owner approves it in Inboxmill.",
    access: "prepare",
    input: {
      platform: z.enum(["meta", "google"]),
      name: z.string().min(1).max(100).describe("The audience's name in the ad account."),
      saved_filter_id: z.uuid().describe("From list_filters."),
    },
    summary: (a) => `${a.name} to ${a.platform}`,
    run: async (a, key) => {
      const r = await createAudience({ platform: a.platform, name: a.name, savedFilterId: a.saved_filter_id }, { kind: "agent", id: key.id }, key.id);
      if (!r.ok) throw new ToolError(r.error);
      return { id: r.id, status: "awaiting_approval", message: "The owner must approve this audience in Inboxmill before anything is sent." };
    },
  }),
];
