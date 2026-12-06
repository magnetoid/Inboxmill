"use client";

import { useState } from "react";
import { Clock, GitBranch, Mail, MessageSquareText, Plus, ShoppingCart, Flag } from "lucide-react";
import { Badge, Button, PageHeader, Panel, type Tone } from "@/components/ui";
import { Spark } from "@/components/charts";
import { eur, flows, int } from "@/lib/data";

const statusTone: Record<string, Tone> = { Live: "leaf", Paused: "wheat", Draft: "grey" };

type Node = {
  id: string;
  kind: "trigger" | "wait" | "split" | "email" | "sms" | "end";
  title: string;
  sub: string;
  stats?: { label: string; value: string }[];
};

const kindStyle: Record<Node["kind"], { icon: typeof Mail; chip: string; label: string }> = {
  trigger: { icon: ShoppingCart, chip: "bg-ink text-white", label: "Trigger" },
  wait: { icon: Clock, chip: "bg-mist text-muted", label: "Wait" },
  split: { icon: GitBranch, chip: "bg-wheat-soft text-[#8a5d0c]", label: "Split" },
  email: { icon: Mail, chip: "bg-blue-soft text-blue", label: "Email" },
  sms: { icon: MessageSquareText, chip: "bg-leaf-soft text-leaf", label: "SMS" },
  end: { icon: Flag, chip: "bg-mist text-muted", label: "End" },
};

const trunk: Node[] = [
  { id: "t", kind: "trigger", title: "Started checkout", sub: "Leaves the flow when an order is placed", stats: [{ label: "Entered, 30 days", value: "2,840" }] },
  { id: "w1", kind: "wait", title: "Wait 1 hour", sub: "Copilot suggests 30 minutes" },
  {
    id: "e1",
    kind: "email",
    title: "You left something steeping",
    sub: "Shows the cart, no discount",
    stats: [
      { label: "Opened", value: "58.1%" },
      { label: "Clicked", value: "17.4%" },
      { label: "Ordered", value: "7.9%" },
      { label: "Sales", value: "€7,640" },
    ],
  },
  { id: "w2", kind: "wait", title: "Wait 1 day", sub: "Skips quiet hours, 21:00 to 08:00" },
  { id: "s", kind: "split", title: "Cart worth over €60?", sub: "Yes gets free shipping, no gets a reminder" },
];

const yes: Node[] = [
  {
    id: "e2",
    kind: "email",
    title: "Free shipping on your cart",
    sub: "Code made per person, valid 48 hours",
    stats: [
      { label: "Opened", value: "49.3%" },
      { label: "Clicked", value: "14.0%" },
      { label: "Ordered", value: "9.2%" },
      { label: "Sales", value: "€4,480" },
    ],
  },
  {
    id: "sms",
    kind: "sms",
    title: "SMS: code ends tonight",
    sub: "Only if they agreed to SMS",
    stats: [
      { label: "Clicked", value: "21.6%" },
      { label: "Ordered", value: "6.1%" },
      { label: "Sales", value: "€1,210" },
    ],
  },
];

const no: Node[] = [
  {
    id: "e3",
    kind: "email",
    title: "Still thinking it over?",
    sub: "Reviews for the items in the cart",
    stats: [
      { label: "Opened", value: "41.7%" },
      { label: "Clicked", value: "8.8%" },
      { label: "Ordered", value: "3.0%" },
      { label: "Sales", value: "€880" },
    ],
  },
];

function NodeCard({ node, selected, onSelect }: { node: Node; selected: boolean; onSelect: (n: Node) => void }) {
  const s = kindStyle[node.kind];
  const Icon = s.icon;
  return (
    <button
      onClick={() => onSelect(node)}
      aria-pressed={selected}
      className={`w-[250px] rounded-xl border bg-surface p-3 text-left shadow-[0_1px_0_rgba(20,33,61,0.06)] ${
        selected ? "border-blue ring-2 ring-blue/25" : "border-line hover:border-ink/30"
      }`}
    >
      <span className={`mb-2 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs font-medium ${s.chip}`}>
        <Icon size={13} /> {s.label}
      </span>
      <p className="font-semibold leading-snug">{node.title}</p>
      <p className="text-xs text-muted">{node.sub}</p>
    </button>
  );
}

const Wire = ({ h = 22 }: { h?: number }) => <div className="mx-auto w-px bg-[#b3bdcd]" style={{ height: h }} />;

