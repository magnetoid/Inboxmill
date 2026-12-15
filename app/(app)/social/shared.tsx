import { Badge, type Tone } from "@/components/ui";
import type { Format } from "@/lib/format";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";

const STATUS: Record<string, [string, Tone]> = {
  draft: [m("Draft"), "grey"],
  awaiting_approval: [m("Waiting for approval"), "wheat"],
  scheduled: [m("Scheduled"), "blue"],
  publishing: [m("Publishing"), "blue"],
  published: [m("Published"), "leaf"],
  partial: [m("Partly published"), "wheat"],
  failed: [m("Failed"), "stamp"],
  waiting: [m("Waiting"), "grey"],
  handing: [m("Publishing"), "blue"],
  unconfirmed: [m("Not confirmed"), "wheat"],
};
export async function StatusBadge({ status }: { status: string }) {
  const t = await getT();
  const [label, tone] = STATUS[status] ?? [status, "grey" as Tone];
  return <Badge tone={tone}>{t(label)}</Badge>;
}

export const KIND: Record<string, string> = { comment: m("Comment"), message: m("Message"), review: m("Review##opinion"), mention: m("Mention") };
/** The inbox's tabs, one for each kind. */
export const KINDS: Record<string, string> = { comment: m("Comments"), message: m("Messages"), review: m("Reviews"), mention: m("Mentions") };

export const formatWhen = (f: Format, d: Date, timeZone: string) => f.dateTime(d, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });
