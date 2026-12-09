import { Badge, type Tone } from "@/components/ui";

const STATUS: Record<string, [string, Tone]> = {
  draft: ["Draft", "grey"],
  awaiting_approval: ["Waiting for approval", "wheat"],
  scheduled: ["Scheduled", "blue"],
  publishing: ["Publishing", "blue"],
  published: ["Published", "leaf"],
  partial: ["Partly published", "wheat"],
  failed: ["Failed", "stamp"],
  waiting: ["Waiting", "grey"],
  handing: ["Publishing", "blue"],
  unconfirmed: ["Not confirmed", "wheat"],
};
export function StatusBadge({ status }: { status: string }) {
  const [label, tone] = STATUS[status] ?? [status, "grey" as Tone];
  return <Badge tone={tone}>{label}</Badge>;
}

export const KIND: Record<string, string> = { comment: "Comment", message: "Message", review: "Review", mention: "Mention" };

export const formatWhen = (d: Date, timeZone: string) => d.toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });
