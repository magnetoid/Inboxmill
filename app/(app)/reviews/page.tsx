import Link from "next/link";
import { Star } from "lucide-react";
import { Badge, PageHeader, Panel, type Tone } from "@/components/ui";
import { fingerprint } from "@/lib/approvals";
import { quietZone } from "@/lib/channels/settings";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { titled } from "@/lib/page-title";
import { listReviews, photosOf, replySnapshot, reviewCounts, reviewStats } from "@/lib/reviews/service";
import { getReviewSettings } from "@/lib/reviews/settings";
import { STATUS_LABEL, STATUSES, stars, type ReviewStatus } from "@/lib/reviews/types";
import { requireUser } from "@/lib/session";
import { getShop } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";
import { quiet } from "../forms/styles";
import { OnSiteButton, ReviewActions, SettingsButton, Suggested } from "./reviews-client";

const SIZE = 25;
const TONE: Record<ReviewStatus, Tone> = { pending: "wheat", published: "leaf", rejected: "grey" };
const EMPTY: Record<ReviewStatus, string> = {
  pending: m("No review is waiting for you."),
  published: m("No published reviews yet."),
  rejected: m("You have not turned any review down."),
};

export const generateMetadata = titled(m("Reviews"));

export default async function ReviewsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireUser("view");
  const [t, f, q] = [await getT(), await getFormat(), await searchParams];
  const status = STATUSES.find((s) => s === q.status) ?? "pending";
  const low = q.stars === "low";
  // Where the line on Home leads: answers that wait, whatever the state of their review.
  const answers = q.answers === "waiting";
  const page = Math.max(1, Math.floor(Number(q.page)) || 1);
  const [rows, counts, stats, settings, zone, shop] = await Promise.all([listReviews({ ...(answers ? { suggested: true } : { status, maxStars: low ? 3 : undefined }), limit: SIZE + 1, offset: (page - 1) * SIZE }), reviewCounts(), reviewStats(), getReviewSettings(), quietZone(), getShop()]);
  const list = rows.slice(0, SIZE);
  const photos = await photosOf(list);
  const none = counts.pending + counts.published + counts.rejected === 0;
  const url = (o: { status?: string; low?: boolean; page?: number }) => {
    const p = new URLSearchParams();
    if (answers && o.page) return `/reviews?answers=waiting&page=${o.page}`;
    const s = o.status ?? status;
    if (s !== "pending") p.set("status", s);
    if (o.low ?? low) p.set("stars", "low");
    if (o.page && o.page > 1) p.set("page", String(o.page));
    return `/reviews${p.size ? `?${p}` : ""}`;
  };
  const tab = (on: boolean) => `rounded-lg px-3 py-1.5 text-[13px] font-medium ${on ? "bg-ink text-white" : "text-muted hover:bg-surface"}`;

  return (
    <>
      <PageHeader
        title={t("Reviews")}
        lead={stats.count ? t("{average, number} of 5 stars from {n, plural, one {# published review} other {# published reviews}}.", { average: stats.average, n: stats.count }) : t("What customers say about the products they bought.")}
        actions={<><OnSiteButton /><SettingsButton value={settings} currency={shop?.currency ?? null} codes={!!shop && !!shopConnector(shop.kind).createCoupon} /></>}
      />
      {none ? (
        <Panel>
          <div className="mx-auto flex max-w-md flex-col items-center gap-2 py-10 text-center">
            <Star className="text-blue" />
            <p className="font-semibold">{t("No reviews yet")}</p>
            <p className="text-[13.5px] text-muted">{t("Only people who bought a product can review it, from a link in their email. The ready-made flow “How do you like it?” asks them two weeks after an order is sent.")}</p>
            <Link href="/flows" className={`${quiet} mt-2`}>{t("Go to Flows")}</Link>
          </div>
        </Panel>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap justify-between gap-2">
            <nav aria-label={t("State")} className="flex gap-1">
              {STATUSES.map((s) => (
                <Link key={s} href={url({ status: s })} aria-current={!answers && status === s ? "page" : undefined} className={tab(!answers && status === s)}>
                  {t(STATUS_LABEL[s])} <span className="num font-normal opacity-70">{f.number(counts[s])}</span>
                </Link>
              ))}
            </nav>
            <nav aria-label={t("Stars")} className={answers ? "hidden" : "flex gap-1"}>
              <Link href={url({ low: false })} aria-current={!low ? "page" : undefined} className={tab(!low)}>{t("All stars")}</Link>
              <Link href={url({ low: true })} aria-current={low ? "page" : undefined} className={tab(low)}>{t("3 stars or fewer")}</Link>
            </nav>
          </div>
          {list.length === 0 ? (
            <Panel><p className="py-8 text-center text-[13.5px] text-muted">{answers ? t("No suggested answer is waiting.") : t(EMPTY[status])}</p></Panel>
          ) : (
            <ul className="space-y-4">
              {list.map((r) => (
                <li key={r.id} aria-label={t("Review of {product}", { product: r.productName })}>
                  <Panel>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-x-2">
                          <span aria-hidden className="text-[18px] leading-none text-[#b57a00]">{stars(r.rating)}</span>
                          <span className="sr-only">{t("{n} of 5 stars", { n: r.rating })}</span>
                          <span className="text-[13.5px] font-semibold">{r.productName}</span>
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          {r.contactId ? <Link href={`/audience/${r.contactId}`} className="font-medium text-blue hover:underline">{r.author || t("No name")}</Link> : r.author || t("No name")}
                          {", "}
                          {f.dateTime(r.writtenAt, { day: "numeric", month: "short", year: "numeric", timeZone: zone })}
                        </p>
                      </div>
                      <Badge tone={TONE[r.status as ReviewStatus]}>{t(STATUS_LABEL[r.status as ReviewStatus])}</Badge>
                    </div>
                    {r.title && <p className="mt-3 break-words text-[14px] font-semibold">{r.title}</p>}
                    <p className={`mt-1 max-w-2xl whitespace-pre-wrap break-words text-[13.5px] ${r.text ? "" : "text-muted"}`}>{r.text || t("Only stars, no words.")}</p>
                    {!!photos.get(r.id)?.length && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {photos.get(r.id)!.map((src, i) => (
                          <a key={src} href={src} target="_blank" rel="noreferrer" aria-label={t("Open picture {n}", { n: i + 1 })}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={src} alt="" loading="lazy" className="size-20 rounded-lg object-cover" />
                          </a>
                        ))}
                      </div>
                    )}
                    {r.reply && (
                      <div className="mt-3 max-w-2xl rounded-xl bg-mist px-4 py-3 text-[13.5px]">
                        <p className="text-xs font-semibold text-muted">{t("Your answer")}</p>
                        <p className="mt-1 whitespace-pre-wrap break-words">{r.reply}</p>
                      </div>
                    )}
                    {r.suggestedReply && <Suggested id={r.id} text={r.suggestedReply} seenHash={fingerprint(replySnapshot(r))} />}
                    <ReviewActions id={r.id} product={r.productName} status={r.status as ReviewStatus} reply={r.reply ?? ""} written={r.writtenAt.toISOString()} />
                  </Panel>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex gap-2">
            {page > 1 && <Link href={url({ page: page - 1 })} className={quiet}>{t("Newer")}</Link>}
            {rows.length > SIZE && <Link href={url({ page: page + 1 })} className={quiet}>{t("Older")}</Link>}
          </div>
        </>
      )}
    </>
  );
}
