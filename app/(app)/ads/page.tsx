import Link from "next/link";
import { Badge, PageHeader, Panel, type Tone } from "@/components/ui";
import { adAccount, audienceHash, listAudiences, newerFilter, SMALLEST } from "@/lib/ads/service";
import { fingerprint } from "@/lib/approvals";
import { isPlatform, PLATFORMS } from "@/lib/ads/types";
import { freezeFilter, parseFrozenFilter } from "@/lib/contacts/filter";
import { describeFilter } from "@/lib/contacts/filter-types";
import { listSavedFilters } from "@/lib/contacts/saved-filters";
import { requireUser } from "@/lib/session";
import { AudienceButtons, NewAudience } from "./buttons";
import { getFormat, getT } from "@/lib/i18n/server";
import { m, type T } from "@/lib/i18n/translate";
import type { Format } from "@/lib/format";
import { titled } from "@/lib/page-title";

const STATUS: Record<string, [string, Tone]> = { active: [m("Syncing nightly"), "leaf"], paused: [m("Paused"), "grey"], awaiting_approval: [m("Waits for your approval"), "wheat"], declined: [m("Not used##declined"), "grey"] };

/** What the network says about the list, in a line. */
function networkSays(platform: string, r: Record<string, unknown> | null, t: T, f: Format): string | null {
  if (!r) return null;
  const n = (v: unknown) => (typeof v === "number" ? f.number(v) : null);
  if (platform === "meta") {
    const low = n(r.sizeLow);
    const size = low === null ? t("Meta counts not counted yet.") : r.sizeLow === r.sizeHigh ? t("Meta counts about {low}.", { low }) : t("Meta counts between {low} and {high}.", { low, high: n(r.sizeHigh) });
    return r.usable ? size : `${size} ${r.note ? t("Not usable for ads yet: {note}", { note: String(r.note) }) : t("Not usable for ads yet.")}`;
  }
  const search = n(r.search);
  const reach = search === null ? t("Google has not counted it yet.") : t("Google can reach {search} on Search and {display} on Display.", { search, display: n(r.display) });
  return r.matchRate !== null && r.matchRate !== undefined ? `${reach} ${t("Match rate {rate}%.", { rate: String(r.matchRate) })}` : reach;
}

export const generateMetadata = titled(m("Ad audiences"));

export default async function AdAudiences() {
  await requireUser("view");
  const t = await getT();
  const f = await getFormat();
  const when = (d: Date | null) => (d ? `${f.dateWith(d, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC` : t("Not yet"));
  const [rows, filters, meta, google] = await Promise.all([listAudiences(), listSavedFilters({ live: true /* the dialog says how many match now */ }), adAccount("meta"), adAccount("google")]);
  const networks = [meta && { id: "meta", label: t(PLATFORMS.meta.label), account: meta.name }, google && { id: "google", label: PLATFORMS.google.label, account: google.name }].filter(Boolean) as { id: string; label: string; account: string }[];
  const changed = await Promise.all(rows.map(newerFilter));
  const offered = await Promise.all(
    filters.map(async (x) => {
      const frozen = await freezeFilter(x.filter);
      return { id: x.id, name: x.name, people: x.count, words: describeFilter(frozen, t), hash: fingerprint(frozen) };
    }),
  );
  const filterName = new Map(filters.map((x) => [x.id, x.name]));
  return (
    <>
      <PageHeader
        title={t("Ad audiences")}
        lead={t("Show ads to the people who read your emails, or leave them out. A saved filter's subscribed people are sent to your ad account as hashed emails and kept in step every night.")}
        actions={<NewAudience networks={networks} filters={offered} />}
      />
      {!networks.length && (
        <Panel>
          <p className="text-[13.5px]">
            {t.rich("Connect Meta ads or Google Ads in <a>Settings</a> first. You use your own ad account; Inboxmill sends only hashed emails.", {
              a: (c) => (
                <Link href="/settings#connections" className="underline">
                  {c}
                </Link>
              ),
            })}
          </p>
        </Panel>
      )}
      {networks.length > 0 && !filters.length && (
        <Panel>
          <p className="text-[13.5px]">
            {t.rich("Save a filter in <a>Audience</a> first: it says who goes into the ad audience.", {
              a: (c) => (
                <Link href="/audience" className="underline">
                  {c}
                </Link>
              ),
            })}
          </p>
        </Panel>
      )}
      {rows.length === 0 ? (
        networks.length > 0 && filters.length > 0 && (
          <Panel>
            <p className="text-[13.5px] text-muted">{t("No ad audiences yet.")}</p>
          </Panel>
        )
      ) : (
        <div className="space-y-5">
          {rows.map((a, i) => {
            const [label, tone] = STATUS[a.status] ?? [a.status, "grey" as Tone];
            const net = isPlatform(a.platform) ? t(PLATFORMS[a.platform].label) : a.platform;
            const says = networkSays(a.platform, a.remote ?? null, t, f);
            const lines: [string, string][] = [
              [t("Sent to"), t("{network}, account {account}", { network: net, account: a.platform === "google" ? a.account.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3") : a.account })],
              [t("Who"), t("Subscribed people who match: {words}", { words: describeFilter(parseFrozenFilter(a.filter), t) })],
              [t("From the saved filter"), a.savedFilterId ? (filterName.get(a.savedFilterId) ?? t("Deleted")) : t("Deleted")],
              ...(a.status !== "awaiting_approval"
                ? ([
                    [
                      t("Last sync"),
                      a.syncedAt
                        ? t("{when}: {members} in it, {added} added, {removed} taken out", { when: when(a.syncedAt), members: f.number(a.members), added: String(a.added), removed: String(a.removed) })
                        : t("Not yet"),
                    ],
                  ] as [string, string][])
                : []),
              ...(says ? ([[t("The network says"), says]] as [string, string][]) : []),
            ];
            return (
              <section key={a.id} aria-label={a.name} className="rounded-xl border border-line bg-surface p-5">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <h2 className="min-w-0 truncate font-display text-base font-semibold">{a.name}</h2>
                  <Badge tone={tone}>{t(label)}</Badge>
                </div>
                {a.status === "awaiting_approval" && <p className="mb-3 text-[13.5px]">{t("An agent suggests this audience. Nothing is sent until you approve it.")}</p>}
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
                    {t("The saved filter changed since. This audience still uses it as it was, and is kept in step with that. The new version: subscribed people who match {words} ({count} now).", {
                      words: describeFilter(changed[i]!.filter, t),
                      count: f.number(changed[i]!.people),
                    })}
                  </p>
                )}
                {a.syncedAt && a.members < SMALLEST && <p className="mt-3 text-[13px] text-muted">{t("The networks show ads only to audiences of at least {n} people they can match.", { n: String(SMALLEST) })}</p>}
                {a.lastError && <p className="mt-3 text-[13px] text-stamp">{t(a.lastError)}</p>}
                <AudienceButtons id={a.id} status={a.status} seenHash={audienceHash(a)} newFilter={changed[i]?.hash ?? null} canTake={a.status === "active" || a.status === "paused"} google={a.platform === "google"} />
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
