import { waitingRequests } from "@/lib/mcp/connection-requests";
import Link from "next/link";
import { Check } from "lucide-react";
import { count, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { campaigns as campaignsTable, contacts } from "@/db/schema";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { LineChart, Legend } from "@/components/charts";
import { Funnel } from "@/components/dashboard-charts";
import { listBoosts } from "@/lib/social/boosts";
import { suggestedReplies } from "@/lib/social/inbox";
import { listPosts } from "@/lib/social/posts";
import { requireOwner } from "@/lib/session";
import { listCampaigns, type CampaignStatus } from "@/lib/campaigns/service";
import { listStats, overviewStats } from "@/lib/campaigns/stats";
import { getActiveProviderRow } from "@/lib/providers";
import { NewCampaignButton } from "./campaigns/list-client";
import { HomePreview } from "./home-preview";
import { money, shopOverview } from "@/lib/shop/stats";
import { predictionCounts } from "@/lib/predictions/compute";

const statusLabel: Record<CampaignStatus, [string, Tone]> = {
  draft: ["Draft", "grey"],
  scheduled: ["Scheduled", "wheat"],
  sending: ["Sending", "blue"],
  paused: ["Paused", "wheat"],
  sent: ["Sent", "leaf"],
  cancelled: ["Cancelled", "grey"],
  awaiting_approval: ["Waiting for approval", "wheat"],
};
const int = (n: number) => n.toLocaleString("en-IE");
const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "–");
const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IE", { day: "numeric", month: "short", timeZone: "UTC" });

