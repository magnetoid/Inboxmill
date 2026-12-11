import { publicUrl } from "@/lib/workspace/context";

/** Every address given to the outside world is made here, from the current workspace's base URL. */
export { publicUrl };
export const webhookUrl = (connector: string): Promise<string> => publicUrl(`/api/webhooks/${connector}`);
