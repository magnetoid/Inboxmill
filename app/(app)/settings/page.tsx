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
import { tracking } from "@/lib/tracking";
import { quietCount, sunset } from "@/lib/contacts/quiet";
import { MeasuringPanel } from "./measuring-panel";
import { getPostDrafts } from "@/lib/email/new-posts";
import { listTemplates } from "@/lib/email/templates";
import { HubPanel } from "./hub-panel";
import { getHubSettings } from "@/lib/hub/settings";
import { mostWished, wishCounts } from "@/lib/hub/wishlist";
import { BlogPanel } from "./blog-panel";
import { QuietPanel } from "./quiet-panel";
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
import { customerLocale, getFormat, getT } from "@/lib/i18n/server";
import { isLocale, type Locale } from "@/lib/i18n/locales";
import { user as userTable } from "@/db/schema";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

async function Language({ meId, canManage }: { meId: string; canManage: boolean }) {
  const [[row], customer] = await Promise.all([controlDb.select({ locale: userTable.locale }).from(userTable).where(eq(userTable.id, meId)), customerLocale()]);
  const t = await getT();
  return (
    <Panel id="language" title={t("Language")} className="mb-5" flush>
      <LanguagePanel mine={isLocale(row?.locale) ? (row.locale as Locale) : null} customer={canManage ? customer : null} />
    </Panel>
  );
}

/** The main workspace lists every workspace; any other shows its own address and domain. */
async function WorkspaceSettings() {
  const ws = await currentWorkspace();
  const t = await getT();
  if (!ws.id) {
    const rows = (await listWorkspaces()).map((w) => ({ id: w.id, name: w.name, url: baseUrlOf(w), status: w.status, error: w.error, domain: w.customDomain, domainStatus: w.domainStatus }));
    return (
      <Panel id="workspaces" title={t("Workspaces")} aside={<Badge tone="grey">{t("{n, number} in all", { n: rows.length + 1 })}</Badge>} className="mb-5" flush>
        <WorkspacesPanel rows={rows} host={new URL(ws.baseUrl).host} />
      </Panel>
    );
  }
  const [row] = await controlDb.select().from(workspacesTable).where(eq(workspacesTable.id, ws.id));
  if (!row) return null;
  return (
    <Panel id="address" title={t("Address")} aside={row.customDomain ? row.domainStatus === "active" ? <Badge tone="leaf">{t("Own domain")}</Badge> : <Badge tone="wheat">{t("Domain not pointing here")}</Badge> : <Badge tone="grey">{t("Subdomain")}</Badge>} className="mb-5" flush>
      <AddressPanel url={ws.baseUrl} subdomainUrl={baseUrlOf({ slug: row.slug, customDomain: null, domainStatus: "none" })} domain={row.customDomain} domainStatus={row.domainStatus} target={cnameTarget(row)} canManage />
    </Panel>
  );
}

async function Team({ meId, canManage }: { meId: string; canManage: boolean }) {
  const members: MemberRow[] = (await listMembers()).map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role, you: m.id === meId }));
  const invitations: InvitationRow[] = canManage ? (await listInvitations()).map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt.toISOString(), invitedBy: i.invitedBy })) : [];
  const t = await getT();
  return (
    <Panel id="team" title={t("Team")} aside={<Badge tone="grey">{t("{n, plural, one {# person} other {# people}}", { n: members.length })}</Badge>} className="mb-5" flush>
      <TeamPanel members={members} invitations={invitations} canManage={canManage} />
    </Panel>
  );
}

