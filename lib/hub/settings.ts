import { readSetting, writeSetting } from "@/lib/channels/settings";

const KEY = "hub";
export type HubSettings = { on: boolean };

/** The customer page is public, so it is off until the owner turns it on. The wish list on the shop's site comes with it. */
export const getHubSettings = async (): Promise<HubSettings> => ({ on: (await readSetting<Partial<HubSettings>>(KEY))?.on === true });
export const saveHubSettings = (s: HubSettings): Promise<void> => writeSetting(KEY, { on: s.on === true });
