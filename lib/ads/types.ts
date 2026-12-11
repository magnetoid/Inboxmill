import { m } from "@/lib/i18n/translate";
/** One ad network's list, as Inboxmill uses it. Every call throws ServiceError in words the owner can act on. */
export type AdsClient = {
  platform: "meta" | "google";
  /** The ad account, as it is shown and stored on each audience. */
  account: string;
  hash(email: string): string;
  /** Makes a list carrying `marker` in its description, so it can be found again if its id was lost. */
  createList(name: string, marker: string): Promise<string>;
  /** The list made before with this marker, if there is one. */
  findList(marker: string): Promise<string | null>;
  /** Sends in batches as big as the network takes; `done` hears of each batch it took, so it can be written down. */
  add(listId: string, hashes: string[], done: Done): Promise<void>;
  remove(listId: string, hashes: string[], done: Done): Promise<void>;
  /** For a network that works on a batch after taking it: how that batch turned out. */
  check?(requestId: string): Promise<"done" | "failed" | "waiting">;
  /** For a network that forgets members after a while: send each again after this many days. */
  refreshDays?: number;
  /** What the network says about the list now: its size and whether it can be used. */
  describe(listId: string): Promise<Record<string, unknown>>;
};

/** Hears of each batch the network took, with the request to ask about later if it works on it later. */
export type Done = (batch: string[], requestId: string | null) => Promise<void>;

export const PLATFORMS = { meta: { label: m("Meta (Facebook and Instagram)"), kind: "ads_meta" }, google: { label: "Google Ads", kind: "ads_google" } } as const;
export type Platform = keyof typeof PLATFORMS;
export const isPlatform = (p: unknown): p is Platform => p === "meta" || p === "google";
