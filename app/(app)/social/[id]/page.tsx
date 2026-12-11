import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader, Panel } from "@/components/ui";
import { Thumb } from "@/components/media-picker";
import { fingerprint, openApproval } from "@/lib/approvals";
import { quietZone } from "@/lib/channels/settings";
import { toView } from "@/lib/media/service";
import { baseUrl } from "@/lib/workspace/context";
import { adAccounts, boostsOf, GOALS } from "@/lib/social/boosts";
import { metricsOf } from "@/lib/social/metrics";
import { fullText, PLATFORMS, platformLabel } from "@/lib/social/platforms";
import { APPROVAL, getPost, postProblems, snapshot } from "@/lib/social/posts";
import { requireUser } from "@/lib/session";
import { BoostButton } from "../boosts/boost-buttons";
import { BoostCard } from "../boosts/card";
import { formatWhen, StatusBadge } from "../shared";
import { Decision, RetryButton, Unschedule } from "./buttons";

export default async function SocialPost({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const { id } = await params;
  const base = await baseUrl();
  if (!z.uuid().safeParse(id).success) notFound();
  const [p, zone] = await Promise.all([getPost(id), quietZone()]);
  if (!p) notFound();
  if (p.status === "draft") redirect(`/social/compose?id=${p.id}`);
  const asked = p.status === "awaiting_approval" ? await openApproval(APPROVAL, id) : null;
  const stops = asked ? postProblems(p) : [];
  const when = p.scheduledAt ? `${formatWhen(p.scheduledAt, zone)}, ${zone.replace(/_/g, " ")} time` : null;
  const ids = p.targets.map((t) => t.id);
  const canBoost = (t: (typeof p.targets)[number]) => t.status === "published" && !!t.remoteId && ["facebook", "instagram"].includes(t.account.platform);
  const [metrics, boosts, ads] = await Promise.all([metricsOf(ids), boostsOf(ids), p.targets.some(canBoost) ? adAccounts() : null]);
  const late = !!p.scheduledAt && p.scheduledAt.getTime() <= Date.now();

  return (
    <>
      <PageHeader title="Social post" lead={asked ? "An agent asked to post this. Nothing goes out until you approve." : (when ?? undefined)} actions={<StatusBadge status={p.status} />} />
      {asked && (
        <Panel title="Your decision" className="mb-5">
          {asked.note && <p className="mb-3 text-[13.5px]">The agent says: {asked.note}</p>}
          {stops.length > 0 ? (
            <ul className="mb-3 text-[13px] text-stamp">
              {stops.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          ) : null}
          <Decision id={p.id} seenHash={fingerprint(snapshot(p))} blocked={stops.length > 0} label={when && !late ? `Approve for ${formatWhen(p.scheduledAt!, zone)}` : "Approve and post now"} />
          {late && <p className="mt-2 text-[13px] text-muted">The time asked for has passed. Approving posts it now.</p>}
        </Panel>
      )}
      <div className="space-y-5">
        {p.media.length > 0 && (
          <Panel title="Pictures and videos">
            <ul className="flex flex-wrap gap-3">
              {p.media.map((m) => (
                <li key={m.id} className="w-36">
                  <a href={`/m/${m.id}/${m.filename}`} target="_blank" rel="noreferrer" className="block">
                    <span className="block h-36 overflow-hidden rounded-lg border border-line bg-mist"><Thumb m={toView(base)(m)} /></span>
                    <span className="block truncate text-xs text-muted">{m.filename}</span>
                  </a>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {p.targets.map((t) => {
          const def = PLATFORMS[t.account.platform];
          const story = def?.story && p.options.story;
          return (
            <Panel key={t.id} title={`${platformLabel(t.account.platform)}: ${t.account.name}`} aside={asked ? undefined : <StatusBadge status={t.status} />}>
              {def?.title && p.options.title && <p className="font-semibold">{p.options.title}</p>}
              <p className="whitespace-pre-wrap break-words text-[13.5px]">{fullText(t.account.platform, t.textOverride ?? p.text, p.link) || <span className="text-muted">No text</span>}</p>
              {t.account.platform === "pinterest" && p.link && <p className="mt-2 break-all text-[13px] text-muted">Link: {p.link}</p>}
              {story ? <p className="mt-2 text-[13px] text-muted">Posted as a story.</p> : def?.firstComment && p.options.firstComment && <p className="mt-2 text-[13px] text-muted">First comment: {p.options.firstComment}</p>}
              {t.error && <p className="mt-2 text-[13px] text-stamp">{t.error}</p>}
              {metrics.has(t.id) && (
                <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
                  {Object.entries(metrics.get(t.id)!).map(([k, v]) => (
                    <div key={k} className="flex gap-1.5">
                      <dt className="capitalize text-muted">{k.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase()}</dt>
                      <dd className="num font-semibold">{v.toLocaleString("en-IE")}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <div className="mt-3 flex items-center gap-3 empty:hidden">
                {t.url && <a href={t.url} target="_blank" rel="noreferrer" className="text-[13px] font-medium text-blue hover:underline">See it on {platformLabel(t.account.platform)}</a>}
                {(t.status === "failed" || t.status === "unconfirmed") && <RetryButton id={t.id} unsure={t.status === "unconfirmed"} />}
                {canBoost(t) && ads?.ok && ads.accounts.length > 0 && <BoostButton targetId={t.id} accounts={ads.accounts} goals={GOALS} link={p.link ?? ""} />}
              </div>
              {boosts.some((b) => b.targetId === t.id && b.status !== "declined") && <div className="mt-4 space-y-3">{boosts.filter((b) => b.targetId === t.id && b.status !== "declined").map((b) => <BoostCard key={b.id} boost={b} />)}</div>}
            </Panel>
          );
        })}
        <div className="flex gap-3">
          {p.status === "scheduled" && <Unschedule id={p.id} />}
          <Link href="/social" className="inline-flex h-9 items-center text-[13px] font-medium text-blue hover:underline">All posts</Link>
        </div>
      </div>
    </>
  );
}
