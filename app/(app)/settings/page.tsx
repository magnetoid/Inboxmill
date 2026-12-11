import { getBrand } from "@/lib/email/brand";
import { BrandPanel } from "./brand-panel";
import { Badge, PageHeader, Panel } from "@/components/ui";
import { baseUrl } from "@/lib/workspace/context";
import { requireUser } from "@/lib/session";
import { getActiveProviderRow } from "@/lib/providers";
import { listDomains } from "@/lib/domains/service";
import { DomainsPanel, type DomainRow } from "./domains-panel";
import { HOOK_KINDS, mailHookUrl } from "@/lib/providers/hooks";
import { ProviderPanel, type SavedProvider } from "./provider-form";
import { AgentAccessPanel, type KeyRow } from "./agent-access";
import { listKeys } from "@/lib/mcp/keys";
import { shopOverview } from "@/lib/shop/stats";
import { CONNECTORS } from "@/lib/connectors/registry";
import { listConnections } from "@/lib/connectors/store";
import { ConnectionsPanel, type ConnectionRow } from "./connections-panel";
import { ShopPanel } from "./shop-panel";
import { ChannelsPanel } from "./channels-panel";
import { JanusPanel } from "./janus-panel";
import { RequestsPanel } from "./requests-panel";
import { KIND_LABEL, listRequests } from "@/lib/mcp/connection-requests";
import { getJanusSettings } from "@/lib/janus/settings";
import { getTextSettings, quietZone } from "@/lib/channels/settings";
import { sendingRules, warmupToday } from "@/lib/campaigns/timing";
import { SendingPanel } from "./sending-panel";
import { pushCounts } from "@/lib/channels/push";
import { pushWorkerLine } from "@/lib/site/push-worker";
import { siteSeen } from "@/lib/site/events";
import { listSites } from "@/lib/site/sites";
import { InstallButton } from "../forms/forms-client";
import { listEndpoints } from "@/lib/events/endpoints";
import { EVENT_TYPES } from "@/lib/events/emit";
import { WebhooksPanel, type WebhookRow } from "./webhooks-panel";
import { TeamPanel, type InvitationRow, type MemberRow } from "./team-panel";
import { AddressPanel, WorkspacesPanel } from "./workspaces-panel";
import { currentWorkspace } from "@/lib/workspace/context";
import { baseUrlOf, cnameTarget, listWorkspaces } from "@/lib/workspace/service";
import { controlDb } from "@/db";
import { workspaces as workspacesTable } from "@/db/schema";
import { eq } from "drizzle-orm";
import { activity, listInvitations, listMembers } from "@/lib/team";
import { can } from "@/lib/roles";
import { LanguagePanel } from "./language-panel";
import { customerLocale } from "@/lib/i18n/server";
import { isLocale, type Locale } from "@/lib/i18n/locales";
import { user as userTable } from "@/db/schema";

async function Language({ meId, canManage }: { meId: string; canManage: boolean }) {
  const [[row], customer] = await Promise.all([controlDb.select({ locale: userTable.locale }).from(userTable).where(eq(userTable.id, meId)), customerLocale()]);
  return (
    <Panel id="language" title="Language" className="mb-5" flush>
      <LanguagePanel mine={isLocale(row?.locale) ? (row.locale as Locale) : null} customer={canManage ? customer : null} />
    </Panel>
  );
}

const at = (d: Date) => d.toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** The main workspace lists every workspace; any other shows its own address and domain. */
async function WorkspaceSettings() {
  const ws = await currentWorkspace();
  if (!ws.id) {
    const rows = (await listWorkspaces()).map((w) => ({ id: w.id, name: w.name, url: baseUrlOf(w), status: w.status, error: w.error, domain: w.customDomain, domainStatus: w.domainStatus }));
    return (
      <Panel id="workspaces" title="Workspaces" aside={<Badge tone="grey">{rows.length + 1} in all</Badge>} className="mb-5" flush>
        <WorkspacesPanel rows={rows} host={new URL(ws.baseUrl).host} />
      </Panel>
    );
  }
  const [row] = await controlDb.select().from(workspacesTable).where(eq(workspacesTable.id, ws.id));
  if (!row) return null;
  return (
    <Panel id="address" title="Address" aside={row.customDomain ? row.domainStatus === "active" ? <Badge tone="leaf">Own domain</Badge> : <Badge tone="wheat">Domain not pointing here</Badge> : <Badge tone="grey">Subdomain</Badge>} className="mb-5" flush>
      <AddressPanel url={ws.baseUrl} subdomainUrl={baseUrlOf({ slug: row.slug, customDomain: null, domainStatus: "none" })} domain={row.customDomain} domainStatus={row.domainStatus} target={cnameTarget(row)} canManage />
    </Panel>
  );
}

