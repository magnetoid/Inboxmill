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
  /** What the network says about the list now: its size and whether it can be used. */
  describe(listId: string): Promise<Record<string, unknown>>;
};

export type Done = (batch: string[]) => Promise<void>;

export const PLATFORMS = { meta: { label: "Meta (Facebook and Instagram)", kind: "ads_meta" }, google: { label: "Google Ads", kind: "ads_google" } } as const;
export type Platform = keyof typeof PLATFORMS;
export const isPlatform = (p: unknown): p is Platform => p === "meta" || p === "google";
