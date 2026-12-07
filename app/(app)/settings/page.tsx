import { Check } from "lucide-react";
import { Badge, Button, PageHeader, Panel } from "@/components/ui";
import { integrations } from "@/lib/data";
import { PreviewMark } from "@/components/preview-mark";
import { env } from "@/lib/env";
import { requireOwner } from "@/lib/session";
import { getActiveProviderRow } from "@/lib/providers";
import { ProviderPanel, type SavedProvider } from "./provider-form";
import { AgentAccessPanel, type KeyRow } from "./agent-access";
import { listKeys } from "@/lib/mcp/keys";
import { shopOverview } from "@/lib/shop/stats";
import { ShopPanel } from "./shop-panel";
import { ChannelsPanel } from "./channels-panel";
import { JanusPanel } from "./janus-panel";
import { RequestsPanel } from "./requests-panel";
import { KIND_LABEL, listRequests } from "@/lib/mcp/connection-requests";
import { getJanusSettings } from "@/lib/janus/settings";
import { getTextSettings, quietZone } from "@/lib/channels/settings";
import { twilioHookUrl } from "@/lib/channels/twilio";
import { pushCounts } from "@/lib/channels/push";
import { pushWorkerLine } from "@/lib/site/push-worker";

const domains = [
  { name: "mail.fernandkettle.shop", use: "Campaigns and flows", checks: ["SPF", "DKIM", "DMARC"] },
  { name: "orders.fernandkettle.shop", use: "Order and shipping emails", checks: ["SPF", "DKIM", "DMARC"] },
];

export default async function Settings() {
  await requireOwner();
  const row = await getActiveProviderRow();
  const saved: SavedProvider = row
    ? {
        kind: row.kind,
        config: row.config as Record<string, string | number | boolean>,
        fromName: row.fromName,
        fromEmail: row.fromEmail,
        ratePerSecond: row.ratePerSecond,
        lastNotificationAt: row.lastNotificationAt?.toISOString() ?? null,
      }
    : null;
  const keys: KeyRow[] = (await listKeys()).map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    access: k.access,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
    revoked: k.revokedAt !== null,
  }));
  const shop = await shopOverview();
  const [text, push, timeZone] = await Promise.all([getTextSettings(), pushCounts(), quietZone()]);
  const janus = await getJanusSettings();
  const requests = (await listRequests()).filter((r) => r.status === "pending").map((r) => ({ id: r.id, kind: KIND_LABEL[r.kind], summary: r.summary, keyName: r.keyName, warning: r.warning, error: r.error, at: r.createdAt.toISOString() }));
  const zones = [...new Set(["UTC", timeZone, ...Intl.supportedValuesOf("timeZone")])];
  const active = keys.filter((k) => !k.revoked).length;
  const kinds = [...new Set(integrations.map((i) => i.kind))];
  return (
    <>
      <PageHeader title="Settings" lead="Connect your shop, choose who delivers your messages, and manage sending domains." />

      {requests.length > 0 && (
        <Panel title="Waiting for your approval" aside={<Badge tone="wheat">{requests.length === 1 ? "1 request" : `${requests.length} requests`}</Badge>} className="mb-5" flush>
          <RequestsPanel requests={requests} />
        </Panel>
      )}

      <Panel title="Mail provider" aside={row ? <Badge tone="leaf">Connected</Badge> : <Badge tone="wheat">Not connected</Badge>} className="mb-5" flush>
        <ProviderPanel saved={saved} webhookUrl={`${env.APP_URL}/api/webhooks/ses`} />
      </Panel>

      <Panel title="Shop" aside={shop.connected ? shop.lastError ? <Badge tone="wheat">Needs a look</Badge> : <Badge tone="leaf">Connected</Badge> : <Badge tone="grey">Not connected</Badge>} className="mb-5" flush>
        <ShopPanel shop={shop.connected ? { url: shop.url!, currency: shop.currency, webhooks: shop.webhooks, lastSyncAt: shop.lastSyncAt?.toISOString() ?? null, lastError: shop.lastError, products: shop.products, orders: shop.allOrders } : null} />
      </Panel>

      <Panel title="Text messages and notifications" aside={text ? <Badge tone="leaf">Twilio connected</Badge> : <Badge tone="grey">Twilio not connected</Badge>} className="mb-5" flush>
        <ChannelsPanel view={{ text, hookUrl: twilioHookUrl(), push, workerLine: pushWorkerLine(env.APP_URL), timeZone, zones }} />
      </Panel>

      <Panel title="Janus" aside={janus.hasKey ? <Badge tone="leaf">Connected</Badge> : <Badge tone="grey">Not connected</Badge>} className="mb-5" flush>
        <JanusPanel url={janus.url} hasKey={janus.hasKey} door={`${env.APP_URL}/api/mcp`} />
      </Panel>

      <Panel title="Agent access" aside={active ? <Badge tone="leaf">{active === 1 ? "1 key" : `${active} keys`}</Badge> : <Badge tone="grey">No keys</Badge>} className="mb-5" flush>
        <AgentAccessPanel keys={keys} address={`${env.APP_URL}/api/mcp`} />
      </Panel>

      <Panel title="Sending domains" aside={<PreviewMark />} className="mb-5" flush>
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

      <Panel title="Connections" aside={<PreviewMark />} flush>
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
