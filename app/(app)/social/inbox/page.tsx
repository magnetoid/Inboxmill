import Link from "next/link";
import { Inbox as InboxIcon } from "lucide-react";
import { Badge, PageHeader, Panel } from "@/components/ui";
import { quietZone } from "@/lib/channels/settings";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { listInbox, PLAN_OFF, REVIEW_WORDS } from "@/lib/social/inbox";
import { platformLabel } from "@/lib/social/platforms";
import { zernioConnection } from "@/lib/social/zernio";
import { requireUser } from "@/lib/session";
import { quiet } from "../../forms/styles";
import { CheckButton } from "./[id]/answer";
import { formatWhen, KIND, KINDS } from "../shared";
import { titled } from "@/lib/page-title";

const SIZE = 50;
/** The kinds of reading that can fail, as pollInbox names them. */
const READ: Record<string, string> = { comments: m("<b>Comments</b> could not be read."), messages: m("<b>Messages</b> could not be read."), reviews: m("<b>Reviews</b> could not be read."), mentions: m("<b>Mentions</b> could not be read.") };
const WORDS: string[] = Object.values(REVIEW_WORDS);

export const generateMetadata = titled(m("Social inbox"));

export default async function SocialInbox({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireUser("view");
  const [t, f] = await Promise.all([getT(), getFormat()]);
  const q = await searchParams;
  const status = q.status === "done" ? "done" : "open";
  const kind = q.kind && q.kind in KIND ? q.kind : undefined;
  const page = Math.max(1, Math.floor(Number(q.page)) || 1);
  const [rows, zone, c] = await Promise.all([listInbox({ status, kind, limit: SIZE + 1, offset: (page - 1) * SIZE }), quietZone(), zernioConnection()]);
  const items = rows.slice(0, SIZE);
  const off = Object.entries((c?.state.inboxOff ?? {}) as Record<string, string>);
  const url = (o: { status?: string; kind?: string; page?: number }) => {
    const p = new URLSearchParams();
    if ((o.status ?? status) === "done") p.set("status", "done");
    const k = "kind" in o ? o.kind : kind;
    if (k) p.set("kind", k);
    if (o.page && o.page > 1) p.set("page", String(o.page));
    return `/social/inbox${p.size ? `?${p}` : ""}`;
  };
  const tab = (on: boolean) => `rounded-lg px-3 py-1.5 text-[13px] font-medium ${on ? "bg-ink text-white" : "text-muted hover:bg-surface"}`;

  return (
    <>
      <PageHeader title={t("Social inbox")} lead={t("What people say to you on your channels. Read every ten minutes.")} actions={<><Link href="/social" className={quiet}>{t("All posts")}</Link>{c && <CheckButton />}</>} />
      {off.map(([what, why]) => (
        <p key={what} role="status" className="mb-3 rounded-xl bg-wheat-soft px-4 py-2.5 text-[13px]">
          {READ[what] ? t.rich(READ[what], { b: (c) => <span className="font-semibold">{c}</span> }) : <span className="font-semibold">{what}</span>} {why.startsWith(PLAN_OFF) ? `${t(PLAN_OFF)}${why.slice(PLAN_OFF.length)}` : t(why)}
        </p>
      ))}
      <div className="mb-4 flex flex-wrap justify-between gap-2">
        <nav aria-label={t("State")} className="flex gap-1">
          <Link href={url({ status: "open" })} aria-current={status === "open" ? "page" : undefined} className={tab(status === "open")}>{t("Open##state")}</Link>
          <Link href={url({ status: "done" })} aria-current={status === "done" ? "page" : undefined} className={tab(status === "done")}>{t("Done")}</Link>
        </nav>
        <nav aria-label={t("Kind")} className="flex flex-wrap gap-1">
          <Link href={url({ kind: undefined })} aria-current={!kind ? "page" : undefined} className={tab(!kind)}>{t("Everything")}</Link>
          {Object.entries(KINDS).map(([k, label]) => (
            <Link key={k} href={url({ kind: k })} aria-current={kind === k ? "page" : undefined} className={tab(kind === k)}>{t(label)}</Link>
          ))}
        </nav>
      </div>
      <Panel flush>
        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <InboxIcon className="text-blue" />
            <p className="font-semibold">{status === "open" ? t("Nothing to answer.") : t("Nothing here yet.")}</p>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {items.map((i) => (
              <li key={i.id}>
                <Link href={`/social/inbox/${i.id}`} className="flex items-center gap-4 px-5 py-3.5 hover:bg-mist/50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">
                      {i.rating ? t("{author}, {rating, number} of 5 stars", { author: i.author || t("Someone"), rating: i.rating }) : i.author || t("Someone")}
                    </span>
                    <span className="block truncate text-[13px]">{(WORDS.includes(i.text) ? t(i.text) : i.text) || t("No text")}</span>
                    <span className="block truncate text-xs text-muted">{t("{kind, select, comment {Comment} message {Message} review {Review} other {Mention}} on {platform}, {when}", { kind: i.kind, platform: platformLabel(i.account.platform), when: formatWhen(f, i.receivedAt, zone) })}</span>
                  </span>
                  {i.replies.some((r) => r.status === "awaiting_approval") && <Badge tone="wheat">{t("Answer waits for approval")}</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="mt-4 flex gap-2">
        {page > 1 && <Link href={url({ page: page - 1 })} className={quiet}>{t("Newer")}</Link>}
        {rows.length > SIZE && <Link href={url({ page: page + 1 })} className={quiet}>{t("Older")}</Link>}
      </div>
    </>
  );
}
