import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader, Panel } from "@/components/ui";
import { Thumb } from "@/components/media-picker";
import { fingerprint, openApproval } from "@/lib/approvals";
import { quietZone } from "@/lib/channels/settings";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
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
import { titled } from "@/lib/page-title";

/** What the networks count, by the names Zernio gives them. Others are shown by their own name. */
const METRIC: Record<string, string> = { likes: m("likes"), comments: m("comments"), shares: m("shares"), saves: m("saves"), clicks: m("clicks"), impressions: m("impressions"), reach: m("reach"), views: m("views"), engagement: m("engagement") };

export const generateMetadata = titled(m("Social post"));

export default async function SocialPost({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const [t, f] = await Promise.all([getT(), getFormat()]);
  const { id } = await params;
  const base = await baseUrl();
  if (!z.uuid().safeParse(id).success) notFound();
  const [p, zone] = await Promise.all([getPost(id), quietZone()]);
  if (!p) notFound();
  if (p.status === "draft") redirect(`/social/compose?id=${p.id}`);
  const asked = p.status === "awaiting_approval" ? await openApproval(APPROVAL, id) : null;
  const stops = asked ? postProblems(p, t) : [];
  const when = p.scheduledAt ? t("{when}, {zone} time", { when: formatWhen(f, p.scheduledAt, zone), zone: zone.replace(/_/g, " ") }) : null;
  const ids = p.targets.map((t) => t.id);
  const canBoost = (x: (typeof p.targets)[number]) => x.status === "published" && !!x.remoteId && ["facebook", "instagram"].includes(x.account.platform);
  const [metrics, boosts, ads] = await Promise.all([metricsOf(ids), boostsOf(ids), p.targets.some(canBoost) ? adAccounts() : null]);
  const late = !!p.scheduledAt && p.scheduledAt.getTime() <= Date.now();

  return (
    <>
      <PageHeader title={t("Social post")} lead={asked ? t("An agent asked to post this. Nothing goes out until you approve.") : (when ?? undefined)} actions={<StatusBadge status={p.status} />} />
      {asked && (
        <Panel title={t("Your decision")} className="mb-5">
          {asked.note && <p className="mb-3 text-[13.5px]">{t("The agent says: {note}", { note: asked.note })}</p>}
          {stops.length > 0 ? (
            <ul className="mb-3 text-[13px] text-stamp">
              {stops.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          ) : null}
          <Decision id={p.id} seenHash={fingerprint(snapshot(p))} blocked={stops.length > 0} label={when && !late ? t("Approve for {when}", { when: formatWhen(f, p.scheduledAt!, zone) }) : t("Approve and post now")} />
          {late && <p className="mt-2 text-[13px] text-muted">{t("The time asked for has passed. Approving posts it now.")}</p>}
        </Panel>
      )}
      <div className="space-y-5">
        {p.media.length > 0 && (
          <Panel title={t("Pictures and videos")}>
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
        {p.targets.map((x) => {
          const def = PLATFORMS[x.account.platform];
          const story = def?.story && p.options.story;
          return (
            <Panel key={x.id} title={`${platformLabel(x.account.platform)}: ${x.account.name}`} aside={asked ? undefined : <StatusBadge status={x.status} />}>
              {def?.title && p.options.title && <p className="font-semibold">{p.options.title}</p>}
              <p className="whitespace-pre-wrap break-words text-[13.5px]">{fullText(x.account.platform, x.textOverride ?? p.text, p.link) || <span className="text-muted">{t("No text")}</span>}</p>
              {x.account.platform === "pinterest" && p.link && <p className="mt-2 break-all text-[13px] text-muted">{t("Link: {link}", { link: p.link })}</p>}
              {story ? <p className="mt-2 text-[13px] text-muted">{t("Posted as a story.")}</p> : def?.firstComment && p.options.firstComment && <p className="mt-2 text-[13px] text-muted">{t("First comment: {text}", { text: p.options.firstComment })}</p>}
              {x.error && <p className="mt-2 text-[13px] text-stamp">{t(x.error)}</p>}
              {metrics.has(x.id) && (
                <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
                  {Object.entries(metrics.get(x.id)!).map(([k, v]) => (
                    <div key={k} className="flex gap-1.5">
                      <dt className="capitalize text-muted">{k in METRIC ? t(METRIC[k]) : k.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase()}</dt>
                      <dd className="num font-semibold">{f.number(v)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <div className="mt-3 flex items-center gap-3 empty:hidden">
                {x.url && <a href={x.url} target="_blank" rel="noreferrer" className="text-[13px] font-medium text-blue hover:underline">{t("See it on {platform}", { platform: platformLabel(x.account.platform) })}</a>}
                {(x.status === "failed" || x.status === "unconfirmed") && <RetryButton id={x.id} unsure={x.status === "unconfirmed"} />}
                {canBoost(x) && ads?.ok && ads.accounts.length > 0 && <BoostButton targetId={x.id} accounts={ads.accounts} goals={GOALS} link={p.link ?? ""} />}
              </div>
              {boosts.some((b) => b.targetId === x.id && b.status !== "declined") && <div className="mt-4 space-y-3">{boosts.filter((b) => b.targetId === x.id && b.status !== "declined").map((b) => <BoostCard key={b.id} boost={b} />)}</div>}
            </Panel>
          );
        })}
        <div className="flex gap-3">
          {p.status === "scheduled" && <Unschedule id={p.id} />}
          <Link href="/social" className="inline-flex h-9 items-center text-[13px] font-medium text-blue hover:underline">{t("All posts")}</Link>
        </div>
      </div>
    </>
  );
}
