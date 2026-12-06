import { Badge, type Tone } from "./ui";

const tone: Record<string, Tone> = { subscribed: "leaf", unsubscribed: "grey", bounced: "wheat", complained: "stamp", pending: "blue" };
const label: Record<string, string> = { subscribed: "Subscribed", unsubscribed: "Unsubscribed", bounced: "Bounced", complained: "Reported spam", pending: "Waiting to confirm" };

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={tone[status] ?? "grey"}>{label[status] ?? status}</Badge>;
}
