import Link from "next/link";
import { CalendarDays, Inbox, Megaphone, Plus, Rocket } from "lucide-react";
import { PageHeader, Panel } from "@/components/ui";
import { quietZone } from "@/lib/channels/settings";
import { ServiceError } from "@/lib/connectors/http";
import { currentProfile, listAccounts, listProfiles, pendingConnect } from "@/lib/social/accounts";
import { openItems } from "@/lib/social/inbox";
import { platformLabel } from "@/lib/social/platforms";
import { listPosts } from "@/lib/social/posts";
import { zernioConnection } from "@/lib/social/zernio";
import { requireUser } from "@/lib/session";
import { primary, quiet } from "../forms/styles";
import { Channels, ChoosePages } from "./channels";
import { formatWhen, StatusBadge } from "./shared";

const tabs = [
  { key: "all", label: "All", statuses: undefined },
  { key: "scheduled", label: "Scheduled", statuses: ["scheduled", "publishing"] },
  { key: "approval", label: "Waiting for approval", statuses: ["awaiting_approval"] },
  { key: "draft", label: "Drafts", statuses: ["draft"] },
  { key: "published", label: "Published", statuses: ["published", "partial"] },
  { key: "failed", label: "Failed", statuses: ["failed", "partial"] },
];

export default async function Social({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireUser("view");
  const q = await searchParams;
  const connection = await zernioConnection();
  const tab = tabs.find((t) => t.key === q.status) ?? tabs[0];
  const [posts, channels, zone, unanswered] = await Promise.all([listPosts({ statuses: tab.statuses }), listAccounts({ hidden: true }), quietZone(), openItems()]);

  let profiles: { id: string; name: string }[] = [];
  let profileId: string | null = null;
  let problem: string | null = connection?.lastError ?? null;
  if (connection) {
    try {
      [profiles, profileId] = await Promise.all([listProfiles(), currentProfile()]);
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      problem = e.message;
    }
  }
  const pending = connection && (q.choose || q.failed) ? await pendingConnect() : null;

  return (
    <>
      <PageHeader
        title="Social"
        lead="Posts on your social channels, at once or at a time you choose."
        actions={
          <>
            <Link href="/social/inbox" className={quiet}>
              <Inbox size={15} /> Inbox{unanswered > 0 && ` (${unanswered})`}
            </Link>
            <Link href="/social/boosts" className={quiet}>
              <Rocket size={15} /> Boosts
            </Link>
            <Link href="/social/calendar" className={quiet}>
              <CalendarDays size={15} /> Calendar
            </Link>
            <Link href="/social/compose" className={primary}>
              <Plus size={15} /> New post
            </Link>
          </>
        }
      />
      {q.connected && <p role="status" className="mb-4 rounded-xl bg-leaf-soft px-4 py-2.5 text-[13px] text-leaf">The channel is connected.</p>}
      {q.failed && <p role="alert" className="mb-4 rounded-xl bg-stamp-soft px-4 py-2.5 text-[13px] text-stamp">{pending?.error?.message ?? "The channel was not connected. Try again."}</p>}
      {problem && <p role="alert" className="mb-4 rounded-xl bg-stamp-soft px-4 py-2.5 text-[13px] text-stamp">{problem}</p>}
      {pending?.status === "awaiting_selection" && <ChoosePages options={(pending.options ?? []).map(({ id, name, detail }) => ({ id, name, detail }))} />}

      <div className="grid items-start gap-5 lg:grid-cols-[1fr_300px]">
        <div className="min-w-0">
          <div className="mb-4 flex flex-wrap gap-1" role="tablist">
            {tabs.map((t) => (
              <Link key={t.key} href={t.key === "all" ? "/social" : `/social?status=${t.key}`} role="tab" aria-selected={tab.key === t.key} className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab.key === t.key ? "bg-ink text-white" : "text-muted hover:bg-surface"}`}>
                {t.label}
              </Link>
            ))}
          </div>
          <Panel flush>
            {posts.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
                <Megaphone className="text-blue" />
                <p className="font-semibold">{tab.key === "all" ? "No posts yet. Write your first one." : "Nothing here yet."}</p>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {posts.map((p) => (
                  <li key={p.id}>
                    <Link href={p.status === "draft" ? `/social/compose?id=${p.id}` : `/social/${p.id}`} className="flex items-center gap-4 px-5 py-3.5 hover:bg-mist/50">
                      <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-mist">{p.media[0]?.kind === "image" && <img src={`/m/${p.media[0].id}/${p.media[0].filename}`} alt="" className="h-full w-full object-cover" />}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium">{p.text || p.options.title || "No text yet"}</span>
                        <span className="block truncate text-xs text-muted">
                          {p.targets.map((t) => platformLabel(t.account.platform)).join(", ") || "No channel yet"}
                          {p.scheduledAt && `, ${formatWhen(p.scheduledAt, zone)}`}
                        </span>
                      </span>
                      <StatusBadge status={p.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
        <Panel title="Channels">
          {connection ? (
            <Channels channels={channels.map(({ id, platform, name, handle, status, hidden }) => ({ id, platform, name, handle, status, hidden }))} profiles={profiles.map(({ id, name }) => ({ id, name }))} profileId={profileId} />
          ) : (
            <div className="space-y-3">
              <p className="text-[13px] text-muted">Inboxmill reaches the networks through Zernio. Connect it first.</p>
              <Link href="/settings#connections" className={quiet}>
                Open Settings
              </Link>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
