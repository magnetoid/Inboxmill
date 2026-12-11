import { env } from "@/lib/env";

/** Every address given to the outside world is made here, so there is one place to change when an install holds several workspaces. */
export const publicUrl = (path: string): string => `${env.APP_URL}${path.startsWith("/") ? path : `/${path}`}`;
export const webhookUrl = (connector: string): string => publicUrl(`/api/webhooks/${connector}`);