function Column({ nodes, sel, onSelect }: { nodes: Node[]; sel: string; onSelect: (n: Node) => void }) {
  return (
    <div className="flex flex-col items-center">
      {nodes.map((n, i) => (
        <div key={n.id} className="flex flex-col items-center">
          {i > 0 && <Wire />}
          <NodeCard node={n} selected={sel === n.id} onSelect={onSelect} />
        </div>
      ))}
    </div>
  );
}

export default function Flows() {
  const [flowId, setFlowId] = useState("cart");
  const [node, setNode] = useState<Node>(trunk[2]);
  const flow = flows.find((f) => f.id === flowId)!;

  return (
    <>
      <PageHeader
        preview
        title="Flows"
        lead="Messages that send themselves when a shopper does something, or when Inboxmill predicts they will."
        actions={
          <Button>
            <Plus size={15} /> New flow
          </Button>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[300px_1fr]">
        <Panel flush className="self-start">
          <ul className="divide-y divide-line">
            {flows.map((f) => (
              <li key={f.id}>
                <button
                  onClick={() => setFlowId(f.id)}
                  aria-pressed={flowId === f.id}
                  className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left first:rounded-t-xl ${
                    flowId === f.id ? "bg-blue-soft/60" : "hover:bg-mist/60"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-medium">{f.name}</span>
                      <Badge tone={statusTone[f.status]}>{f.status}</Badge>
                    </span>
                    <span className="block truncate text-xs text-muted">{f.trigger}</span>
                  </span>
                  <span className="num shrink-0 text-right text-[13px] font-medium">{f.revenue ? eur(f.revenue) : "–"}</span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel flush>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
            <div>
              <h2 className="font-display text-lg font-semibold">{flow.name}</h2>
              <p className="text-xs text-muted">{flow.trigger}</p>
            </div>
            <div className="flex items-center gap-5">
              <div className="text-right">
                <p className="text-xs text-muted">Entered</p>
                <p className="num font-semibold">{int(flow.entered)}</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-muted">Ordered</p>
                <p className="num font-semibold">{flow.placedOrder}%</p>
              </div>
              <Spark values={flow.trend} />
              <Button kind="quiet">{flow.status === "Live" ? "Pause" : "Turn on"}</Button>
            </div>
          </div>

          {flowId === "cart" ? (
            <div className="grid lg:grid-cols-[1fr_270px]">
              <div className="canvas-dots overflow-x-auto rounded-bl-xl p-6">
                <div className="mx-auto flex w-max flex-col items-center">
                  <Column nodes={trunk} sel={node.id} onSelect={setNode} />
                  <Wire h={16} />
                  {/* branch bar */}
                  <div className="h-px w-[290px] bg-[#b3bdcd]" />
                  <div className="flex gap-10">
                    {[
                      { label: "Yes", nodes: yes },
                      { label: "No", nodes: no },
                    ].map((b) => (
                      <div key={b.label} className="flex flex-col items-center">
                        <Wire h={10} />
                        <span className="rounded-full border border-line bg-surface px-2 text-xs font-medium text-muted">{b.label}</span>
                        <Wire h={10} />
                        <Column nodes={b.nodes} sel={node.id} onSelect={setNode} />
                        <Wire />
                        <span className="flex items-center gap-1 text-xs text-muted">
                          <Flag size={12} /> End
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <aside className="border-t border-line p-5 lg:border-l lg:border-t-0">
                <span className={`inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium ${kindStyle[node.kind].chip}`}>
                  {kindStyle[node.kind].label}
                </span>
                <h3 className="mt-2 font-display text-base font-semibold leading-snug">{node.title}</h3>
                <p className="text-[13px] text-muted">{node.sub}</p>
                {node.stats ? (
                  <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
                    {node.stats.map((s) => (
                      <div key={s.label}>
                        <dt className="text-xs text-muted">{s.label}</dt>
                        <dd className="num font-display text-lg font-semibold">{s.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-4 text-[13px] text-muted">This step has no numbers of its own.</p>
                )}
                <div className="mt-5 flex gap-2">
                  <Button kind="quiet">Edit step</Button>
                  {(node.kind === "email" || node.kind === "sms") && <Button kind="quiet">Test A/B</Button>}
                </div>
              </aside>
            </div>
          ) : (
            <div className="canvas-dots grid min-h-[320px] place-items-center rounded-b-xl p-8 text-center">
              <div>
                <p className="font-display text-lg font-semibold">The builder for this flow is not drawn yet</p>
                <p className="mt-1 text-muted">Open Abandoned cart to see how a flow looks.</p>
                <div className="mt-3 inline-block">
                  <Button onClick={() => setFlowId("cart")}>Open Abandoned cart</Button>
                </div>
              </div>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
