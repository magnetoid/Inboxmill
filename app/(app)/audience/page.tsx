import Link from "next/link";
import { Download, Search, Upload } from "lucide-react";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { requireUser } from "@/lib/session";
import { audienceCounts, listContacts, listFieldNames } from "@/lib/contacts/service";
import { getSavedFilter, listSavedFilters } from "@/lib/contacts/saved-filters";
import { CUSTOMER_GROUPS, GROUP_HINT, GROUP_LABEL } from "@/lib/predictions/groups";
import type { Filter } from "@/lib/contacts/filter-types";
import { getShop } from "@/lib/shop/connection";
import { groupCounts, topPredictions, type Risk } from "@/lib/predictions/compute";
import { money } from "@/lib/money";
import { AddContactButton } from "./contact-dialog";
import { SavedFilterEditor } from "./saved-filter-editor";
import { TopicsPanel } from "./topics-panel";
import { listTopics, topicUse } from "@/lib/contacts/topics";
import { db } from "@/db";
import { topicOptouts } from "@/db/schema";
import { sql } from "drizzle-orm";
import { getFormat, getT } from "@/lib/i18n/server";
import { growthOf } from "@/lib/contacts/growth";
import { groupMovement } from "@/lib/predictions/moves";
import { getJanusSettings } from "@/lib/janus/settings";
import { describeFilter } from "@/lib/contacts/filter-types";
import { freezeFilter } from "@/lib/contacts/filter";
import { LineChart, Spark } from "@/components/charts";
import { m, type T } from "@/lib/i18n/translate";
import { titled } from "@/lib/page-title";

const PAGE_SIZE = 50;
const RISK: Record<Risk, [string, Tone]> = { low: [m("Ordering as usual"), "leaf"], medium: [m("Later than usual"), "wheat"], high: [m("Probably lost"), "stamp"] };

type Search = { tab?: string; group?: string; q?: string; page?: string; filter?: string };

export const generateMetadata = titled(m("Audience"));

