import Link from "next/link";
import { Badge, PageHeader, Panel, type Tone } from "@/components/ui";
import { adAccount, audienceHash, listAudiences, newerFilter, SMALLEST } from "@/lib/ads/service";
import { fingerprint } from "@/lib/approvals";
import { isPlatform, PLATFORMS } from "@/lib/ads/types";
import { parseFilter } from "@/lib/contacts/filter";
import { describeFilter } from "@/lib/contacts/filter-types";
import { listSavedFilters } from "@/lib/contacts/saved-filters";
import { requireUser } from "@/lib/session";
import { AudienceButtons, NewAudience } from "./buttons";

const STATUS: Record<string, [string, Tone]> = { active: ["Syncing nightly", "leaf"], paused: ["Paused", "grey"], awaiting_approval: ["Waits for your approval", "wheat"], declined: ["Not used", "grey"] };
const when = (d: Date | null) => (d ? d.toLocaleString("en-IE", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "Not yet");
const n = (v: unknown) => (typeof v === "number" ? v.toLocaleString("en-IE") : null);

/** What the network says about the list, in a line. */
function networkSays(platform: string, r: Record<string, unknown> | null): string | null {
  if (!r) return null;
  if (platform === "meta") {
    const low = n(r.sizeLow);
    const size = low === null ? "not counted yet" : r.sizeLow === r.sizeHigh ? `about ${low}` : `between ${low} and ${n(r.sizeHigh)}`;
    return `Meta counts ${size}.${r.usable ? "" : ` Not usable for ads yet${r.note ? `: ${String(r.note)}` : "."}`}`;
  }
  const search = n(r.search);
  return `${search === null ? "Google has not counted it yet." : `Google can reach ${search} on Search and ${n(r.display)} on Display.`}${r.matchRate !== null && r.matchRate !== undefined ? ` Match rate ${r.matchRate}%.` : ""}`;
}

export default async function AdAudiences() {
  await requireUser("view");
  const [rows, filters, meta, google] = await Promise.all([listAudiences(), listSavedFilters(), adAccount("meta"), adAccount("google")]);
  const networks = [meta && { id: "meta", label: PLATFORMS.meta.label, account: meta.name }, google && { id: "google", label: PLATFORMS.google.label, account: google.name }].filter(Boolean) as { id: string; label: string; account: string }[];
  const changed = await Promise.all(rows.map(newerFilter));
  const filterName = new Map(filters.map((f) => [f.id, f.name]));
  return (
    <>
      <PageHeader
        title="Ad audiences"
        lead="Show ads to the people who read your emails, or leave them out. A saved filter's subscribed people are sent to your ad account as hashed emails and kept in step every night."
        actions={<NewAudience networks={networks} filters={filters.map((f) => ({ id: f.id, name: f.name, people: f.count, words: describeFilter(f.filter), hash: fingerprint(f.filter) }))} />}
      />
      {!networks.length && (
        <Panel>
          <p className="text-[13.5px]">
            Connect Meta ads or Google Ads in <Link href="/settings" className="underline">Settings</Link> first. You use your own ad account; Inboxmill sends only hashed emails.
          </p>
        </Panel>
      )}
      {networks.length > 0 && !filters.length && (
        <Panel>
          <p className="text-[13.5px]">
            Save a filter in <Link href="/audience" className="underline">Audience</Link> first: it says who goes into the ad audience.
          </p>
        </Panel>
      )}
      {rows.length === 0 ? (
        networks.length > 0 && filters.length > 0 && (
          <Panel>
            <p className="text-[13.5px] text-muted">No ad audiences yet.</p>
          </Panel>
        )
      ) : (
        <div className="space-y-5">
          {rows.map((a, i) => {
            const [label, tone] = STATUS[a.status] ?? [a.status, "grey" as Tone];
            const net = isPlatform(a.platform) ? PLATFORMS[a.platform].label : a.platform;
            const says = networkSays(a.platform, a.remote ?? null);
            const lines: [string, string][] = [
              ["Sent to", `${net}, account ${a.platform === "google" ? a.account.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3") : a.account}`],
              ["Who", `Subscribed people who match: ${describeFilter(parseFilter(a.filter))}`],
              ["From the saved filter", a.savedFilterId ? (filterName.get(a.savedFilterId) ?? "Deleted") : "Deleted"],
              ...(a.status !== "awaiting_approval" ? ([["Last sync", a.syncedAt ? `${when(a.syncedAt)}: ${a.members.toLocaleString("en-IE")} in it, ${a.added} added, ${a.removed} taken out` : "Not yet"]] as [string, string][]) : []),
              ...(says ? ([["The network says", says]] as [string, string][]) : []),
            ];
            return (
              <section key={a.id} aria-label={a.name} className="rounded-xl border border-line bg-surface p-5">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <h2 className="min-w-0 truncate font-display text-base font-semibold">{a.name}</h2>
                  <Badge tone={tone}>{label}</Badge>
                </div>
                {a.status === "awaiting_approval" && <p className="mb-3 text-[13.5px]">An agent suggests this audience. Nothing is sent until you approve it.</p>}
                <dl className="grid gap-x-4 gap-y-1.5 text-[13.5px] sm:grid-cols-[170px_1fr]">
                  {lines.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted">{k}</dt>
                      <dd className="break-words">{v}</dd>
                    </div>
                  ))}
                </dl>
                {changed[i] && (
                  <p className="mt-3 text-[13px]">
                    The saved filter changed since. This audience still uses it as it was, and is kept in step with that. The new version: subscribed people who match {describeFilter(changed[i]!.filter)} ({changed[i]!.people.toLocaleString("en-IE")} now).
                  </p>
                )}
                {a.syncedAt && a.members < SMALLEST && <p className="mt-3 text-[13px] text-muted">The networks show ads only to audiences of at least {SMALLEST} people they can match.</p>}
                {a.lastError && <p className="mt-3 text-[13px] text-stamp">{a.lastError}</p>}
                <AudienceButtons id={a.id} status={a.status} seenHash={audienceHash(a)} newFilter={changed[i]?.hash ?? null} canTake={a.status === "active" || a.status === "paused"} google={a.platform === "google"} />
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
