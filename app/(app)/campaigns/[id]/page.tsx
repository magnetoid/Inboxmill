import { countCampaignRecipients } from "@/lib/campaigns/audience";
import Link from "next/link";
import { ApprovalButtons } from "./approval";
import { Preview } from "./edit/preview";
import { freezeFilter, parseFilter } from "@/lib/contacts/filter";
import { abResults } from "@/lib/campaigns/ab";
import { listTopics } from "@/lib/contacts/topics";
import { describeFilter } from "@/lib/contacts/filter-types";
import { personalFields } from "@/lib/email/merge";
import { sampleHtml } from "@/lib/email/merge";
import { htmlToText } from "@/lib/email/render";
import { listKeys } from "@/lib/mcp/keys";
import { campaignWords, personalValues } from "@/lib/campaigns/approval";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Badge, Meter, Panel, Stat, td, th, type Tone } from "@/components/ui";
import { requireUser } from "@/lib/session";
import { describePersonal, isPersonal } from "@/lib/email/personal";
import { countLimited, describeSendTime, sendingRules, warmupToday } from "@/lib/campaigns/timing";
import { blocksOfB, campaignHtml, endsOf, getCampaign, type CampaignStatus } from "@/lib/campaigns/service";
import { campaignRevenue } from "@/lib/shop/stats";
import { getShop } from "@/lib/shop/connection";
import { describeCoupon } from "@/lib/campaigns/coupons";
import { usual } from "@/lib/campaigns/delivery";
import { findingText, preflight } from "@/lib/campaigns/preflight";
import { campaignStats, clicksBySide, funnel, linkStats, listRecipients, OUTCOMES, type Outcome } from "@/lib/campaigns/stats";
import { MillStream } from "@/components/charts";
import { SurveyPanels } from "@/components/survey-panel";
import { surveyResults } from "@/lib/surveys/service";
import { HoldoutPanel } from "@/components/holdout";
import { campaignHoldout } from "@/lib/campaigns/holdout";
import { heldOf } from "@/lib/campaigns/holdout-types";
import { clickMap } from "@/lib/campaigns/click-map";
import { showMessage } from "@/lib/campaigns/messages";
import { hiddenPart } from "@/lib/contacts/service";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { AutoRefresh, ResendUnconfirmed, StatusControls } from "./report-controls";
import { titledBy } from "@/lib/page-title";

const statusLabel: Record<CampaignStatus, [string, Tone]> = {
  draft: [m("Draft"), "grey"],
  scheduled: [m("Scheduled"), "wheat"],
  sending: [m("Sending"), "blue"],
  paused: [m("Paused"), "wheat"],
  sent: [m("Sent"), "leaf"],
  cancelled: [m("Cancelled"), "grey"],
  awaiting_approval: [m("Waiting for approval"), "wheat"],
};
const outcomeLabel: Record<Outcome, string> = {
  all: m("Everyone"),
  sent: m("Delivered"),
  opened: m("Opened"),
  clicked: m("Clicked"),
  bounced: m("Bounced"),
  failed: m("Failed"),
  skipped: m("Skipped"),
  unconfirmed: m("Unconfirmed"),
  queued: m("Waiting"),
};
const rowLabel: Record<string, [string, Tone]> = {
  queued: [m("Waiting"), "grey"],
  sending: [m("Sending"), "blue"],
  handing: [m("Sending"), "blue"],
  sent: [m("Delivered"), "leaf"],
  failed: [m("Failed"), "stamp"],
  unconfirmed: [m("Unconfirmed"), "wheat"],
  skipped: [m("Skipped"), "grey"],
  bounced: [m("Bounced"), "wheat"],
  complained: [m("Reported spam"), "stamp"],
};

type Format = Awaited<ReturnType<typeof getFormat>>;
const helpers = (f: Format) => ({
  int: (n: number) => f.number(n),
  pct: (part: number, whole: number) => (whole ? f.percent(part / whole) : "–"),
  dateTime: (d: Date | null) => (d ? f.dateTime(d) : ""),
});
const PAGE = 50;