export default async function Audience({ searchParams }: { searchParams: Promise<Search> }) {
  await requireUser("view");
  const t = await getT();
  const f = await getFormat();
  const fmt = (n: number) => f.number(n);
  const sp = await searchParams;
  const tab = sp.tab === "filters" ? "filters" : sp.tab === "topics" ? "topics" : "contacts";
  const counts = await audienceCounts();

  return (
    <>
      <PageHeader
        title={t("Audience")}
        lead={t("{total, plural, one {{count} contact} other {{count} contacts}}, {subscribed} of them subscribed.", { total: counts.total, count: fmt(counts.total), subscribed: fmt(counts.subscribed) })}
        actions={
          <>
            <Link href="/audience/import" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Upload size={15} /> {t("Import CSV")}
            </Link>
            {/* A plain link: the browser downloads the file as it streams in. */}
            <a href="/api/export/contacts" download className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Download size={15} /> {t("Export CSV")}
            </a>
            <AddContactButton />
          </>
        }
      />

      <div className="mb-4 flex gap-1" role="tablist">
        {[
          ["contacts", t("Contacts")],
          ["filters", t("Saved filters")],
          ["topics", t("Topics")],
        ].map(([k, l]) => (
          <Link
            key={k}
            href={k === "contacts" ? "/audience" : `/audience?tab=${k}`}
            role="tab"
            aria-selected={tab === k}
            className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab === k ? "bg-ink text-white" : "text-muted hover:bg-surface"}`}
          >
            {l}
          </Link>
        ))}
      </div>

      {tab === "contacts" ? <ContactsTab sp={sp} all={counts.total} /> : tab === "filters" ? <FiltersTab /> : <TopicsTab />}
    </>
  );
}

async function ContactsTab({ sp, all }: { sp: Search; all: number }) {
  const t = await getT();
  const f = await getFormat();
  const fmt = (n: number) => f.number(n);
  const date = (d: Date) => f.date(d);
  const page = Math.max(1, Number(sp.page) || 1);
  const saved = sp.filter ? await getSavedFilter(sp.filter) : null;
  const group = CUSTOMER_GROUPS.find((g) => g === sp.group) ?? null;
  const groupFilter: Filter | null = group ? { version: 1, match: "all", conditions: [{ type: "customer_group", group }] } : null;
  const [{ rows, total }, top, groups, shop, moved, growth, words] = await Promise.all([listContacts({ search: sp.q, filter: saved?.filter ?? groupFilter, page, pageSize: PAGE_SIZE, total: all }),
    topPredictions(5),
    groupCounts(),
    getShop(),
    groupMovement(30),
    saved ? growthOf([saved.id], 180).then((g) => g.get(saved.id)!) : [],
    // With the present names of the filters it leads to.
    saved ? freezeFilter(saved.filter).then((x) => describeFilter(x, t)) : null,
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const qs = (p: number) => `/audience?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.filter ? { filter: sp.filter } : group ? { group } : {}), page: String(p) })}`;

  if (all === 0)
    return (
      <Panel>
        <div className="py-10 text-center">
          <p className="font-display text-lg font-semibold">{t("No contacts yet")}</p>
          <p className="mt-1 text-muted">{t("Add one or import a CSV.")}</p>
          <div className="mt-4 flex justify-center gap-2">
            <Link href="/audience/import" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Upload size={15} /> {t("Import CSV")}
            </Link>
            {/* A plain link: the browser downloads the file as it streams in. */}
            <a href="/api/export/contacts" download className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Download size={15} /> {t("Export CSV")}
            </a>
            <AddContactButton />
          </div>
        </div>
      </Panel>
    );

  return (
    <>
      {saved && (
        <Panel title={saved.name} className="mb-5" aside={growth.length > 0 && <span className="text-xs text-muted">{t("{n, plural, one {# subscribed person} other {# subscribed people}} at the last count", { n: growth.at(-1)!.people })}</span>}>
          <p className="max-w-[80ch] text-[13px] text-muted">{words}</p>
          {growth.length > 1 && growth.some((x) => x.people > 0) ? (
            <div className="mt-4">
              <LineChart height={120} series={[{ name: t("Subscribed people in “{name}”", { name: saved.name }), color: "#2347e6", values: growth.map((x) => x.people), fill: true }]} labels={[growth[0], growth.at(-1)!].map((x) => `${f.date(new Date(`${x.day}T12:00:00Z`))}: ${fmt(x.people)}`)} />
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted">{t("Counted once a night. From tomorrow you see here whether it grows.")}</p>
          )}
        </Panel>
      )}
      <Panel flush>
        <form className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3" action="/audience">
          <label className="relative min-w-[220px] flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input name="q" defaultValue={sp.q} placeholder={t("Search by name or email")} className="h-9 w-full rounded-lg border border-line bg-mist/60 pl-9 pr-3 text-[13px]" />
          </label>
          {sp.filter && <input type="hidden" name="filter" value={sp.filter} />}
          {!sp.filter && group && <input type="hidden" name="group" value={group} />}
          {!saved && group && (
            <span className="flex items-center gap-2 text-[13px]">
              <Badge tone="blue">{t("Group: {name}", { name: t(GROUP_LABEL[group]) })}</Badge>
              <Link href={sp.q ? `/audience?q=${encodeURIComponent(sp.q)}` : "/audience"} className="text-muted hover:text-ink">
                {t("Clear")}
              </Link>
            </span>
          )}
          {saved && (
            <span className="flex items-center gap-2 text-[13px]">
              <Badge tone="blue">{t("Filter: {name}", { name: saved.name })}</Badge>
              <Link href={sp.q ? `/audience?q=${encodeURIComponent(sp.q)}` : "/audience"} className="text-muted hover:text-ink">
                {t("Clear")}
              </Link>
            </span>
          )}
          <span className="num ml-auto text-[13px] text-muted">{t("{count} found", { count: fmt(total) })}</span>
        </form>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr className="border-b border-line bg-mist/50">
                <th className={th}>{t("Contact")}</th>
                <th className={th}>{t("Status")}</th>
                <th className={th}>{t("Tags")}</th>
                <th className={th}>{t("Added")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((c) => (
                <tr key={c.id} className="hover:bg-mist/40">
                  <td className={td}>
                    <Link href={`/audience/${c.id}`} className="block">
                      <span className="block font-medium hover:text-blue">{[c.firstName, c.lastName].filter(Boolean).join(" ") || c.email}</span>
                      <span className="block text-xs text-muted">{c.email}</span>
                    </Link>
                  </td>
                  <td className={td}>
                    <StatusBadge status={c.customerOnly ? "customer" : c.status} />
                  </td>
                  <td className={td}>
                    <div className="flex flex-wrap gap-1">
                      {c.tags.map((tag) => (
                        <Badge key={tag}>{tag}</Badge>
                      ))}
                    </div>
                  </td>
                  <td className={`${td} num text-[13px] text-muted`}>{date(c.createdAt)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-muted">
                    {t("Nobody matches. Try a different search.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="num flex items-center justify-between border-t border-line px-5 py-3 text-[13px]">
            <span className="text-muted">
              {t("Page {page} of {pages}", { page, pages })}
            </span>
            <div className="flex gap-2">
              {page > 1 && (
                <Link href={qs(page - 1)} className="rounded-lg border border-line px-3 py-1.5 font-medium hover:bg-mist">
                  {t("Previous")}
                </Link>
              )}
              {page < pages && (
                <Link href={qs(page + 1)} className="rounded-lg border border-line px-3 py-1.5 font-medium hover:bg-mist">
                  {t("Next")}
                </Link>
              )}
            </div>
          </div>
        )}
      </Panel>

      {CUSTOMER_GROUPS.some((g) => groups[g].people > 0) && (
        <Panel title={t("Customer groups")} className="mt-5" flush>
          <p className="px-5 pt-1 text-[13px] text-muted">{t("Everyone who bought is in one group, from how recently, how often and for how much. Worked out each night. To write to a group, choose “Customer group” in a filter.")}</p>
          <ul className="mt-3 grid gap-px border-t border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
            {CUSTOMER_GROUPS.map((g) => (
              <li key={g} className="bg-surface px-5 py-4">
                <Link href={`/audience?group=${g}`} className="flex items-baseline justify-between gap-3 font-medium hover:text-blue">
                  {t(GROUP_LABEL[g])} <span className="num font-display text-lg font-semibold">{fmt(groups[g].people)}</span>
                </Link>
                <p className="mt-0.5 text-xs text-muted">{t(GROUP_HINT[g])}</p>
                {groups[g].people > 0 && <p className="num mt-1 text-xs text-muted">{t("Spent {amount} in all", { amount: money(groups[g].spentCents, shop?.currency ?? "EUR", f.locale) })}</p>}
                {(moved.in[g] > 0 || moved.out[g] > 0) && <p className="num mt-1 text-xs text-muted">{t("In 30 days: {came} came, {left} left", { came: fmt(moved.in[g]), left: fmt(moved.out[g]) })}</p>}
              </li>
            ))}
          </ul>
          <div className="border-t border-line px-5 py-4">
            <h3 className="text-[13px] font-semibold">{t("Who moved in the last 30 days")}</h3>
            {moved.moves.length ? (
              <ul className="mt-2 grid gap-x-8 gap-y-1 text-[13px] sm:grid-cols-2">
                {moved.moves.slice(0, 8).map((x) => (
                  <li key={`${x.from}-${x.to}`} className="flex justify-between gap-3">
                    <span>
                      {!x.from
                        ? t("Became a customer: {to}", { to: t(GROUP_LABEL[x.to!]) })
                        : !x.to
                          ? t("{from}, and no paid orders any more", { from: t(GROUP_LABEL[x.from]) })
                          : t("{from} → {to}", { from: t(GROUP_LABEL[x.from]), to: t(GROUP_LABEL[x.to]) })}
                    </span>
                    <span className="num font-semibold">{fmt(x.people)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-[13px] text-muted">{t("Nobody so far. Inboxmill looks once a night.")}</p>
            )}
          </div>
        </Panel>
      )}

      {top.length > 0 && (
        <Panel title={t("Expected to spend most")} aside={<span className="text-xs text-muted">{t("Next 12 months")}</span>} className="mt-5" flush>
          <p className="px-5 pt-1 text-[13px] text-muted">{t("Worked out each night from paid orders in your shop. Filter on churn risk or expected spend to write to a group.")}</p>
          <div className="overflow-x-auto">
            <table className="mt-3 w-full min-w-[640px]">
              <thead>
                <tr className="border-y border-line bg-mist/50">
                  <th className={th}>{t("Contact")}</th>
                  <th className={`${th} text-right`}>{t("Expected spend")}</th>
                  <th className={th}>{t("Churn risk")}</th>
                  <th className={th}>{t("Next order around")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {top.map((p) => (
                  <tr key={p.contactId} className="hover:bg-mist/40">
                    <td className={td}>
                      <Link href={`/audience/${p.contactId}`} className="block">
                        <span className="block font-medium hover:text-blue">{p.name}</span>
                        {p.name !== p.email && <span className="block text-xs text-muted">{p.email}</span>}
                      </Link>
                    </td>
                    <td className={`${td} num text-right font-semibold`}>{money(p.expectedCents, p.currency, f.locale)}</td>
                    <td className={td}>
                      <Badge tone={RISK[p.risk][1]}>{t(RISK[p.risk][0])}</Badge>
                    </td>
                    <td className={`${td} num text-[13px] text-muted`}>{date(p.nextOrderAt)}</td>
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

/** A small line and how much the number changed since the first day on it. */
function Growth({ sizes, now, t, number }: { sizes: number[]; now: number; t: T; number: (n: number) => string }) {
  if (sizes.length < 2) return <span className="text-xs text-muted">{t("From tomorrow")}</span>;
  const change = now - sizes[0];
  return (
    <span className="flex items-center gap-2">
      <Spark values={[...sizes, now]} />
      <span className={`num text-xs font-semibold ${change > 0 ? "text-leaf" : change < 0 ? "text-stamp" : "text-muted"}`}>{change > 0 ? `+${number(change)}` : change < 0 ? `−${number(-change)}` : t("no change")}</span>
    </span>
  );
}

async function FiltersTab() {
  const [filters, fields, janus] = await Promise.all([listSavedFilters(), listFieldNames(), getJanusSettings()]);
  const [growth, words] = await Promise.all([growthOf(filters.map((f) => f.id), 30), Promise.all(filters.map(async (f) => freezeFilter(f.filter)))]);
  const t = await getT();
  const fm = await getFormat();
  return (
    <Panel flush>
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <p className="text-[13px] text-muted">{t("Saved filters pick who gets a campaign. The numbers are subscribed contacts, counted on save, after an import and every night.")}</p>
        <SavedFilterEditor trigger="new" fields={fields} janus={janus.hasKey} />
      </div>
      {filters.length ? (
        <table className="w-full">
          <thead>
            <tr className="border-b border-line bg-mist/50">
              <th className={th}>{t("Filter")}</th>
              <th className={`${th} text-right`}>{t("Subscribed contacts")}</th>
              <th className={`${th} hidden sm:table-cell`}>{t("Last 30 days")}</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {filters.map((f, i) => (
              <tr key={f.id}>
                <td className={td}>
                  <Link href={`/audience?filter=${f.id}`} className="font-medium hover:text-blue">
                    {f.name}
                  </Link>
                  <p className="line-clamp-2 max-w-[60ch] text-xs text-muted">{describeFilter(words[i], t)}</p>
                </td>
                <td className={`${td} num text-right font-semibold`}>{fm.number(f.count)}</td>
                <td className={`${td} hidden sm:table-cell`}>
                  <Growth sizes={growth.get(f.id)!.map((x) => x.people)} now={f.count} t={t} number={fm.number} />
                </td>
                <td className={`${td} text-right`}>
                  <a href={`/api/export/contacts?filter=${f.id}`} download aria-label={t("Export {name} as CSV", { name: f.name })} className="mr-3 text-[13px] font-medium text-blue hover:underline">
                    {t("Export")}
                  </a>
                  <SavedFilterEditor trigger="edit" initial={f} fields={fields} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="px-5 py-10 text-center text-muted">{t("No saved filters yet. Create one to send a campaign to part of your list.")}</p>
      )}
    </Panel>
  );
}

async function TopicsTab() {
  const [topics, use, out] = await Promise.all([
    listTopics(),
    topicUse(),
    db.select({ id: topicOptouts.topicId, n: sql<number>`count(*)::int` }).from(topicOptouts).groupBy(topicOptouts.topicId),
  ]);
  const no = new Map(out.map((o) => [o.id, o.n]));
  const t = await getT();
  return (
    <Panel id="topics" title={t("Topics")} flush>
      <TopicsPanel rows={topics.map((x) => ({ ...x, campaigns: use.get(x.id) ?? 0, optedOut: no.get(x.id) ?? 0 }))} />
    </Panel>
  );
}
