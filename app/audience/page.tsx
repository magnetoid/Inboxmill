"use client";

import { useState } from "react";
import { Plus, Upload, X } from "lucide-react";
import { Badge, Button, Delta, Meter, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { contacts, eur, int, segments } from "@/lib/data";

const kindTone: Record<string, Tone> = { Rule: "grey", Predicted: "wheat", Lifecycle: "blue" };

export default function Audience() {
  const [view, setView] = useState<"Contacts" | "Segments">("Contacts");
  const [open, setOpen] = useState<(typeof contacts)[number] | null>(null);

  return (
    <>
      <PageHeader
        title="Audience"
        lead="24,860 contacts. Every profile carries orders, browsing and a forecast of what they do next."
        actions={
          <>
            <Button kind="quiet">
              <Upload size={15} /> Import
            </Button>
            <Button>
              <Plus size={15} /> New segment
            </Button>
          </>
        }
      />

      <div className="mb-4 flex gap-1" role="tablist">
        {(["Contacts", "Segments"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={view === t}
            onClick={() => setView(t)}
            className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${view === t ? "bg-ink text-white" : "text-muted hover:bg-surface"}`}
          >
            {t}
          </button>
        ))}
      </div>

      {view === "Contacts" ? (
        <div className={`grid gap-5 ${open ? "xl:grid-cols-[1fr_320px]" : ""}`}>
          <Panel flush>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr className="border-b border-line">
                    <th className={th}>Contact</th>
                    <th className={th}>Stage</th>
                    <th className={`${th} text-right`}>Orders</th>
                    <th className={`${th} text-right`}>Spent</th>
                    <th className={`${th} text-right`}>Expected value</th>
                    <th className={th}>Churn risk</th>
                    <th className={th}>Next order</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {contacts.map((c) => (
                    <tr
                      key={c.email}
                      onClick={() => setOpen(c)}
                      className={`cursor-pointer ${open?.email === c.email ? "bg-blue-soft/50" : "hover:bg-mist/50"}`}
                    >
                      <td className={td}>
                        <button className="text-left" onClick={() => setOpen(c)}>
                          <span className="block font-medium">{c.name}</span>
                          <span className="block text-xs text-muted">{c.email}</span>
                        </button>
                      </td>
                      <td className={td}>
                        <Badge tone={c.stageTone}>{c.stage}</Badge>
                      </td>
                      <td className={`${td} num text-right`}>{c.orders}</td>
                      <td className={`${td} num text-right`}>{eur(c.spent)}</td>
                      <td className={`${td} num text-right font-medium`}>{eur(c.clv)}</td>
                      <td className={td}>
                        <div className="flex w-28 items-center gap-2">
                          <Meter value={c.churn} tone={c.churn > 60 ? "stamp" : c.churn > 30 ? "wheat" : "leaf"} />
                          <span className="num w-8 text-xs text-muted">{c.churn}%</span>
                        </div>
                      </td>
                      <td className={`${td} text-[13px] text-muted`}>{c.nextOrder}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          {open && (
            <Panel className="self-start">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <span className="grid h-11 w-11 place-items-center rounded-full bg-ink font-display text-sm font-semibold text-white">
                    {open.name
                      .split(" ")
                      .map((p) => p[0])
                      .join("")}
                  </span>
                  <div>
                    <h2 className="font-display text-base font-semibold">{open.name}</h2>
                    <p className="text-xs text-muted">
                      {open.city}, seen {open.lastSeen}
                    </p>
                  </div>
                </div>
                <button aria-label="Close profile" onClick={() => setOpen(null)} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist">
                  <X size={16} />
                </button>
              </div>

              <dl className="mt-5 grid grid-cols-2 gap-4">
                <div>
                  <dt className="text-xs text-muted">Spent so far</dt>
                  <dd className="num font-display text-lg font-semibold">{eur(open.spent)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Expected next 12 months</dt>
                  <dd className="num font-display text-lg font-semibold">{eur(open.clv - open.spent > 0 ? open.clv - open.spent : 0)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Next order</dt>
                  <dd className="font-semibold">{open.nextOrder}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Best time to send</dt>
                  <dd className="font-semibold">Tue, 19:30</dd>
                </div>
              </dl>

              <p className="mt-5 text-xs text-muted">Can be reached by</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {open.channels.map((ch) => (
                  <Badge key={ch} tone="blue">
                    {ch}
                  </Badge>
                ))}
              </div>

              <p className="mt-5 text-xs text-muted">Recent activity</p>
              <ol className="mt-2 space-y-2.5 border-l border-line pl-4 text-[13px]">
                <li>
                  <span className="font-medium">Opened</span> Winter oolong drop <span className="text-muted">3 Dec</span>
                </li>
                <li>
                  <span className="font-medium">Viewed</span> Tieguanyin 50 g <span className="text-muted">3 Dec</span>
                </li>
                <li>
                  <span className="font-medium">Ordered</span> 2 items, €46 <span className="text-muted">21 Nov</span>
                </li>
                <li>
                  <span className="font-medium">Entered</span> Abandoned cart flow <span className="text-muted">20 Nov</span>
                </li>
              </ol>
            </Panel>
          )}
        </div>
      ) : (
        <Panel flush>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Segment</th>
                  <th className={th}>Kind</th>
                  <th className={`${th} text-right`}>Contacts</th>
                  <th className={`${th} text-right`}>30 days</th>
                  <th className={th}>Share of audience</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {segments.map((s) => (
                  <tr key={s.name} className="hover:bg-mist/50">
                    <td className={td}>
                      <p className="font-medium">{s.name}</p>
                      <p className="text-xs text-muted">{s.rule}</p>
                    </td>
                    <td className={td}>
                      <Badge tone={kindTone[s.kind]}>{s.kind}</Badge>
                    </td>
                    <td className={`${td} num text-right font-medium`}>{int(s.size)}</td>
                    <td className={`${td} text-right`}>
                      <Delta value={s.growth} />
                    </td>
                    <td className={td}>
                      <div className="w-40">
                        <Meter value={(s.size / 24860) * 100} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}