async function Activity() {
  const rows = await activity(200);
  const [t, f] = await Promise.all([getT(), getFormat()]);
  return (
    <Panel id="activity" title={t("Activity")} aside={<span className="text-xs text-muted">{t("Latest {n, number}", { n: rows.length })}</span>} flush>
      {rows.length === 0 ? (
        <p className="p-5 text-[13.5px] text-muted">{t("Nothing yet. Invitations, role changes, approvals and connections show here.")}</p>
      ) : (
        <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
          {rows.map((r) => (
            <li key={r.id} className="grid grid-cols-[110px_1fr] gap-3 px-5 py-2.5 text-[13px] sm:grid-cols-[110px_180px_1fr]">
              <span className="num text-muted">{f.dateTime(r.at)}</span>
              <span className="truncate font-medium">{r.who}</span>
              <span className="col-span-2 text-muted sm:col-span-1">{r.summary || r.action}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}


export const generateMetadata = titled(m("Settings"));

export default async function Settings() {
  const me = await requireUser("view");
  const t = await getT();
  if (!can(me.role, "manage"))
    return (
      <>
        <PageHeader title={t("Settings")} lead={t("Only the owner and admins change settings. Here is who is on the team.")} />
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
        lastError: row.lastError,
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
  const [rules, warmup, measuring, quietRule, quietNow, postDrafts, ownTemplates] = await Promise.all([sendingRules(), warmupToday(), tracking(), sunset(), quietCount(), getPostDrafts(), listTemplates()]);
  const janus = await getJanusSettings();
  const [seen, sites] = await Promise.all([siteSeen(true), listSites()]);
  const webhooks: WebhookRow[] = (await listEndpoints()).map((w) => ({ id: w.id, url: w.url, events: w.events, status: w.status, lastSuccessAt: w.lastSuccessAt?.toISOString() ?? null, lastFailureAt: w.lastFailureAt?.toISOString() ?? null, lastError: w.lastError }));
  const requests = (await listRequests()).filter((r) => r.status === "pending").map((r) => ({ id: r.id, kind: KIND_LABEL[r.kind], summary: r.summary, keyName: r.keyName, warning: r.warning, error: r.error, at: r.createdAt.toISOString() }));
  const base = await baseUrl();
  const [hub, wished, lists] = await Promise.all([getHubSettings(), mostWished(5), wishCounts()]);
  const hookUrls = Object.fromEntries(await Promise.all(HOOK_KINDS.map(async (k) => [k, await mailHookUrl(k)] as const)));
  const zones = [...new Set(["UTC", timeZone, ...Intl.supportedValuesOf("timeZone")])];
  const active = keys.filter((k) => !k.revoked).length;
  const connected = new Map((await listConnections()).map((c) => [c.connector, c]));
  const connections: ConnectionRow[] = CONNECTORS.map((c) => ({ id: c.id, label: c.label, group: c.group, detail: c.detail, panel: c.panel ?? null, fields: c.fields ?? [], connected: connected.has(c.id), config: (c.fields ? connected.get(c.id)?.config : null) ?? {}, error: connected.get(c.id)?.lastError ?? null }));
  // The ones people look for, and only panels that every owner and admin has.
  const parts = [["mail", t("Mail provider")], ["brand", t("Brand")], ["domains", t("Sending domains")], ["sending", t("Sending rules")], ["team", t("Team")], ["text", t("Text messages")], ["site", t("Site tracking and popups")], ["shop", t("Shop")], ["connections", t("Connections")], ["agents", t("Agent and API access")]];
  return (
    <>
      <PageHeader title={t("Settings")} lead={t("Choose who delivers your messages, manage sending domains, and connect a shop if you have one.")} />

      <nav aria-label={t("Parts of this page")} className="-mt-2 mb-5 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        {parts.map(([id, name]) => (
          <a key={id} href={`#${id}`} className="py-1 font-medium text-muted hover:text-blue hover:underline">{name}</a>
        ))}
      </nav>

      {requests.length > 0 && (
        <Panel title={t("Waiting for your approval")} aside={<Badge tone="wheat">{t("{n, plural, one {# request} other {# requests}}", { n: requests.length })}</Badge>} className="mb-5" flush>
          <RequestsPanel requests={requests} />
        </Panel>
      )}

      {/* First what a new owner needs in the first hour. "Set it up above" in Customer page and "below" in Janus count on this order. */}
      <Panel id="mail" title={t("Mail provider")} aside={row ? row.lastError ? <Badge tone="wheat">{t("Needs a look")}</Badge> : <Badge tone="leaf">{t("Connected")}</Badge> : <Badge tone="wheat">{t("Not connected")}</Badge>} className="mb-5" flush>
        <ProviderPanel saved={saved} webhookUrl={`${base}/api/webhooks/ses`} hookUrls={hookUrls} />
      </Panel>

      <Panel id="brand" title={t("Brand")} className="mb-5" flush>
        <BrandPanel brand={await getBrand()} />
      </Panel>

      <Panel id="domains" title={t("Sending domains")} className="mb-5" flush>
        <DomainsPanel rows={domains} fromDomain={row?.fromEmail.split("@")[1]?.toLowerCase() ?? null} />
      </Panel>

      <Panel id="sending" title={t("Sending rules")} className="mb-5" flush>
        <SendingPanel view={{ limitHours: rules.limitHours, warmup }} />
      </Panel>

      <Panel id="quiet" title={t("People who stopped reading")} aside={quietRule.months ? <Badge tone="leaf">{t("Left out")}</Badge> : undefined} className="mb-5" flush>
        <QuietPanel months={quietRule.months} quietNow={quietNow} />
      </Panel>

      <Panel id="measuring" title={t("Links and sales")} className="mb-5" flush>
        <MeasuringPanel view={measuring} />
      </Panel>

      <Panel id="blog" title={t("New blog posts")} aside={postDrafts.on ? <Badge tone="leaf">{t("On")}</Badge> : undefined} className="mb-5" flush>
        <BlogPanel view={postDrafts} templates={ownTemplates.map((x) => ({ id: x.id, name: x.name }))} />
      </Panel>

      <Team meId={me.id} canManage />
      <Language meId={me.id} canManage />
      <WorkspaceSettings />

      <Panel id="text" title={t("Text messages and notifications")} aside={text ? <Badge tone="leaf">{t("Twilio connected")}</Badge> : <Badge tone="grey">{t("Twilio not connected")}</Badge>} className="mb-5" flush>
        <ChannelsPanel view={{ text, hookUrl: `${base}/api/webhooks/twilio`, push, workerLine: pushWorkerLine(base), timeZone, zones }} />
      </Panel>

      <Panel id="site" title={t("Site tracking and popups")} aside={seen.hosts.length ? <Badge tone="leaf">{t("Recording")}</Badge> : sites.length ? <Badge tone="wheat">{t("No activity yet")}</Badge> : <Badge tone="grey">{t("Not set up")}</Badge>} className="mb-5" flush>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5">
          <p className="max-w-[60ch] text-[13.5px] text-muted">
            {sites.length
              ? t("One script on {sites} records what visitors look at and shows your live forms and popups.", { sites: sites.join(", ") })
              : t("One script on your site records what visitors look at and shows your live forms and popups. Add your site's address to start recording.")}
          </p>
          <InstallButton label={t("Set up site tracking")} appUrl={base} seen={{ hosts: seen.hosts, last: seen.last?.toISOString() ?? null }} sites={sites} />
        </div>
      </Panel>

      <Panel id="shop" title={t("Shop")} aside={shop.connected ? shop.lastError ? <Badge tone="wheat">{t("Needs a look")}</Badge> : <Badge tone="leaf">{t("Connected")}</Badge> : <Badge tone="grey">{t("Not connected")}</Badge>} className="mb-5" flush>
        <ShopPanel shop={shop.connected ? { platform: shop.platform, url: shop.url!, currency: shop.currency, webhooks: shop.webhooks, lastSyncAt: shop.lastSyncAt?.toISOString() ?? null, lastError: shop.lastError, products: shop.products, orders: shop.allOrders } : null} />
      </Panel>

      <Panel id="customers" title={t("Customer page")} aside={hub.on ? <Badge tone="leaf">{t("On")}</Badge> : <Badge tone="grey">{t("Off")}</Badge>} className="mb-5" flush>
        <HubPanel view={{ on: hub.on, url: `${base}/account`, mail: !!row, site: sites.length > 0, lists: lists.lists, wished: wished.map((w) => ({ name: w.name, people: w.people })) }} />
      </Panel>

      <Panel id="connections" title={t("Connections")} className="mb-5" flush>
        <ConnectionsPanel rows={connections} />
      </Panel>

      <Panel id="janus" title="Janus" aside={janus.hasKey ? <Badge tone="leaf">{t("Connected")}</Badge> : <Badge tone="grey">{t("Not connected")}</Badge>} className="mb-5" flush>
        <JanusPanel url={janus.url} hasKey={janus.hasKey} door={`${base}/api/mcp`} />
      </Panel>

      <Panel id="agents" title={t("Agent and API access")} aside={active ? <Badge tone="leaf">{t("{n, plural, one {# key} other {# keys}}", { n: active })}</Badge> : <Badge tone="grey">{t("No keys")}</Badge>} className="mb-5" flush>
        <AgentAccessPanel keys={keys} address={`${base}/api/mcp`} api={`${base}/api/v1`} />
      </Panel>

      <Panel id="webhooks" title={t("Webhooks")} aside={webhooks.length ? <Badge tone="leaf">{t("{n, plural, one {# address} other {# addresses}}", { n: webhooks.length })}</Badge> : <Badge tone="grey">{t("None")}</Badge>} className="mb-5" flush>
        <WebhooksPanel rows={webhooks} choices={Object.entries(EVENT_TYPES).map(([type, help]) => ({ type, help }))} />
      </Panel>

      <Activity />
    </>
  );
}
