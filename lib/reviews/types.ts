// Reviews, as screens and the server both know them. Safe to import in browser code.
import { m } from "@/lib/i18n/translate";

export const STATUSES = ["pending", "published", "rejected"] as const;
export type ReviewStatus = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<ReviewStatus, string> = { pending: m("Waiting for you"), published: m("Published"), rejected: m("Turned down") };

export const PHOTOS = 3;
export const PHOTO_MB = 8;
export const AUTHOR_MAX = 60;
export const TITLE_MAX = 150;
export const TEXT_MAX = 5000;
export const REPLY_MAX = 2000;

export type Thanks = { type: "percent" | "fixed"; amount: number; days: number };
/** `publish`: whether a new review waits for the owner or shows at once. `thanks`: the code people get for writing one. */
export type ReviewSettings = { publish: "wait" | "now"; thanks: Thanks | null };
/** Out of 5, as it is shown. */
export const stars = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);
