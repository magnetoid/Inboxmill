import { Check } from "lucide-react";
import { Badge, Button, PageHeader, Panel } from "@/components/ui";
import { integrations } from "@/lib/data";

const domains = [
  { name: "mail.fernandkettle.shop", use: "Campaigns and flows", checks: ["SPF", "DKIM", "DMARC"] },
  { name: "orders.fernandkettle.shop", use: "Order and shipping emails", checks: ["SPF", "DKIM", "DMARC"] },
];

export default function Settings() {
  const kinds = [...new Set(integrations.map((i) => i.kind))];
  return (
    <>
      <PageHeader title="Settings" lead="Connect your shop, choose who delivers your messages, and manage sending domains." />

      <Panel title="Sending domains" className="mb-5" flush>
        <ul className="mt-2 divide-y divide-line">
          {domains.map((d) => (
            <li key={d.name} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div>
                <p className="font-medium">{d.name}</p>
                <p className="text-xs text-muted">{d.use}</p>
              </div>
              <div className="flex gap-1.5">
                {d.checks.map((c) => (
                  <Badge key={c} tone="leaf">
                    <Check size={12} className="mr-1" />
                    {c}
                  </Badge>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Connections" flush>
        <div className="mt-2">
          {kinds.map((kind) => (
            <div key={kind} className="border-t border-line first:border-t-0">
              <h3 className="px-5 pt-4 text-[13px] font-medium text-muted">{kind}</h3>
              <ul className="grid gap-x-8 px-5 pb-3 sm:grid-cols-2">
                {integrations
                  .filter((i) => i.kind === kind)
                  .map((i) => (
                    <li key={i.name} className="flex items-center justify-between gap-3 py-2.5">
                      <div>
                        <p className="font-medium">{i.name}</p>
                        <p className="text-xs text-muted">{i.detail}</p>
                      </div>
                      {i.status === "Connected" ? <Badge tone="leaf">Connected</Badge> : <Button kind="quiet">Connect</Button>}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
}
