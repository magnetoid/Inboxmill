import Link from "next/link";
import { Inbox as InboxIcon } from "lucide-react";
import { Badge, PageHeader, Panel } from "@/components/ui";
import { quietZone } from "@/lib/channels/settings";
import { listInbox } from "@/lib/social/inbox";
import { platformLabel } from "@/lib/social/platforms";
import { zernioConnection } from "@/lib/social/zernio";
import { requireUser } from "@/lib/session";
import { quiet } from "../../forms/styles";
import { CheckButton } from "./[id]/answer";
import { formatWhen, KIND } from "../shared";

const SIZE = 50;

export default async function SocialInbox({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireUser("view");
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
      <PageHeader title="Social inbox" lead="What people say to you on your channels. Read every ten minutes." actions={<><Link href="/social" className={quiet}>All posts</Link>{c && <CheckButton />}</>} />
      {off.map(([what, why]) => (
        <p key={what} role="status" className="mb-3 rounded-xl bg-wheat-soft px-4 py-2.5 text-[13px]">
          <span className="font-semibold capitalize">{what}</span> could not be read. {why}
        </p>
      ))}
      <div className="mb-4 flex flex-wrap justify-between gap-2">
        <nav aria-label="State" className="flex gap-1">
          <Link href={url({ status: "open" })} aria-current={status === "open" ? "page" : undefined} className={tab(status === "open")}>Open</Link>
          <Link href={url({ status: "done" })} aria-current={status === "done" ? "page" : undefined} className={tab(status === "done")}>Done</Link>
        </nav>
        <nav aria-label="Kind" className="flex flex-wrap gap-1">
          <Link href={url({ kind: undefined })} aria-current={!kind ? "page" : undefined} className={tab(!kind)}>Everything</Link>
          {Object.entries(KIND).map(([k, label]) => (
            <Link key={k} href={url({ kind: k })} aria-current={kind === k ? "page" : undefined} className={tab(kind === k)}>{label}s</Link>
          ))}
        </nav>
      </div>
      <Panel flush>
        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <InboxIcon className="text-blue" />
            <p className="font-semibold">{status === "open" ? "Nothing to answer." : "Nothing here yet."}</p>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {items.map((i) => (
              <li key={i.id}>
                <Link href={`/social/inbox/${i.id}`} className="flex items-center gap-4 px-5 py-3.5 hover:bg-mist/50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">
                      {i.author || "Someone"}
                      {i.rating ? `, ${i.rating} of 5 stars` : ""}
                    </span>
                    <span className="block truncate text-[13px]">{i.text || "No text"}</span>
                    <span className="block truncate text-xs text-muted">{KIND[i.kind]} on {platformLabel(i.account.platform)}, {formatWhen(i.receivedAt, zone)}</span>
                  </span>
                  {i.replies.some((r) => r.status === "awaiting_approval") && <Badge tone="wheat">Answer waits for approval</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="mt-4 flex gap-2">
        {page > 1 && <Link href={url({ page: page - 1 })} className={quiet}>Newer</Link>}
        {rows.length > SIZE && <Link href={url({ page: page + 1 })} className={quiet}>Older</Link>}
      </div>
    </>
  );
}
