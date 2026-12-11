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

const PAGE_SIZE = 50;
const fmt = (n: number) => n.toLocaleString("en-IE");
const RISK: Record<Risk, [string, Tone]> = { low: ["Ordering as usual", "leaf"], medium: ["Later than usual", "wheat"], high: ["Probably lost", "stamp"] };
const date = (d: Date) => d.toLocaleDateString("en-IE", { day: "numeric", month: "short", year: "numeric" });

type Search = { tab?: string; group?: string; q?: string; page?: string; filter?: string };

export default async function Audience({ searchParams }: { searchParams: Promise<Search> }) {
  await requireUser("view");
  const sp = await searchParams;
  const tab = sp.tab === "filters" ? "filters" : sp.tab === "topics" ? "topics" : "contacts";
  const counts = await audienceCounts();

  return (
    <>
      <PageHeader
        title="Audience"
        lead={`${fmt(counts.total)} contacts, ${fmt(counts.subscribed)} of them subscribed.`}
        actions={
          <>
            <Link href="/audience/import" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Upload size={15} /> Import CSV
            </Link>
            {/* A plain link: the browser downloads the file as it streams in. */}
            <a href="/api/export/contacts" download className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Download size={15} /> Export CSV
            </a>
            <AddContactButton />
          </>
        }
      />

      <div className="mb-4 flex gap-1" role="tablist">
        {[
          ["contacts", "Contacts"],
          ["filters", "Saved filters"],
          ["topics", "Topics"],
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

      {tab === "contacts" ? <ContactsTab sp={sp} empty={counts.total === 0} /> : tab === "filters" ? <FiltersTab /> : <TopicsTab />}
    </>
  );
}

async function ContactsTab({ sp, empty }: { sp: Search; empty: boolean }) {
  const page = Math.max(1, Number(sp.page) || 1);
  const saved = sp.filter ? await getSavedFilter(sp.filter) : null;
  const group = CUSTOMER_GROUPS.find((g) => g === sp.group) ?? null;
  const groupFilter: Filter | null = group ? { version: 1, match: "all", conditions: [{ type: "customer_group", group }] } : null;
  const [{ rows, total }, top, groups, shop] = await Promise.all([listContacts({ search: sp.q, filter: saved?.filter ?? groupFilter, page, pageSize: PAGE_SIZE }), topPredictions(5), groupCounts(), getShop()]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const qs = (p: number) => `/audience?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.filter ? { filter: sp.filter } : group ? { group } : {}), page: String(p) })}`;

  if (empty)
    return (
      <Panel>
        <div className="py-10 text-center">
          <p className="font-display text-lg font-semibold">No contacts yet</p>
          <p className="mt-1 text-muted">Add one or import a CSV.</p>
          <div className="mt-4 flex justify-center gap-2">
            <Link href="/audience/import" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Upload size={15} /> Import CSV
            </Link>
            {/* A plain link: the browser downloads the file as it streams in. */}
            <a href="/api/export/contacts" download className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
              <Download size={15} /> Export CSV
            </a>
            <AddContactButton />
          </div>
        </div>
      </Panel>
    );

  return (
    <>
      <Panel flush>
        <form className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3" action="/audience">
          <label className="relative min-w-[220px] flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input name="q" defaultValue={sp.q} placeholder="Search by name or email" className="h-9 w-full rounded-lg border border-line bg-mist/60 pl-9 pr-3 text-[13px]" />
          </label>
          {sp.filter && <input type="hidden" name="filter" value={sp.filter} />}
          {!sp.filter && group && <input type="hidden" name="group" value={group} />}
          {!saved && group && (
            <span className="flex items-center gap-2 text-[13px]">
              <Badge tone="blue">Group: {GROUP_LABEL[group]}</Badge>
              <Link href={sp.q ? `/audience?q=${encodeURIComponent(sp.q)}` : "/audience"} className="text-muted hover:text-ink">
                Clear
              </Link>
            </span>
          )}
          {saved && (
            <span className="flex items-center gap-2 text-[13px]">
              <Badge tone="blue">Filter: {saved.name}</Badge>
              <Link href={sp.q ? `/audience?q=${encodeURIComponent(sp.q)}` : "/audience"} className="text-muted hover:text-ink">
                Clear
              </Link>
            </span>
          )}
          <span className="num ml-auto text-[13px] text-muted">{fmt(total)} found</span>
        </form>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr className="border-b border-line bg-mist/50">
                <th className={th}>Contact</th>
                <th className={th}>Status</th>
                <th className={th}>Tags</th>
                <th className={th}>Added</th>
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
                    <StatusBadge status={c.status} />
                  </td>
                  <td className={td}>
                    <div className="flex flex-wrap gap-1">
                      {c.tags.map((t) => (
                        <Badge key={t}>{t}</Badge>
                      ))}
                    </div>
                  </td>
                  <td className={`${td} num text-[13px] text-muted`}>{date(c.createdAt)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-muted">
                    Nobody matches. Try a different search.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="num flex items-center justify-between border-t border-line px-5 py-3 text-[13px]">
            <span className="text-muted">
              Page {page} of {pages}
            </span>
            <div className="flex gap-2">
              {page > 1 && (
                <Link href={qs(page - 1)} className="rounded-lg border border-line px-3 py-1.5 font-medium hover:bg-mist">
                  Previous
                </Link>
              )}
              {page < pages && (
                <Link href={qs(page + 1)} className="rounded-lg border border-line px-3 py-1.5 font-medium hover:bg-mist">
                  Next
                </Link>
              )}
            </div>
          </div>
        )}
      </Panel>

      {CUSTOMER_GROUPS.some((g) => groups[g].people > 0) && (
        <Panel title="Customer groups" className="mt-5" flush>
          <p className="px-5 pt-1 text-[13px] text-muted">Everyone who bought is in one group, from how recently, how often and for how much. Worked out each night. To write to a group, choose “Customer group” in a filter.</p>
          <ul className="mt-3 grid gap-px border-t border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
            {CUSTOMER_GROUPS.map((g) => (
              <li key={g} className="bg-surface px-5 py-4">
                <Link href={`/audience?group=${g}`} className="flex items-baseline justify-between gap-3 font-medium hover:text-blue">
                  {GROUP_LABEL[g]} <span className="num font-display text-lg font-semibold">{fmt(groups[g].people)}</span>
                </Link>
                <p className="mt-0.5 text-xs text-muted">{GROUP_HINT[g]}</p>
                {groups[g].people > 0 && <p className="num mt-1 text-xs text-muted">Spent {money(groups[g].spentCents, shop?.currency ?? "EUR")} in all</p>}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {top.length > 0 && (
        <Panel title="Expected to spend most" aside={<span className="text-xs text-muted">Next 12 months</span>} className="mt-5" flush>
          <p className="px-5 pt-1 text-[13px] text-muted">Worked out each night from paid orders in your shop. Filter on churn risk or expected spend to write to a group.</p>
          <div className="overflow-x-auto">
            <table className="mt-3 w-full min-w-[640px]">
              <thead>
                <tr className="border-y border-line bg-mist/50">
                  <th className={th}>Contact</th>
                  <th className={`${th} text-right`}>Expected spend</th>
                  <th className={th}>Churn risk</th>
                  <th className={th}>Next order around</th>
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
                    <td className={`${td} num text-right font-semibold`}>{money(p.expectedCents, p.currency)}</td>
                    <td className={td}>
                      <Badge tone={RISK[p.risk][1]}>{RISK[p.risk][0]}</Badge>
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

async function FiltersTab() {
  const [filters, fields] = await Promise.all([listSavedFilters(), listFieldNames()]);
  return (
    <Panel flush>
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <p className="text-[13px] text-muted">Saved filters pick who gets a campaign. Counts include only subscribed contacts.</p>
        <SavedFilterEditor trigger="new" fields={fields} />
      </div>
      {filters.length ? (
        <table className="w-full">
          <thead>
            <tr className="border-b border-line bg-mist/50">
              <th className={th}>Filter</th>
              <th className={`${th} text-right`}>Subscribed contacts</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {filters.map((f) => (
              <tr key={f.id}>
                <td className={td}>
                  <Link href={`/audience?filter=${f.id}`} className="font-medium hover:text-blue">
                    {f.name}
                  </Link>
                  <p className="text-xs text-muted">
                    {f.filter.conditions.length} {f.filter.conditions.length === 1 ? "condition" : "conditions"}, match {f.filter.match}
                  </p>
                </td>
                <td className={`${td} num text-right font-semibold`}>{fmt(f.count)}</td>
                <td className={`${td} text-right`}>
                  <a href={`/api/export/contacts?filter=${f.id}`} download aria-label={`Export ${f.name} as CSV`} className="mr-3 text-[13px] font-medium text-blue hover:underline">
                    Export
                  </a>
                  <SavedFilterEditor trigger="edit" initial={f} fields={fields} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="px-5 py-10 text-center text-muted">No saved filters yet. Create one to send a campaign to part of your list.</p>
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
  return (
    <Panel id="topics" title="Topics" flush>
      <TopicsPanel rows={topics.map((t) => ({ ...t, campaigns: use.get(t.id) ?? 0, optedOut: no.get(t.id) ?? 0 }))} />
    </Panel>
  );
}