export const generateMetadata = titledBy(m("Campaign"), async (id) => (await getCampaign(id))?.name);

export default async function CampaignReport({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ outcome?: string; page?: string }> }) {
  await requireUser("view");
  const t = await getT();
  const f = await getFormat();
  const { int, pct, dateTime } = helpers(f);
  const { id } = await params;
  const sp = await searchParams;
  const c = await getCampaign(id).catch(() => null);
  if (!c) notFound();
  if (c.status === "draft") redirect(`/campaigns/${id}/edit`);

  if (c.status === "awaiting_approval") {
    const filter = c.filter == null ? null : await freezeFilter(parseFilter(c.filter));
    const [ends, now, keys, html, words, topics] = await Promise.all([endsOf(c), countCampaignRecipients(c), listKeys(), campaignHtml(c), campaignWords(c), listTopics()]);
    const rules = await sendingRules();
    const findings = await preflight(c);
    const limited = rules.limitHours && !c.ignoreLimit && c.channel === "email" ? await countLimited(c, rules.limitHours) : 0;
    const other = blocksOfB(c);
    const otherHtml = other ? await campaignHtml({ ...c, blocks: other, previewText: c.abTest?.previewTextB || c.previewText }) : null;
    const personal = personalFields(words.subject, words.html);
    const isText = words.text !== null;
    const topic = c.topicId ? (topics.find((x) => x.id === c.topicId)?.name ?? null) : null;
    const values = await personalValues(c, personal.used.filter((f) => f !== "email"));
    const short = (v: string) => (v.length > 160 ? `${v.slice(0, 160)}…` : v);
    const asker = keys.find((k) => k.id === c.requestedByKeyId)?.name ?? t("An agent");
    const held = heldOf(now, c.holdoutPercent);
    const people = now - held;
    const timePassed = !!c.requestedSendAt && c.requestedSendAt.getTime() <= Date.now();
    return (
      <>
        <Link href="/campaigns?status=approval" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
          <ArrowLeft size={15} /> {t("Campaigns")}
        </Link>
        <h1 className="mb-6 flex flex-wrap items-center gap-3 font-display text-[26px] font-semibold leading-tight tracking-tight">
          {c.name} <Badge tone="wheat">{t("Waiting for approval")}</Badge>
        </h1>
        <Panel className="mb-5">
          <p className="font-semibold">{t("{asker} asks to send this campaign.", { asker })}</p>
          {c.requestNote && <p className="mt-1 text-[13.5px]">“{c.requestNote}”</p>}
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-xl bg-mist p-4 text-[13px]">
            {isText ? (
              <>
                <dt className="text-muted">{t("Sent as")}</dt>
                <dd className="font-medium">{c.channel === "sms" ? "SMS" : "WhatsApp"}</dd>
                <dt className="text-muted">{t("Message")}</dt>
                <dd className="whitespace-pre-wrap break-words font-medium">{words.text}</dd>
              </>
            ) : (
              <>
                <dt className="text-muted">{t("Subject")}</dt>
                <dd className="font-medium">{c.subject}</dd>
                {c.abTest && (
                  <>
                    <dt className="text-muted">{t("A/B test")}</dt>
                    <dd className="font-medium">
                      {t("Subject B: {subject}", { subject: c.abTest.subjectB })}
                      {other && <>. {t("B also has its own content, shown below")}</>}
                      {c.abTest.previewTextB && <>. {t("Preview text B: {text}", { text: c.abTest.previewTextB })}</>}.{" "}
                      {c.abTest.metric === "clicks"
                        ? t("{percent} get A or B; after {hours, plural, one {# hour} other {# hours}} everyone else gets the one with more clicks.", { percent: f.percent(c.abTest.testPercent / 100, 0), hours: c.abTest.waitHours })
                        : t("{percent} get A or B; after {hours, plural, one {# hour} other {# hours}} everyone else gets the one with more opens.", { percent: f.percent(c.abTest.testPercent / 100, 0), hours: c.abTest.waitHours })}
                    </dd>
                  </>
                )}
              </>
            )}
            {c.coupon && (
              <>
                <dt className="text-muted">{t("Discount code")}</dt>
                <dd className="font-medium">
                  {c.coupon.each ? `${describeCoupon(c.coupon, false, t, f)}.` : t("{coupon}, once per customer.", { coupon: describeCoupon(c.coupon, false, t, f) })}{" "}
                  {c.coupon.each ? t("Each code is made in your shop as that person's email goes out.") : c.couponCode ? t("The code {code} is in your shop.", { code: c.couponCode }) : t("Approving makes this code in your shop.")}
                </dd>
              </>
            )}
            {topic && (
              <>
                <dt className="text-muted">{t("Topic")}</dt>
                <dd className="font-medium">{t("{topic}: people who said no to it are left out", { topic })}</dd>
              </>
            )}
            <dt className="text-muted">{t("To")}</dt>
            <dd className="font-medium">
              {c.requestedRecipients != null && c.requestedRecipients !== now
                ? t("{n, plural, one {# person} other {# people}} right now. {now, number} match now; it was {then, number} when the agent asked.", { n: people, now, then: c.requestedRecipients })
                : t("{n, plural, one {# person} other {# people}} right now", { n: people })}
            </dd>
            {c.holdoutPercent > 0 && (
              <>
                <dt className="text-muted">{t("Held back")}</dt>
                <dd className="font-medium">
                  {t("{n, number} more, picked at random, get nothing, to measure what the campaign adds ({percent})", { n: held, percent: f.percent(c.holdoutPercent / 100, 0) })}
                </dd>
              </>
            )}
            <dt className="text-muted">{t("Who")}</dt>
            <dd className="font-medium">{c.resendOf ? await resendWho(c.resendOf, c.filter ? describeFilter(filter, t) : null) : describeFilter(filter, t)}</dd>
            <dt className="text-muted">{t("When")}</dt>
            <dd className="font-medium">{c.requestedSendAt ? dateTime(c.requestedSendAt) : t("As soon as you approve")}</dd>
            {c.sendTime !== "once" && (
              <>
                <dt className="text-muted">{t("Time of day")}</dt>
                <dd className="font-medium">{t("{time}, within a day of the start", { time: describeSendTime(c.sendTime, c.sendHour, t) })}</dd>
              </>
            )}
            {!isText && rules.limitHours && (
              <>
                <dt className="text-muted">{t("Message limit")}</dt>
                <dd className="font-medium">
                  {c.ignoreLimit
                    ? t("Goes also to people who had another email within {hours, plural, one {# hour} other {# hours}}", { hours: rules.limitHours })
                    : limited
                      ? t("Skips people who had another email within {hours, plural, one {# hour} other {# hours}}: right now that is {n, number} of them", { hours: rules.limitHours, n: limited })
                      : t("Skips people who had another email within {hours, plural, one {# hour} other {# hours}}", { hours: rules.limitHours })}
                </dd>
              </>
            )}
            <dt className="text-muted">{t("Asked")}</dt>
            <dd className="font-medium">{c.requestedAt ? dateTime(c.requestedAt) : "–"}</dd>
          </dl>
          {personal.used.length > 0 && (
            <div className="mt-3 rounded-xl border border-wheat bg-wheat-soft p-4 text-[13px]">
              <p className="font-semibold">
                {isText ? t("This message uses personal fields: {fields}", { fields: personal.used.join(", ") }) : t("This email uses personal fields: {fields}", { fields: personal.used.join(", ") })}
              </p>
              <p className="mt-1">
                {t("Each person gets the value from their own contact record, so the preview below (shown for a sample person, Alex) is not word for word what everyone gets. Here is what these fields hold for the people on this list. Agents cannot change them while this request waits or after you approve.")}
              </p>
              <ul className="mt-2 space-y-1.5">
                {values.map((v) => (
                  <li key={v.field}>
                    {v.empty > 0
                      ? t.rich("<b>{field}</b>: {n, plural, one {# different value} other {# different values}}, empty for {empty, number}", { field: v.field, n: v.different, empty: v.empty, b: (x) => <span className="num font-semibold">{x}</span> })
                      : t.rich("<b>{field}</b>: {n, plural, one {# different value} other {# different values}}", { field: v.field, n: v.different, b: (x) => <span className="num font-semibold">{x}</span> })}
                    {v.common.length > 0 && (
                      <span className="block text-muted">{t("Most common: {values}", { values: v.common.map((x) => t("“{value}” ({n, number})", { value: short(x.value), n: x.people })).join(", ") })}</span>
                    )}
                    {v.longest.length > 0 && <span className="block break-words text-muted">{t("Longest: {values}", { values: v.longest.map((x) => t("“{value}”", { value: short(x) })).join(", ") })}</span>}
                  </li>
                ))}
              </ul>
              {personal.inLinks.length > 0 && (
                <p className="mt-1 font-semibold text-stamp">
                  {t("A link address is built from {fields}. Where that link leads differs for each person. Decline unless you know what these fields hold.", { fields: personal.inLinks.join(", ") })}
                </p>
              )}
            </div>
          )}
          {!isText && c.mode === "blocks" && isPersonal([...c.blocks, ...(other ?? [])]) && (
            <div className="mt-3 rounded-xl border border-wheat bg-wheat-soft p-4 text-[13px]">
              <p className="font-semibold">{t("Parts of this email differ from person to person")}</p>
              <p className="mt-1">{t("The preview shows every part, with examples from your shop.")}</p>
              <ul className="mt-2 list-disc space-y-1 pl-4">
                {[...describePersonal(c.blocks, t), ...(other ? describePersonal(other, t).map((x) => t("Version B: {part}", { part: x })) : [])].map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          {findings.length > 0 && (
            <ul className="mt-3 list-disc space-y-1 rounded-xl border border-wheat bg-wheat-soft py-3 pl-8 pr-4 text-[13px]">
              {findings.map((x) => (
                <li key={x.id} className={x.level === "stop" ? "font-semibold text-stamp" : ""}>{findingText(t, x)}</li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-[13px] text-muted">{t("Nothing is sent and nothing can be changed until you decide. The people are fixed the moment you approve.")}</p>
          <div className="mt-4">
            <ApprovalButtons id={id} seen={{ requestedAt: c.requestedAt?.toISOString() ?? "", recipients: now }} people={people} later={c.requestedSendAt ? dateTime(c.requestedSendAt) : null} timePassed={timePassed} />
          </div>
        </Panel>
        {!isText && (
          <>
            <Panel>
              <div className="h-[640px]">
                <Preview mode={c.mode} blocks={c.blocks} html={c.html} previewText={c.previewText} styles={c.styles} subject={c.subject} exact={sampleHtml(html, ends)} />
              </div>
            </Panel>
            {other && otherHtml && (
              <Panel className="mt-5" title={t("Version B")}>
                <div className="h-[640px]">
                  <Preview mode={c.mode} blocks={other} html="" previewText={c.abTest?.previewTextB || c.previewText} styles={c.styles} subject={c.abTest?.subjectB ?? ""} exact={sampleHtml(otherHtml, ends)} />
                </div>
              </Panel>
            )}
            <Panel className="mt-5">
              <details className="text-[13px]">
                <summary className="cursor-pointer font-semibold">{t("Plain text version")}</summary>
                <p className="mt-2 text-muted">{t("Every email also carries this text-only copy. It shows all the words, including any that the design above hides.")}</p>
                <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-mist p-4 font-sans">{htmlToText(html)}{otherHtml ? `\n\n${t("Version B")}\n\n${htmlToText(otherHtml)}` : ""}</pre>
              </details>
            </Panel>
          </>
        )}
      </>
    );
  }

  const outcome = (OUTCOMES as readonly string[]).includes(sp.outcome ?? "") ? (sp.outcome as Outcome) : "all";
  const page = Math.max(1, Number(sp.page) || 1);
  const [s, linksClicked, recipients, earned, shop, ab, holdout] = await Promise.all([campaignStats(id), linkStats(id), listRecipients(id, outcome, page, PAGE), campaignRevenue([id]), getShop(), abResults(id), campaignHoldout(id)]);
  const surveys = c.channel === "email" && c.mode === "blocks" ? await surveyResults(id) : [];
  const warmup = c.status === "sending" && !c.flowId && c.channel === "email" ? await warmupToday() : null;
  const live = c.status === "sending";
  // While a campaign goes out its numbers change by the second and say little.
  const email = c.channel === "email" && (!live || !!c.flowId);
  const steps = email && s.sent > 0 ? await funnel({ campaignId: id }) : null;
  const maps = email && s.sent > 0 && linksClicked.length > 0 ? await clickMaps(c, linksClicked.map((l) => l.url)) : [];
  const often = email && s.delivered > 0 ? await usual(id) : null;
  /** The share, and what it was on average in the campaigns before. */
  const beside = (share: string, before: number | undefined) => (before === undefined ? share : t("{share}, usually {usual}", { share, usual: f.percent(before) }));
  const revenue = earned.get(id) ?? { orders: 0, revenueCents: 0 };
  const [label, tone] = statusLabel[c.status];
  const done = s.recipients - s.queued;
  const pages = Math.max(1, Math.ceil(recipients.total / PAGE));
  const href = (o: Outcome, p = 1) => `/campaigns/${id}?outcome=${o}${p > 1 ? `&page=${p}` : ""}`;

  return (
    <>
      {live && !c.flowId && <AutoRefresh />}
      <Link href={c.flowId ? `/flows/${c.flowId}` : "/campaigns"} className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> {c.flowId ? t("The flow") : t("Campaigns")}
      </Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-3 font-display text-[26px] font-semibold leading-tight tracking-tight">
            {c.name} <Badge tone={tone}>{label}</Badge>
          </h1>
          <p className="mt-1 text-muted">
            {c.subject || t("No subject")}
            {c.status === "scheduled" && c.scheduledAt
              ? <>. {t("Goes out {when}.", { when: dateTime(c.scheduledAt) })}</>
              : c.startedAt
                ? <>. {c.finishedAt ? t("Started {start}, finished {end}.", { start: dateTime(c.startedAt), end: dateTime(c.finishedAt) }) : t("Started {start}.", { start: dateTime(c.startedAt) })}</>
                : ""}
          </p>
        </div>
        <StatusControls id={id} status={c.status} flow={!!c.flowId} again={c.status === "sent" && !c.flowId && c.channel === "email" && s.delivered > s.opened} />
      </div>

      {(live || c.status === "paused") && (
        <Panel className="mb-5">
          <div className="mb-2 flex items-baseline justify-between text-[13.5px]">
            <p className="font-semibold">{live ? (c.flowId ? t("Part of a live flow. It goes to each person when they reach its step.") : t("Sending now")) : t("Paused. Nothing goes out until you resume.")}</p>
            <p className="num text-muted">{t("{done, number} of {total, number}", { done, total: s.recipients })}</p>
          </div>
          <Meter value={s.recipients ? (done / s.recipients) * 100 : 0} tone={live ? "blue" : "wheat"} />
          {live && !c.flowId && c.sendTime !== "once" && <p className="mt-3 text-[13px] text-muted">{warmup ? t("{time}.", { time: describeSendTime(c.sendTime, c.sendHour, t) }) : t("{time}. Everyone has it within a day of the start.", { time: describeSendTime(c.sendTime, c.sendHour, t) })}</p>}
          {warmup && <p className="mt-3 text-[13px] text-muted">{t("Warming up your sending address: up to {cap, number} campaign emails today, {left, number} left. The rest goes on after midnight.", { cap: warmup.cap, left: warmup.left })}</p>}
          {!live && c.pauseReason && (
            <p role="alert" className="mt-3 text-[13px] text-stamp">
              {t("{reason} Check the mail provider in Settings, then resume.", { reason: showMessage(t, c.pauseReason) })}
            </p>
          )}
        </Panel>
      )}

      {c.status === "scheduled" ? (
        <Panel>
          <p className="text-muted">{c.recipientsFixedAt ? t("Nothing has been sent yet. The recipients were fixed when the campaign was approved, so nobody who subscribes after that is included.") : t("Nothing has been sent yet. Recipients are chosen when the campaign goes out, so anyone who subscribes before then is included.")}</p>
        </Panel>
      ) : (
        <>
          {s.unconfirmed > 0 && c.status !== "cancelled" && <ResendUnconfirmed id={id} count={s.unconfirmed} />}

          {ab && <AbPanel ab={ab} />}

          <Panel className="mb-5">
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 xl:grid-cols-7">
              <Stat label={t("Recipients")} value={int(s.recipients)} note={s.skipped ? t("{n, number} skipped", { n: s.skipped }) : undefined} />
              <Stat label={t("Delivered")} value={int(s.delivered)} note={t("{percent} of sent", { percent: pct(s.delivered, s.sent) })} />
              <Stat label={t("Opened")} value={int(s.opened)} note={beside(t("{percent} of delivered", { percent: pct(s.opened, s.delivered) }), often?.opened)} />
              <Stat label={t("Clicked")} value={int(s.clicked)} note={beside(t("{percent} of delivered", { percent: pct(s.clicked, s.delivered) }), often?.clicked)} />
              <Stat label={t("Bounced")} value={int(s.bounced)} note={beside(pct(s.bounced, s.sent), often?.bounced)} />
              <Stat label={t("Unsubscribed")} value={int(s.unsubscribed)} note={beside(pct(s.unsubscribed, s.delivered), often?.unsubscribed)} />
              <Stat label={t("Failed")} value={int(s.failed)} note={s.failed ? t("See the list below") : undefined} />
            </div>
            {(shop || revenue.orders > 0) && (
              <p className="mt-5 border-t border-line pt-3 text-[13.5px]">
                {t.rich("<b>{amount}</b> from <b>{n, plural, one {# order} other {# orders}}</b><muted> credited to this campaign.</muted>", {
                  amount: f.money(revenue.revenueCents, shop?.currency ?? "EUR"),
                  n: revenue.orders,
                  b: (x) => <span className="font-semibold">{x}</span>,
                  muted: (x) => <span className="text-muted">{x}</span>,
                })}
              </p>
            )}
            <p className="mt-5 border-t border-line pt-3 text-xs text-muted">{t("Opens include automatic opens by some mail apps.")}{often && <> {t("“Usually” is the average of the {n} campaigns you sent before this one.", { n: often.campaigns })}</>}</p>
          </Panel>

          {steps && (
            <Panel title={shop ? t("From sent to ordered") : t("From sent to clicked")} className="mb-5">
              <MillStream
                steps={[
                  { label: t("Sent"), value: steps.sent, display: int(steps.sent) },
                  { label: t("Delivered"), value: steps.delivered, display: int(steps.delivered) },
                  { label: t("Opened"), value: steps.opened, display: int(steps.opened) },
                  { label: t("Clicked"), value: steps.clicked, display: int(steps.clicked) },
                  ...(shop ? [{ label: t("Ordered"), value: steps.ordered, display: int(steps.ordered) }] : []),
                ]}
              />
              <p className="mt-3 text-xs text-muted">{t("A click counts as an open here too, because some mail apps hide opens.")}</p>
            </Panel>
          )}

          {holdout && <HoldoutPanel r={holdout} what="campaign" className="mb-5" />}

          <SurveyPanels results={surveys} className="mb-5" />

          {maps.map((map) => (
            <Panel key={map.title} title={t(map.title)} className="mb-5">
              <p className="mb-4 text-[13px] text-muted">
                {t("Each label shows how many of the people who got this email clicked there. A link that stands in it twice shows the same number in both places. Links made for one person, such as their own products, have no label.")}
              </p>
              <Preview mode={c.mode} blocks={map.blocks} html="" previewText={c.previewText} styles={c.styles} subject={map.subject} exact={map.html} />
            </Panel>
          ))}

          <Panel title={t("Clicked links")} className="mb-5" flush>
            {linksClicked.length === 0 ? (
              <p className="px-5 pb-5 pt-2 text-[13px] text-muted">{t("This campaign has no links.")}</p>
            ) : (
              <table className="mt-2 w-full text-[13.5px]">
                <thead>
                  <tr className="border-y border-line bg-mist/50">
                    <th className={th}>{t("Link")}</th>
                    <th className={`${th} text-right`}>{t("People")}</th>
                    <th className={`${th} text-right`}>{t("Clicks")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {linksClicked.map((l) => (
                    <tr key={l.url}>
                      <td className={`${td} max-w-0 truncate`}>{l.url.replace(/&amp;/g, "&")}</td>
                      <td className={`${td} num text-right font-semibold`}>{int(l.people)}</td>
                      <td className={`${td} num text-right text-muted`}>{int(l.clicks)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          <Panel title={t("Recipients")} flush>
            <div className="flex flex-wrap gap-1 px-5 pb-3 pt-3" role="tablist" aria-label={t("Outcome")}>
              {OUTCOMES.map((o) => (
                <Link
                  key={o}
                  href={href(o)}
                  role="tab"
                  aria-selected={o === outcome}
                  scroll={false}
                  className={`rounded-lg px-2.5 py-1 text-[13px] font-medium ${o === outcome ? "bg-ink text-white" : "text-muted hover:bg-mist"}`}
                >
                  {t(outcomeLabel[o])}
                </Link>
              ))}
            </div>
            {recipients.rows.length === 0 ? (
              <p className="border-t border-line px-5 py-6 text-[13px] text-muted">{t("Nobody here.")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-[13.5px]">
                  <thead>
                    <tr className="border-y border-line bg-mist/50">
                      <th className={th}>{t("Email")}</th>
                      <th className={th}>{t("Outcome")}</th>
                      <th className={th}>{t("Opened")}</th>
                      <th className={th}>{t("Clicked")}</th>
                      <th className={th}>{t("Note")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {recipients.rows.map((r) => {
                      const [rl, rt] = rowLabel[r.status] ?? [r.status, "grey" as Tone];
                      const note = r.error ? showMessage(t, r.error) : null;
                      return (
                        <tr key={r.id}>
                          <td className={td}>
                            {r.contactId ? (
                              <Link href={`/audience/${r.contactId}`} className="font-medium hover:text-blue">
                                {r.email}
                              </Link>
                            ) : hiddenPart(r.email) ? (
                              <span className="text-muted">{t("Deleted contact")}</span>
                            ) : (
                              r.email
                            )}
                          </td>
                          <td className={td}><Badge tone={rt}>{t(rl)}</Badge></td>
                          <td className={`${td} text-muted`}>{r.opened ? t("Yes") : "–"}</td>
                          <td className={`${td} text-muted`}>{r.clicked ? t("Yes") : "–"}</td>
                          <td className={`${td} max-w-[280px] truncate text-xs text-muted`} title={note ?? undefined}>
                            {r.status === "skipped" ? (note ?? t("Unsubscribed or removed before sending")) : r.status === "unconfirmed" ? t("Sending was interrupted") : (note ?? "")}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {pages > 1 && (
              <div className="flex items-center justify-between border-t border-line px-5 py-3 text-[13px] text-muted">
                <span className="num">{t("Page {page, number} of {pages, number}, {n, plural, one {# person} other {# people}}", { page, pages, n: recipients.total })}</span>
                <span className="flex gap-2">
                  {page > 1 && <Link href={href(outcome, page - 1)} scroll={false} className="font-semibold text-blue hover:underline">{t("Previous")}</Link>}
                  {page < pages && <Link href={href(outcome, page + 1)} scroll={false} className="font-semibold text-blue hover:underline">{t("Next")}</Link>}
                </span>
              </div>
            )}
          </Panel>
        </>
      )}
    </>
  );
}

/** The email as it was sent, with the clicks on it; one for each version when B has its own content. */
async function clickMaps(c: NonNullable<Awaited<ReturnType<typeof getCampaign>>>, urls: string[]) {
  const tracked = new Set(urls);
  const by = await clicksBySide(c.id);
  const other = blocksOfB(c);
  const draw = async (of: typeof c, side: { delivered: number; people: Map<string, number> }) => sampleHtml(clickMap(await campaignHtml(of), side.people, side.delivered, tracked), await endsOf(c));
  if (!other) {
    // Two subjects, one content: everyone's clicks together.
    const people = new Map(urls.map((u) => [u, (by.a.people.get(u) ?? 0) + (by.b.people.get(u) ?? 0)]));
    return [{ title: m("Click map"), subject: c.subject, blocks: c.blocks, html: await draw(c, { delivered: by.a.delivered + by.b.delivered, people }) }];
  }
  return [
    { title: m("Click map, version A"), subject: c.subject, blocks: c.blocks, html: await draw(c, by.a) },
    { title: m("Click map, version B"), subject: c.abTest?.subjectB ?? "", blocks: other, html: await draw({ ...c, blocks: other }, by.b) },
  ];
}

/** Who a send to those who did not open goes to. */
async function resendWho(of: string, filter: string | null) {
  const t = await getT();
  const name = (await getCampaign(of))?.name ?? t("a deleted campaign");
  return filter ? t("People who got “{name}” and did not open it, and match: {filter}", { name, filter }) : t("People who got “{name}” and did not open it", { name });
}

async function AbPanel({ ab }: { ab: NonNullable<Awaited<ReturnType<typeof abResults>>> }) {
  const t = await getT();
  const { int, pct, dateTime } = helpers(await getFormat());
  const measure = ab.metric === "clicks" ? "clicked" : "opened";
  const row = (v: "a" | "b", subject: string) => {
    const k = ab[v];
    const n = k[measure];
    return (
      <tr key={v} className={ab.winner === v ? "bg-leaf-soft/60" : ""}>
        <td className="py-2 pr-3 font-semibold uppercase">{v}</td>
        <td className="break-words py-2 pr-3">{subject}</td>
        <td className="num py-2 pr-3 text-right">{int(k.sent)}</td>
        <td className="num py-2 pr-3 text-right">
          {int(n)} ({pct(n, k.sent)})
        </td>
        <td className="py-2 text-right">{ab.winner === v && <Badge tone="leaf">{t("Winner")}</Badge>}</td>
      </tr>
    );
  };
  return (
    <Panel className="mb-5" title={t("A/B test")}>
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th className="pb-2 pr-3 font-medium" />
            <th className="pb-2 pr-3 font-medium">{t("Subject")}</th>
            <th className="pb-2 pr-3 text-right font-medium">{t("Sent")}</th>
            <th className="pb-2 pr-3 text-right font-medium">{ab.metric === "clicks" ? t("Clicked") : t("Opened")}</th>
            <th className="pb-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {row("a", ab.subjectA)}
          {row("b", ab.subjectB)}
        </tbody>
      </table>
      <p className="mt-3 text-[13px] text-muted">
        {ab.winner
          ? ab.metric === "clicks"
            ? t("{version} won on clicks. {n, plural, one {# more person} other {# more people}} got it.", { version: ab.winner.toUpperCase(), n: ab.rest.sent })
            : t("{version} won on opens. {n, plural, one {# more person} other {# more people}} got it.", { version: ab.winner.toUpperCase(), n: ab.rest.sent })
          : ab.decideAt
            ? ab.metric === "clicks"
              ? t("The rest get the version with more clicks after {when}. A tie goes to A.", { when: dateTime(ab.decideAt) })
              : t("The rest get the version with more opens after {when}. A tie goes to A.", { when: dateTime(ab.decideAt) })
            : t("The test group is still being sent. The wait begins with its last email.")}
      </p>
    </Panel>
  );
}