async function Team({ meId, canManage }: { meId: string; canManage: boolean }) {
  const members: MemberRow[] = (await listMembers()).map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role, you: m.id === meId }));
  const invitations: InvitationRow[] = canManage ? (await listInvitations()).map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt.toISOString(), invitedBy: i.invitedBy })) : [];
  return (
    <Panel id="team" title="Team" aside={<Badge tone="grey">{members.length === 1 ? "1 person" : `${members.length} people`}</Badge>} className="mb-5" flush>
      <TeamPanel members={members} invitations={invitations} canManage={canManage} />
    </Panel>
  );
}

async function Activity() {
  const rows = await activity(200);
  return (
    <Panel id="activity" title="Activity" aside={<span className="text-xs text-muted">Latest {rows.length}</span>} className="mt-5" flush>
      {rows.length === 0 ? (
        <p className="p-5 text-[13.5px] text-muted">Nothing yet. Invitations, role changes, approvals and connections show here.</p>
      ) : (
        <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
          {rows.map((r) => (
            <li key={r.id} className="grid grid-cols-[110px_1fr] gap-3 px-5 py-2.5 text-[13px] sm:grid-cols-[110px_180px_1fr]">
              <span className="num text-muted">{at(r.at)}</span>
              <span className="truncate font-medium">{r.who}</span>
              <span className="col-span-2 text-muted sm:col-span-1">{r.summary || r.action}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}


export default async function Settings() {
  const me = await requireUser("view");
  if (!can(me.role, "manage"))
    return (
      <>
        <PageHeader title="Settings" lead="Only the owner and admins change settings. Here is who is on the team." />
        <Language meId={me.id} canManage={false} />
        <Team meId={me.id} canManage={false} />
      </>
    );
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
  const domains: DomainRow[] = (await listDomains()).map((d) => ({ id: d.id, name: d.name, selector: d.dkimSelector, status: d.status, report: d.report, checkedAt: d.checkedAt?.toISOString() ?? null }));
  const shop = await shopOverview();
  const [text, push, timeZone] = await Promise.all([getTextSettings(), pushCounts(), quietZone()]);
  const [rules, warmup] = await Promise.all([sendingRules(), warmupToday()]);
  const janus = await getJanusSettings();
  const [seen, sites] = await Promise.all([siteSeen(true), listSites()]);
  const webhooks: WebhookRow[] = (await listEndpoints()).map((w) => ({ id: w.id, url: w.url, events: w.events, status: w.status, lastSuccessAt: w.lastSuccessAt?.toISOString() ?? null, lastFailureAt: w.lastFailureAt?.toISOString() ?? null, lastError: w.lastError }));
  const requests = (await listRequests()).filter((r) => r.status === "pending").map((r) => ({ id: r.id, kind: KIND_LABEL[r.kind], summary: r.summary, keyName: r.keyName, warning: r.warning, error: r.error, at: r.createdAt.toISOString() }));
  const base = await baseUrl();
  const hookUrls = Object.fromEntries(await Promise.all(HOOK_KINDS.map(async (k) => [k, await mailHookUrl(k)] as const)));
  const zones = [...new Set(["UTC", timeZone, ...Intl.supportedValuesOf("timeZone")])];
  const active = keys.filter((k) => !k.revoked).length;
  const connected = new Map((await listConnections()).map((c) => [c.connector, c]));
  const connections: ConnectionRow[] = CONNECTORS.map((c) => ({ id: c.id, label: c.label, group: c.group, detail: c.detail, panel: c.panel ?? null, fields: c.fields ?? [], connected: connected.has(c.id), config: (c.fields ? connected.get(c.id)?.config : null) ?? {}, error: connected.get(c.id)?.lastError ?? null }));
  return (
    <>
      <PageHeader title="Settings" lead="Connect your shop, choose who delivers your messages, and manage sending domains." />

      {requests.length > 0 && (
        <Panel title="Waiting for your approval" aside={<Badge tone="wheat">{requests.length === 1 ? "1 request" : `${requests.length} requests`}</Badge>} className="mb-5" flush>
          <RequestsPanel requests={requests} />
        </Panel>
      )}

      <Language meId={me.id} canManage />
      <Team meId={me.id} canManage />
      <WorkspaceSettings />

      <Panel id="mail" title="Mail provider" aside={row ? <Badge tone="leaf">Connected</Badge> : <Badge tone="wheat">Not connected</Badge>} className="mb-5" flush>
        <ProviderPanel saved={saved} webhookUrl={`${base}/api/webhooks/ses`} hookUrls={hookUrls} />
      </Panel>

      <Panel id="sending" title="Sending rules" className="mb-5" flush>
        <SendingPanel view={{ limitHours: rules.limitHours, warmup }} />
      </Panel>

      <Panel id="shop" title="Shop" aside={shop.connected ? shop.lastError ? <Badge tone="wheat">Needs a look</Badge> : <Badge tone="leaf">Connected</Badge> : <Badge tone="grey">Not connected</Badge>} className="mb-5" flush>
        <ShopPanel shop={shop.connected ? { platform: shop.platform, url: shop.url!, currency: shop.currency, webhooks: shop.webhooks, lastSyncAt: shop.lastSyncAt?.toISOString() ?? null, lastError: shop.lastError, products: shop.products, orders: shop.allOrders } : null} />
      </Panel>

      <Panel id="site" title="Site tracking and popups" aside={seen.hosts.length ? <Badge tone="leaf">Recording</Badge> : sites.length ? <Badge tone="wheat">No activity yet</Badge> : <Badge tone="grey">Not set up</Badge>} className="mb-5" flush>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5">
          <p className="max-w-[60ch] text-[13.5px] text-muted">
            {sites.length
              ? `One script on ${sites.join(", ")} records what visitors look at and shows your live forms and popups.`
              : "One script on your shop records what visitors look at and shows your live forms and popups. Add your shop's address to start recording."}
          </p>
          <InstallButton label="Set up site tracking" appUrl={base} seen={{ hosts: seen.hosts, last: seen.last?.toISOString() ?? null }} sites={sites} />
        </div>
      </Panel>

      <Panel id="text" title="Text messages and notifications" aside={text ? <Badge tone="leaf">Twilio connected</Badge> : <Badge tone="grey">Twilio not connected</Badge>} className="mb-5" flush>
        <ChannelsPanel view={{ text, hookUrl: `${base}/api/webhooks/twilio`, push, workerLine: pushWorkerLine(base), timeZone, zones }} />
      </Panel>

      <Panel title="Janus" aside={janus.hasKey ? <Badge tone="leaf">Connected</Badge> : <Badge tone="grey">Not connected</Badge>} className="mb-5" flush>
        <JanusPanel url={janus.url} hasKey={janus.hasKey} door={`${base}/api/mcp`} />
      </Panel>

      <Panel id="agents" title="Agent and API access" aside={active ? <Badge tone="leaf">{active === 1 ? "1 key" : `${active} keys`}</Badge> : <Badge tone="grey">No keys</Badge>} className="mb-5" flush>
        <AgentAccessPanel keys={keys} address={`${base}/api/mcp`} api={`${base}/api/v1`} />
      </Panel>

      <Panel id="webhooks" title="Webhooks" aside={webhooks.length ? <Badge tone="leaf">{webhooks.length === 1 ? "1 address" : `${webhooks.length} addresses`}</Badge> : <Badge tone="grey">None</Badge>} className="mb-5" flush>
        <WebhooksPanel rows={webhooks} choices={Object.entries(EVENT_TYPES).map(([type, help]) => ({ type, help }))} />
      </Panel>

      <Panel id="brand" title="Brand" className="mb-5" flush>
        <BrandPanel brand={await getBrand()} />
      </Panel>

      <Panel id="domains" title="Sending domains" className="mb-5" flush>
        <DomainsPanel rows={domains} fromDomain={row?.fromEmail.split("@")[1]?.toLowerCase() ?? null} />
      </Panel>

      <Panel id="connections" title="Connections" flush>
        <ConnectionsPanel rows={connections} />
      </Panel>

      <Activity />
    </>
  );
}