export default async function Home() {
  const owner = await requireOwner();
  const first = owner.name.split(/\s+/)[0];
  const [o, provider, [{ n: contactCount }], [{ n: startedCount }], latest] = await Promise.all([
    overviewStats(30),
    getActiveProviderRow(),
    db.select({ n: count() }).from(contacts),
    db.select({ n: count() }).from(campaignsTable).where(inArray(campaignsTable.status, ["sending", "paused", "sent"])),
    listCampaigns(),
  ]);
  const [{ n: subscribed }] = await db.select({ n: count() }).from(contacts).where(eq(contacts.status, "subscribed"));
  const shop = await shopOverview(30);
  const risk = await predictionCounts();
  const top = latest.slice(0, 5);
  const stats = await listStats(top.map((c) => c.id));
  const started = startedCount > 0;
  const waiting = latest.filter((c) => c.status === "awaiting_approval").length;
  const requests = await waitingRequests();
  const socialWaiting = (await listPosts({ statuses: ["awaiting_approval"] })).length;
  const boostsWaiting = (await listBoosts()).filter((b) => b.boost.status === "awaiting_approval").length;
  const repliesWaiting = await suggestedReplies();

  const steps = [
    { done: !!provider, title: "Connect a mail provider", body: "SMTP or Amazon SES. Nothing is sent until you do.", href: "/settings", action: "Open Settings" },
    { done: contactCount > 0, title: "Import contacts", body: "Upload a CSV file of people who agreed to hear from you.", href: "/audience/import", action: "Import a CSV" },
    { done: started, title: "Send a campaign", body: "Write it, send yourself a test, then send it to everyone or to a saved filter.", href: "/campaigns", action: "Go to Campaigns" },
  ];
  const funnel = [
    { label: "Sent", value: o.sent, hint: "emails" },
    { label: "Delivered", value: o.delivered, hint: "of sent" },
    { label: "Opened", value: o.opened, hint: "of delivered" },
    { label: "Clicked", value: o.clicked, hint: "of opened" },
  ].map((s) => ({ ...s, display: int(s.value) }));
  const labelAt = [0, 7, 14, 21, 29].map((i) => shortDay(o.byDay[Math.min(i, o.byDay.length - 1)].day));

  return (
    <>
      <PageHeader
        title={first ? `Hello, ${first}` : "Hello"}
        lead={
          started
            ? `${int(o.sent)} emails sent in the last 30 days to an audience of ${int(subscribed)} subscribed contacts.`
            : "Three steps to your first campaign."
        }
        actions={<NewCampaignButton />}
      />

      {requests > 0 && (
        <Link href="/settings" className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] hover:underline">
          <span className="font-semibold">{requests === 1 ? "1 connection change waits for your approval" : `${requests} connection changes wait for your approval`}</span>
          <span className="text-muted">An agent asked. Nothing changes until you approve it in Settings.</span>
        </Link>
      )}

      {repliesWaiting > 0 && (
        <Link href="/social/inbox" className="mb-5 block rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] font-semibold hover:underline">
          {repliesWaiting === 1 ? "1 suggested answer waits for your approval" : `${repliesWaiting} suggested answers wait for your approval`}
        </Link>
      )}
      {boostsWaiting > 0 && (
        <Link href="/social/boosts" className="mb-5 block rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] font-semibold hover:underline">
          {boostsWaiting === 1 ? "1 boost waits for your approval" : `${boostsWaiting} boosts wait for your approval`}
        </Link>
      )}
      {socialWaiting > 0 && (
        <Link href="/social?status=approval" className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] hover:underline">
          <span className="font-semibold">{socialWaiting === 1 ? "1 social post waits for your approval" : `${socialWaiting} social posts wait for your approval`}</span>
          <span className="text-muted">An agent asked to post. Nothing goes out until you approve.</span>
        </Link>
      )}

      {waiting > 0 && (
        <Link href="/campaigns?status=approval" className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] hover:underline">
          <span className="font-semibold">{waiting === 1 ? "1 campaign waits for your approval" : `${waiting} campaigns wait for your approval`}</span>
          <span className="text-muted">An agent asked to send. Nothing goes out until you approve.</span>
        </Link>
      )}

      {shop.connected && (
        <Panel title="Your shop" aside={<span className="text-xs text-muted">Last 30 days</span>} className="mb-5">
          <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <div>
              <p className="text-xs text-muted">Revenue</p>
              <p className="num mt-1 font-display text-2xl font-semibold">{money(shop.revenueCents, shop.currency)}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Orders</p>
              <p className="num mt-1 font-display text-2xl font-semibold">{int(shop.orders)}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Revenue from campaigns</p>
              <p className="num mt-1 font-display text-2xl font-semibold">{money(shop.fromCampaigns.revenueCents, shop.currency)}</p>
              <p className="text-xs text-muted">{pct(shop.fromCampaigns.revenueCents, shop.revenueCents)} of revenue</p>
            </div>
            <div>
              <p className="text-xs text-muted">Orders from campaigns</p>
              <p className="num mt-1 font-display text-2xl font-semibold">{int(shop.fromCampaigns.orders)}</p>
              <p className="text-xs text-muted">within 5 days after a click</p>
            </div>
          </div>
          {risk.high > 0 && (
            <p className="mt-5 border-t border-line pt-4 text-[13.5px]">
              <span className="font-semibold">{risk.high === 1 ? "1 customer is" : `${int(risk.high)} customers are`} probably lost.</span>{" "}
              <span className="text-muted">They are three times later than usual with their next order.</span>{" "}
              <Link href="/reports" className="underline">
                See Reports
              </Link>
            </p>
          )}
        </Panel>
      )}

      {!started && (
        <Panel title="Get started" className="mb-5" flush>
          <ol className="mt-2 divide-y divide-line">
            {steps.map((s, i) => (
              <li key={s.title} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <span
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${s.done ? "bg-leaf text-white" : "border border-line text-muted"}`}
                  aria-label={s.done ? "Done" : `Step ${i + 1}`}
                >
                  {s.done ? <Check size={16} /> : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className={`font-semibold ${s.done ? "text-muted line-through" : ""}`}>{s.title}</p>
                  <p className="text-[13px] text-muted">{s.body}</p>
                </div>
                {!s.done && (
                  <Link href={s.href} className="inline-flex h-9 items-center rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
                    {s.action}
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </Panel>
      )}

      {started && (
        <>
          <Panel title="From sent to clicked" aside={<span className="text-xs text-muted">Email, last 30 days</span>} className="mb-5">
            {o.sent > 0 ? <Funnel steps={funnel} /> : <p className="text-[13px] text-muted">Nothing was sent in the last 30 days.</p>}
          </Panel>

          <div className="mb-5 grid gap-5 xl:grid-cols-[1fr_1fr]">
            <Panel
              title="Email activity"
              aside={<Legend items={[{ name: "Sent", color: "#b4bfd0" }, { name: "Opened", color: "#2347e6" }, { name: "Clicked", color: "#e9a93a" }]} />}
            >
              {o.sent + o.opened + o.clicked > 0 ? (
                <LineChart
                  labels={labelAt}
                  series={[
                    { name: "Sent", color: "#b4bfd0", values: o.byDay.map((d) => d.sent) },
                    { name: "Opened", color: "#2347e6", values: o.byDay.map((d) => d.opened), fill: true },
                    { name: "Clicked", color: "#e9a93a", values: o.byDay.map((d) => d.clicked) },
                  ]}
                />
              ) : (
                <p className="text-[13px] text-muted">Nothing was sent in the last 30 days.</p>
              )}
              <p className="mt-3 text-xs text-muted">Per day, in UTC. Opens include automatic opens by some mail apps.</p>
            </Panel>

            <Panel title="Latest campaigns" aside={<Link href="/campaigns" className="text-[13px] font-semibold text-blue hover:underline">All campaigns</Link>} flush>
              <table className="mt-2 w-full">
                <thead>
                  <tr className="border-y border-line bg-mist/50">
                    <th className={th}>Campaign</th>
                    <th className={th}>Status</th>
                    <th className={`${th} text-right`}>Opened</th>
                    <th className={`${th} text-right`}>Clicked</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {top.map((c) => {
                    const [label, tone] = statusLabel[c.status];
                    const st = stats.get(c.id)!;
                    return (
                      <tr key={c.id} className="hover:bg-mist/40">
                        <td className={td}>
                          <Link href={c.status === "draft" ? `/campaigns/${c.id}/edit` : `/campaigns/${c.id}`} className="font-medium hover:text-blue">
                            {c.name}
                          </Link>
                          <p className="num text-xs text-muted">{st.recipients ? `${int(st.recipients)} recipients` : "Not sent yet"}</p>
                        </td>
                        <td className={td}><Badge tone={tone}>{label}</Badge></td>
                        <td className={`${td} num text-right`}>{pct(st.opened, st.delivered)}</td>
                        <td className={`${td} num text-right`}>{pct(st.clicked, st.delivered)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Panel>
          </div>
        </>
      )}

      <HomePreview />
    </>
  );
}
