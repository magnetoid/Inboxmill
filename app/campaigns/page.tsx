"use client";

import { useState } from "react";
import { Bell, FlaskConical, Mail, MessageCircle, MessageSquareText, Plus, X } from "lucide-react";
import { Badge, Button, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { campaigns, eur, int, type Channel } from "@/lib/data";

const channelIcon: Record<Channel, typeof Mail> = { Email: Mail, SMS: MessageSquareText, Push: Bell, WhatsApp: MessageCircle };
const statusTone: Record<string, Tone> = { Sent: "leaf", Sending: "blue", Scheduled: "wheat", Draft: "grey" };
const tabs = ["All", "Sent", "Scheduled", "Draft"] as const;

export default function Campaigns() {
  const [tab, setTab] = useState<(typeof tabs)[number]>("All");
  const [creating, setCreating] = useState(false);
  const [channel, setChannel] = useState<Channel>("Email");
  const rows = campaigns.filter((c) => tab === "All" || c.status === tab || (tab === "Sent" && c.status === "Sending"));

  return (
    <>
      <PageHeader
        title="Campaigns"
        lead="One-off messages to a segment, by email, SMS, push or WhatsApp."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus size={15} /> New campaign
          </Button>
        }
      />

      <div className="mb-4 flex gap-1" role="tablist">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab === t ? "bg-ink text-white" : "text-muted hover:bg-surface"}`}
          >
            {t}
          </button>
        ))}
      </div>

      <Panel flush>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Campaign</th>
                <th className={th}>Status</th>
                <th className={th}>Sent to</th>
                <th className={`${th} text-right`}>Recipients</th>
                <th className={`${th} text-right`}>Opened</th>
                <th className={`${th} text-right`}>Clicked</th>
                <th className={`${th} text-right`}>Sales</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((c) => {
                const Icon = channelIcon[c.channel];
                return (
                  <tr key={c.name} className="hover:bg-mist/50">
                    <td className={td}>
                      <div className="flex items-center gap-3">
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-soft text-blue">
                          <Icon size={16} />
                        </span>
                        <div>
                          <p className="font-medium">{c.name}</p>
                          <p className="flex items-center gap-1.5 text-xs text-muted">
                            {c.channel}, {c.when}
                            {c.test && (
                              <span className="inline-flex items-center gap-1 text-blue">
                                <FlaskConical size={12} /> {c.test}
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className={td}>
                      <Badge tone={statusTone[c.status]}>{c.status}</Badge>
                    </td>
                    <td className={`${td} text-[13px] text-muted`}>{c.segment}</td>
                    <td className={`${td} num text-right`}>{c.sent ? int(c.sent) : "–"}</td>
                    <td className={`${td} num text-right`}>{c.open !== null ? `${c.open}%` : "–"}</td>
                    <td className={`${td} num text-right`}>{c.click !== null ? `${c.click}%` : "–"}</td>
                    <td className={`${td} num text-right font-medium`}>{c.revenue ? eur(c.revenue) : "–"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {creating && (
        <div className="fixed inset-0 z-20 grid place-items-center bg-ink/40 p-4" onClick={() => setCreating(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="New campaign"
            className="w-full max-w-lg rounded-2xl bg-surface p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold">New campaign</h2>
              <button aria-label="Close" onClick={() => setCreating(false)} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist">
                <X size={17} />
              </button>
            </div>

            <p className="mb-2 text-[13px] font-medium">Channel</p>
            <div className="mb-4 grid grid-cols-4 gap-2">
              {(Object.keys(channelIcon) as Channel[]).map((ch) => {
                const Icon = channelIcon[ch];
                return (
                  <button
                    key={ch}
                    onClick={() => setChannel(ch)}
                    aria-pressed={channel === ch}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 text-[13px] font-medium ${
                      channel === ch ? "border-blue bg-blue-soft text-blue" : "border-line hover:bg-mist"
                    }`}
                  >
                    <Icon size={18} />
                    {ch}
                  </button>
                );
              })}
            </div>

            <label className="mb-3 block">
              <span className="mb-1 block text-[13px] font-medium">Name</span>
              <input defaultValue="Free shipping weekend" className="h-9 w-full rounded-lg border border-line px-3" />
            </label>
            <label className="mb-3 block">
              <span className="mb-1 block text-[13px] font-medium">Send to</span>
              <select className="h-9 w-full rounded-lg border border-line bg-surface px-2">
                <option>Likely to buy this week (1,385)</option>
                <option>Engaged 90 days (18,420)</option>
                <option>VIP, 3+ orders (2,140)</option>
              </select>
            </label>
            <label className="mb-5 flex items-start gap-2.5 rounded-xl bg-wheat-soft p-3">
              <input type="checkbox" defaultChecked className="mt-0.5 accent-blue" />
              <span className="text-[13px]">
                <span className="font-semibold">Send at each person&apos;s best time.</span> Inboxmill picks the hour each contact usually
                opens.
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <Button kind="quiet" onClick={() => setCreating(false)}>
                Cancel
              </Button>
              <Button onClick={() => setCreating(false)}>Create draft</Button>
            </div>
            <p className="mt-3 text-right text-xs text-muted">Dummy screen: nothing is saved yet.</p>
          </div>
        </div>
      )}
    </>
  );
}
