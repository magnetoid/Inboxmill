import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { PageHeader, Panel } from "@/components/ui";
import { quietZone } from "@/lib/channels/settings";
import { getFormat, getT } from "@/lib/i18n/server";
import { platformLabel } from "@/lib/social/platforms";
import { listPosts } from "@/lib/social/posts";
import { requireUser } from "@/lib/session";
import { quiet } from "../../forms/styles";
import { StatusBadge } from "../shared";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

const DAY = 86_400_000;
const dayIn = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const iso = (d: Date) => d.toISOString().slice(0, 10);

export const generateMetadata = titled(m("Social calendar"));

export default async function Calendar({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  await requireUser("view");
  const [t, f] = await Promise.all([getT(), getFormat()]);
  const { month } = await searchParams;
  const zone = await quietZone();
  const today = dayIn(new Date(), zone);
  const current = month && /^20\d\d-(0[1-9]|1[0-2])$/.test(month) ? month : today.slice(0, 7);
  const first = new Date(`${current}-01T00:00:00Z`);
  const move = (n: number) => iso(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + n, 1))).slice(0, 7);
  // From the Monday on or before the 1st, whole weeks.
  const start = first.getTime() - ((first.getUTCDay() + 6) % 7) * DAY;
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getTime();
  const days = Array.from({ length: Math.ceil((last - start + DAY) / (7 * DAY)) * 7 }, (_, i) => iso(new Date(start + i * DAY)));
  // A day either side, because the days here are those of the owner's time zone.
  const posts = await listPosts({ from: new Date(start - DAY), to: new Date(start + (days.length + 1) * DAY), limit: 500 });
  const time = (d: Date) => f.time(d, { hour: "2-digit", minute: "2-digit", timeZone: zone });

  return (
    <>
      <PageHeader
        title={f.dateWith(first, { month: "long", year: "numeric", timeZone: "UTC" })}
        lead={t("Social posts, in {zone} time.", { zone: zone.replace(/_/g, " ") })}
        actions={
          <>
            <Link href={`/social/calendar?month=${move(-1)}`} aria-label={t("Month before")} className={quiet}><ChevronLeft size={15} /></Link>
            <Link href="/social/calendar" className={quiet}>{t("Today")}</Link>
            <Link href={`/social/calendar?month=${move(1)}`} aria-label={t("Month after")} className={quiet}><ChevronRight size={15} /></Link>
            <Link href="/social" className={quiet}>{t("List")}</Link>
          </>
        }
      />
      <Panel flush>
        <div className="overflow-x-auto">
          <div className="grid min-w-[840px] grid-cols-7">
            {days.slice(0, 7).map((d) => (
              <div key={d} className="border-b border-line px-2 py-2 text-xs font-medium text-muted">{f.dateWith(new Date(`${d}T00:00:00Z`), { weekday: "short", timeZone: "UTC" })}</div>
            ))}
            {days.map((d) => (
              <div key={d} className={`group min-h-[112px] border-b border-r border-line p-1.5 ${d.startsWith(current) ? "" : "bg-mist/40"}`}>
                <div className="flex items-center justify-between">
                  <span className={`num grid h-6 min-w-6 place-items-center rounded-full px-1 text-xs ${d === today ? "bg-blue font-semibold text-white" : "text-muted"}`}>{Number(d.slice(8))}</span>
                  {d >= today && (
                    <Link href={`/social/compose?day=${d}`} aria-label={t("New post on {day}", { day: d })} className="grid h-6 w-6 place-items-center rounded text-muted opacity-0 hover:bg-mist focus:opacity-100 group-hover:opacity-100"><Plus size={14} /></Link>
                  )}
                </div>
                <ul className="mt-1 space-y-1">
                  {posts.filter((p) => dayIn(p.scheduledAt!, zone) === d).map((p) => (
                    <li key={p.id}>
                      <Link href={`/social/${p.id}`} title={p.text} className="block rounded-md border border-line bg-surface px-1.5 py-1 text-xs hover:border-blue">
                        <span className="num text-muted">{time(p.scheduledAt!)}</span> {p.targets.map((x) => platformLabel(x.account.platform)).join(", ")}
                        <span className="block truncate">{p.text || t("No text")}</span>
                        <StatusBadge status={p.status} />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </Panel>
    </>
  );
}
