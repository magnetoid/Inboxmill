import Link from "next/link";
import { Mail } from "lucide-react";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { requireOwner } from "@/lib/session";
import { listCampaigns, type CampaignStatus } from "@/lib/campaigns/service";
import { NewCampaignButton, RowActions } from "./list-client";

const tabs = [
  { key: "all", label: "All", statuses: undefined },
  { key: "sent", label: "Sent", statuses: ["sending", "paused", "sent", "cancelled"] },
  { key: "scheduled", label: "Scheduled", statuses: ["scheduled"] },
  { key: "draft", label: "Draft", statuses: ["draft"] },
] as const satisfies readonly { key: string; label: string; statuses?: readonly CampaignStatus[] }[];

const statusLabel: Record<CampaignStatus, [string, Tone]> = {
  draft: ["Draft", "grey"],
  scheduled: ["Scheduled", "wheat"],
  sending: ["Sending", "blue"],
  paused: ["Paused", "wheat"],
  sent: ["Sent", "leaf"],
  cancelled: ["Cancelled", "grey"],
};

const when = (d: Date | null) => (d ? d.toLocaleDateString("en-IE", { day: "numeric", month: "short" }) : null);

export default async function Campaigns({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await requireOwner();
  const { status } = await searchParams;
  const tab = tabs.find((t) => t.key === status) ?? tabs[0];
  const rows = await listCampaigns(tab.statuses ? [...tab.statuses] : undefined);

  return (
    <>
      <PageHeader title="Campaigns" lead="One-off emails to everyone subscribed or to a saved filter." actions={<NewCampaignButton />} />

      <div className="mb-4 flex gap-1" role="tablist">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.key === "all" ? "/campaigns" : `/campaigns?status=${t.key}`}
            role="tab"
            aria-selected={tab.key === t.key}
            className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab.key === t.key ? "bg-ink text-white" : "text-muted hover:bg-surface"}`}
          >
            {t.label}
          </Link>
        ))}
      </div>

      <Panel flush>
        {rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <Mail className="text-blue" />
            <p className="font-semibold">{tab.key === "all" ? "No campaigns yet. Write your first one." : "Nothing here yet."}</p>
            {tab.key === "all" && <NewCampaignButton />}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-[13.5px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Campaign</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>Recipients</th>
                  <th className={`${th} text-right`}>Opened</th>
                  <th className={`${th} text-right`}>Clicked</th>
                  <th className={th}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((c) => {
                  const [label, tone] = statusLabel[c.status];
                  const editable = c.status === "draft" || c.status === "scheduled";
                  return (
                    <tr key={c.id} className="hover:bg-mist/50">
                      <td className={td}>
                        <Link href={editable ? `/campaigns/${c.id}/edit` : `/campaigns/${c.id}`} className="font-medium hover:text-blue">
                          {c.name}
                        </Link>
                        <p className="text-xs text-muted">
                          {c.subject || "No subject yet"}
                          {when(c.startedAt ?? c.scheduledAt) ? `, ${when(c.startedAt ?? c.scheduledAt)}` : ""}
                        </p>
                      </td>
                      <td className={td}><Badge tone={tone}>{label}</Badge></td>
                      <td className={`${td} num text-right text-muted`}>–</td>
                      <td className={`${td} num text-right text-muted`}>–</td>
                      <td className={`${td} num text-right text-muted`}>–</td>
                      <td className={`${td} text-right`}><RowActions id={c.id} canDelete={c.status === "draft"} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
