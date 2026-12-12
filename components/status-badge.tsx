import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { Badge, type Tone } from "./ui";

const tone: Record<string, Tone> = { subscribed: "leaf", unsubscribed: "grey", bounced: "wheat", complained: "stamp", pending: "blue", customer: "grey" };
const label: Record<string, string> = {
  subscribed: m("Subscribed"),
  unsubscribed: m("Unsubscribed"),
  bounced: m("Bounced"),
  complained: m("Reported spam"),
  pending: m("Waiting to confirm"),
  customer: m("Customer, not subscribed"),
};

export async function StatusBadge({ status }: { status: string }) {
  const t = await getT();
  return <Badge tone={tone[status] ?? "grey"}>{label[status] ? t(label[status]) : status}</Badge>;
}
