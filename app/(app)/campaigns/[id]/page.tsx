import { countCampaignRecipients } from "@/lib/campaigns/audience";
import Link from "next/link";
import { ApprovalButtons } from "./approval";
import { Preview } from "./edit/preview";
import { parseFilter } from "@/lib/contacts/filter";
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
import { blocksOfB, campaignHtml, getCampaign, type CampaignStatus } from "@/lib/campaigns/service";
import { campaignRevenue, money } from "@/lib/shop/stats";
import { getShop } from "@/lib/shop/connection";
import { describeCoupon } from "@/lib/campaigns/coupons";
import { campaignStats, clicksBySide, funnel, linkStats, listRecipients, OUTCOMES, type Outcome } from "@/lib/campaigns/stats";
import { MillStream } from "@/components/charts";
import { HoldoutPanel } from "@/components/holdout";
import { campaignHoldout } from "@/lib/campaigns/holdout";
import { heldOf } from "@/lib/campaigns/holdout-types";
import { clickMap } from "@/lib/campaigns/click-map";
import { AutoRefresh, ResendUnconfirmed, StatusControls } from "./report-controls";

const statusLabel: Record<CampaignStatus, [string, Tone]> = {
  draft: ["Draft", "grey"],
  scheduled: ["Scheduled", "wheat"],
  sending: ["Sending", "blue"],
  paused: ["Paused", "wheat"],
  sent: ["Sent", "leaf"],
  cancelled: ["Cancelled", "grey"],
  awaiting_approval: ["Waiting for approval", "wheat"],
};
const outcomeLabel: Record<Outcome, string> = { all: "Everyone", sent: "Delivered", opened: "Opened", clicked: "Clicked", bounced: "Bounced", failed: "Failed", skipped: "Skipped", unconfirmed: "Unconfirmed", queued: "Waiting" };
const rowLabel: Record<string, [string, Tone]> = {
  queued: ["Waiting", "grey"],
  sending: ["Sending", "blue"],
  handing: ["Sending", "blue"],
  sent: ["Delivered", "leaf"],
  failed: ["Failed", "stamp"],
  unconfirmed: ["Unconfirmed", "wheat"],
  skipped: ["Skipped", "grey"],
  bounced: ["Bounced", "wheat"],
  complained: ["Reported spam", "stamp"],
};

const int = (n: number) => n.toLocaleString("en-IE");
const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "–");
const dateTime = (d: Date | null) => (d ? d.toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const PAGE = 50;

export default async function CampaignReport({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ outcome?: string; page?: string }> }) {
  await requireUser("view");
  const { id } = await params;
  const sp = await searchParams;
  const c = await getCampaign(id).catch(() => null);
  if (!c) notFound();
  if (c.status === "draft") redirect(`/campaigns/${id}/edit`);

  if (c.status === "awaiting_approval") {
    const filter = c.filter == null ? null : parseFilter(c.filter);
    const [now, keys, html, words, topics] = await Promise.all([countCampaignRecipients(c), listKeys(), campaignHtml(c), campaignWords(c), listTopics()]);
    const rules = await sendingRules();
    const limited = rules.limitHours && !c.ignoreLimit && c.channel === "email" ? await countLimited(c, rules.limitHours) : 0;
    const other = blocksOfB(c);
    const otherHtml = other ? await campaignHtml({ ...c, blocks: other, previewText: c.abTest?.previewTextB || c.previewText }) : null;
    const personal = personalFields(words.subject, words.html);
    const isText = words.text !== null;
    const topic = c.topicId ? (topics.find((t) => t.id === c.topicId)?.name ?? null) : null;
    const values = await personalValues(c, personal.used.filter((f) => f !== "email"));
    const short = (v: string) => (v.length > 160 ? `${v.slice(0, 160)}…` : v);
    const asker = keys.find((k) => k.id === c.requestedByKeyId)?.name ?? "An agent";
    const held = heldOf(now, c.holdoutPercent);
    const people = `${int(now - held)} ${now - held === 1 ? "person" : "people"}`;
    const timePassed = !!c.requestedSendAt && c.requestedSendAt.getTime() <= Date.now();
    return (
      <>
        <Link href="/campaigns?status=approval" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
          <ArrowLeft size={15} /> Campaigns
        </Link>
        <h1 className="mb-6 flex flex-wrap items-center gap-3 font-display text-[26px] font-semibold leading-tight tracking-tight">
          {c.name} <Badge tone="wheat">Waiting for approval</Badge>
        </h1>
        <Panel className="mb-5">
          <p className="font-semibold">{asker} asks to send this campaign.</p>
          {c.requestNote && <p className="mt-1 text-[13.5px]">“{c.requestNote}”</p>}
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-xl bg-mist p-4 text-[13px]">
            {isText ? (
              <>
                <dt className="text-muted">Sent as</dt>
                <dd className="font-medium">{c.channel === "sms" ? "SMS" : "WhatsApp"}</dd>
                <dt className="text-muted">Message</dt>
                <dd className="whitespace-pre-wrap break-words font-medium">{words.text}</dd>
              </>
            ) : (
              <>
                <dt className="text-muted">Subject</dt>
                <dd className="font-medium">{c.subject}</dd>
                {c.abTest && (
                  <>
                    <dt className="text-muted">A/B test</dt>
                    <dd className="font-medium">
                      Subject B: {c.abTest.subjectB}
                      {other ? ". B also has its own content, shown below" : ""}
                      {c.abTest.previewTextB ? `. Preview text B: ${c.abTest.previewTextB}` : ""}. {c.abTest.testPercent}% get A or B; after {c.abTest.waitHours}{" "}
                      {c.abTest.waitHours === 1 ? "hour" : "hours"} everyone else gets the one with more {c.abTest.metric}.
                    </dd>
                  </>
                )}
              </>
            )}
            {c.coupon && (
              <>
                <dt className="text-muted">Discount code</dt>
                <dd className="font-medium">
                  {describeCoupon(c.coupon)}, once per customer.{" "}
                  {c.couponCode ? `The code ${c.couponCode} is in your shop.` : "Approving makes this code in your shop."}
                </dd>
              </>
            )}
            {topic && (
              <>
                <dt className="text-muted">Topic</dt>
                <dd className="font-medium">{topic}: people who said no to it are left out</dd>
              </>
            )}
            <dt className="text-muted">To</dt>
            <dd className="font-medium">
              {people} right now
              {c.requestedRecipients != null && c.requestedRecipients !== now ? `. ${int(now)} match now; it was ${int(c.requestedRecipients)} when the agent asked.` : ""}
            </dd>
            {c.holdoutPercent > 0 && (
              <>
                <dt className="text-muted">Held back</dt>
                <dd className="font-medium">
                  {int(held)} more, picked at random, get nothing, to measure what the campaign adds ({c.holdoutPercent}%)
                </dd>
              </>
            )}
            <dt className="text-muted">Who</dt>
            <dd className="font-medium">{c.resendOf ? `People who got “${(await getCampaign(c.resendOf))?.name ?? "a deleted campaign"}” and did not open it${c.filter ? `, and match: ${describeFilter(filter)}` : ""}` : describeFilter(filter)}</dd>
            <dt className="text-muted">When</dt>
            <dd className="font-medium">{c.requestedSendAt ? dateTime(c.requestedSendAt) : "As soon as you approve"}</dd>
            {c.sendTime !== "once" && (
              <>
                <dt className="text-muted">Time of day</dt>
                <dd className="font-medium">{describeSendTime(c.sendTime, c.sendHour)}, within a day of the start</dd>
              </>
            )}
            {!isText && rules.limitHours && (
              <>
                <dt className="text-muted">Message limit</dt>
                <dd className="font-medium">{c.ignoreLimit ? `Goes also to people who had another email within ${rules.limitHours} hours` : `Skips people who had another email within ${rules.limitHours} hours${limited ? `: right now that is ${int(limited)} of them` : ""}`}</dd>
              </>
            )}
            <dt className="text-muted">Asked</dt>
            <dd className="font-medium">{c.requestedAt ? dateTime(c.requestedAt) : "–"}</dd>
          </dl>
          {personal.used.length > 0 && (
            <div className="mt-3 rounded-xl border border-wheat bg-wheat-soft p-4 text-[13px]">
              <p className="font-semibold">This {isText ? "message" : "email"} uses personal fields: {personal.used.join(", ")}</p>
              <p className="mt-1">
                Each person gets the value from their own contact record, so the preview below (shown for a sample person, Alex) is not word for word what everyone gets. Here is
                what these fields hold for the people on this list. Agents cannot change them while this request waits or after you approve.
              </p>
              <ul className="mt-2 space-y-1.5">
                {values.map((v) => (
                  <li key={v.field}>
                    <span className="num font-semibold">{v.field}</span>: {int(v.different)} different {v.different === 1 ? "value" : "values"}
                    {v.empty > 0 ? `, empty for ${int(v.empty)}` : ""}
                    {v.common.length > 0 && <span className="block text-muted">Most common: {v.common.map((x) => `“${short(x.value)}” (${int(x.people)})`).join(", ")}</span>}
                    {v.longest.length > 0 && <span className="block break-words text-muted">Longest: {v.longest.map((x) => `“${short(x)}”`).join(", ")}</span>}
                  </li>
                ))}
              </ul>
              {personal.inLinks.length > 0 && (
                <p className="mt-1 font-semibold text-stamp">
                  A link address is built from {personal.inLinks.join(", ")}. Where that link leads differs for each person. Decline unless you know what these fields hold.
                </p>
              )}
            </div>
          )}
          {!isText && c.mode === "blocks" && isPersonal([...c.blocks, ...(other ?? [])]) && (
            <div className="mt-3 rounded-xl border border-wheat bg-wheat-soft p-4 text-[13px]">
              <p className="font-semibold">Parts of this email differ from person to person</p>
              <p className="mt-1">The preview shows every part, with examples from your shop.</p>
              <ul className="mt-2 list-disc space-y-1 pl-4">
                {[...describePersonal(c.blocks), ...(other ? describePersonal(other).map((x) => `Version B: ${x}`) : [])].map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="mt-3 text-[13px] text-muted">Nothing is sent and nothing can be changed until you decide. The people are fixed the moment you approve.</p>
          <div className="mt-4">
            <ApprovalButtons id={id} seen={{ requestedAt: c.requestedAt?.toISOString() ?? "", recipients: now }} people={people} later={c.requestedSendAt ? dateTime(c.requestedSendAt) : null} timePassed={timePassed} />
          </div>
        </Panel>
        {!isText && (
          <>
            <Panel>
              <div className="h-[640px]">
                <Preview mode={c.mode} blocks={c.blocks} html={c.html} previewText={c.previewText} styles={c.styles} subject={c.subject} exact={sampleHtml(html)} />
              </div>
            </Panel>
            {other && otherHtml && (
              <Panel className="mt-5" title="Version B">
                <div className="h-[640px]">
                  <Preview mode={c.mode} blocks={other} html="" previewText={c.abTest?.previewTextB || c.previewText} styles={c.styles} subject={c.abTest?.subjectB ?? ""} exact={sampleHtml(otherHtml)} />
                </div>
              </Panel>
            )}
            <Panel className="mt-5">
              <details className="text-[13px]">
                <summary className="cursor-pointer font-semibold">Plain text version</summary>
                <p className="mt-2 text-muted">Every email also carries this text-only copy. It shows all the words, including any that the design above hides.</p>
                <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-mist p-4 font-sans">{htmlToText(html)}{otherHtml ? `\n\nVersion B\n\n${htmlToText(otherHtml)}` : ""}</pre>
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
  const warmup = c.status === "sending" && !c.flowId && c.channel === "email" ? await warmupToday() : null;
  const live = c.status === "sending";
  // While a campaign goes out its numbers change by the second and say little.
  const email = c.channel === "email" && (!live || !!c.flowId);
  const steps = email && s.sent > 0 ? await funnel({ campaignId: id }) : null;
  const maps = email && s.sent > 0 && linksClicked.length > 0 ? await clickMaps(c, linksClicked.map((l) => l.url)) : [];
  const revenue = earned.get(id) ?? { orders: 0, revenueCents: 0 };
  const [label, tone] = statusLabel[c.status];
  const done = s.recipients - s.queued;
  const pages = Math.max(1, Math.ceil(recipients.total / PAGE));
  const href = (o: Outcome, p = 1) => `/campaigns/${id}?outcome=${o}${p > 1 ? `&page=${p}` : ""}`;

  return (
    <>
      {live && !c.flowId && <AutoRefresh />}
      <Link href={c.flowId ? `/flows/${c.flowId}` : "/campaigns"} className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> {c.flowId ? "The flow" : "Campaigns"}
      </Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-3 font-display text-[26px] font-semibold leading-tight tracking-tight">
            {c.name} <Badge tone={tone}>{label}</Badge>
          </h1>
          <p className="mt-1 text-muted">
            {c.subject || "No subject"}
            {c.status === "scheduled" && c.scheduledAt ? `. Goes out ${dateTime(c.scheduledAt)}.` : c.startedAt ? `. Started ${dateTime(c.startedAt)}${c.finishedAt ? `, finished ${dateTime(c.finishedAt)}` : ""}.` : ""}
          </p>
        </div>
        <StatusControls id={id} status={c.status} flow={!!c.flowId} again={c.status === "sent" && !c.flowId && c.channel === "email" && s.delivered > s.opened} />
      </div>

      {(live || c.status === "paused") && (
        <Panel className="mb-5">
          <div className="mb-2 flex items-baseline justify-between text-[13.5px]">
            <p className="font-semibold">{live ? (c.flowId ? "Part of a live flow. It goes to each person when they reach its step." : "Sending now") : "Paused. Nothing goes out until you resume."}</p>
            <p className="num text-muted">
              {int(done)} of {int(s.recipients)}
            </p>
          </div>
          <Meter value={s.recipients ? (done / s.recipients) * 100 : 0} tone={live ? "blue" : "wheat"} />
          {live && !c.flowId && c.sendTime !== "once" && <p className="mt-3 text-[13px] text-muted">{describeSendTime(c.sendTime, c.sendHour)}.{warmup ? "" : " Everyone has it within a day of the start."}</p>}
          {warmup && <p className="mt-3 text-[13px] text-muted">Warming up your sending address: up to {int(warmup.cap)} campaign emails today, {int(warmup.left)} left. The rest goes on after midnight.</p>}
          {!live && c.pauseReason && (
            <p role="alert" className="mt-3 text-[13px] text-stamp">
              {c.pauseReason} Check the mail provider in Settings, then resume.
            </p>
          )}
        </Panel>
      )}

      {c.status === "scheduled" ? (
        <Panel>
          <p className="text-muted">Nothing has been sent yet. Recipients are chosen when the campaign goes out, so anyone who subscribes before then is included.</p>
        </Panel>
      ) : (
        <>
          {s.unconfirmed > 0 && c.status !== "cancelled" && <ResendUnconfirmed id={id} count={s.unconfirmed} />}

          {ab && <AbPanel ab={ab} />}

          <Panel className="mb-5">
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 xl:grid-cols-7">
              <Stat label="Recipients" value={int(s.recipients)} note={s.skipped ? `${int(s.skipped)} skipped` : undefined} />
              <Stat label="Delivered" value={int(s.delivered)} note={`${pct(s.delivered, s.sent)} of sent`} />
              <Stat label="Opened" value={int(s.opened)} note={`${pct(s.opened, s.delivered)} of delivered`} />
              <Stat label="Clicked" value={int(s.clicked)} note={`${pct(s.clicked, s.delivered)} of delivered`} />
              <Stat label="Bounced" value={int(s.bounced)} note={pct(s.bounced, s.sent)} />
              <Stat label="Unsubscribed" value={int(s.unsubscribed)} note={pct(s.unsubscribed, s.delivered)} />
              <Stat label="Failed" value={int(s.failed)} note={s.failed ? "See the list below" : undefined} />
            </div>
            {(shop || revenue.orders > 0) && (
              <p className="mt-5 border-t border-line pt-3 text-[13.5px]">
                <span className="font-semibold">{money(revenue.revenueCents, shop?.currency ?? "EUR")}</span> from <span className="font-semibold">{revenue.orders === 1 ? "1 order" : `${int(revenue.orders)} orders`}</span>
                <span className="text-muted"> placed within 5 days after a click in this campaign.</span>
              </p>
            )}
            <p className="mt-5 border-t border-line pt-3 text-xs text-muted">Opens include automatic opens by some mail apps.</p>
          </Panel>

          {steps && (
            <Panel title={shop ? "From sent to ordered" : "From sent to clicked"} className="mb-5">
              <MillStream
                steps={[
                  { label: "Sent", value: steps.sent, display: int(steps.sent) },
                  { label: "Delivered", value: steps.delivered, display: int(steps.delivered) },
                  { label: "Opened", value: steps.opened, display: int(steps.opened) },
                  { label: "Clicked", value: steps.clicked, display: int(steps.clicked) },
                  ...(shop ? [{ label: "Ordered", value: steps.ordered, display: int(steps.ordered) }] : []),
                ]}
              />
              <p className="mt-3 text-xs text-muted">A click counts as an open here too, because some mail apps hide opens.</p>
            </Panel>
          )}

          {holdout && <HoldoutPanel r={holdout} what="campaign" className="mb-5" />}

          {maps.map((m) => (
            <Panel key={m.title} title={m.title} className="mb-5">
              <p className="mb-4 text-[13px] text-muted">Each label shows how many of the people who got this email clicked there. A link that stands in it twice shows the same number in both places. Links made for one person, such as their own products, have no label.</p>
              <Preview mode={c.mode} blocks={m.blocks} html="" previewText={c.previewText} styles={c.styles} subject={m.subject} exact={m.html} />
            </Panel>
          ))}

          <Panel title="Clicked links" className="mb-5" flush>
            {linksClicked.length === 0 ? (
              <p className="px-5 pb-5 pt-2 text-[13px] text-muted">This campaign has no links.</p>
            ) : (
              <table className="mt-2 w-full text-[13.5px]">
                <thead>
                  <tr className="border-y border-line bg-mist/50">
                    <th className={th}>Link</th>
                    <th className={`${th} text-right`}>People</th>
                    <th className={`${th} text-right`}>Clicks</th>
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

          <Panel title="Recipients" flush>
            <div className="flex flex-wrap gap-1 px-5 pb-3 pt-3" role="tablist" aria-label="Outcome">
              {OUTCOMES.map((o) => (
                <Link
                  key={o}
                  href={href(o)}
                  role="tab"
                  aria-selected={o === outcome}
                  scroll={false}
                  className={`rounded-lg px-2.5 py-1 text-[13px] font-medium ${o === outcome ? "bg-ink text-white" : "text-muted hover:bg-mist"}`}
                >
                  {outcomeLabel[o]}
                </Link>
              ))}
            </div>
            {recipients.rows.length === 0 ? (
              <p className="border-t border-line px-5 py-6 text-[13px] text-muted">Nobody here.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-[13.5px]">
                  <thead>
                    <tr className="border-y border-line bg-mist/50">
                      <th className={th}>Email</th>
                      <th className={th}>Outcome</th>
                      <th className={th}>Opened</th>
                      <th className={th}>Clicked</th>
                      <th className={th}>Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {recipients.rows.map((r) => {
                      const [rl, rt] = rowLabel[r.status] ?? [r.status, "grey" as Tone];
                      return (
                        <tr key={r.id}>
                          <td className={td}>
                            {r.contactId ? (
                              <Link href={`/audience/${r.contactId}`} className="font-medium hover:text-blue">
                                {r.email}
                              </Link>
                            ) : (
                              r.email
                            )}
                          </td>
                          <td className={td}><Badge tone={rt}>{rl}</Badge></td>
                          <td className={`${td} text-muted`}>{r.opened ? "Yes" : "–"}</td>
                          <td className={`${td} text-muted`}>{r.clicked ? "Yes" : "–"}</td>
                          <td className={`${td} max-w-[280px] truncate text-xs text-muted`} title={r.error ?? undefined}>
                            {r.status === "skipped" ? (r.error ?? "Unsubscribed or removed before sending") : r.status === "unconfirmed" ? "Sending was interrupted" : (r.error ?? "")}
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
                <span className="num">
                  Page {page} of {pages}, {int(recipients.total)} people
                </span>
                <span className="flex gap-2">
                  {page > 1 && <Link href={href(outcome, page - 1)} scroll={false} className="font-semibold text-blue hover:underline">Previous</Link>}
                  {page < pages && <Link href={href(outcome, page + 1)} scroll={false} className="font-semibold text-blue hover:underline">Next</Link>}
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
  const draw = async (of: typeof c, side: { delivered: number; people: Map<string, number> }) => sampleHtml(clickMap(await campaignHtml(of), side.people, side.delivered, tracked));
  if (!other) {
    // Two subjects, one content: everyone's clicks together.
    const people = new Map(urls.map((u) => [u, (by.a.people.get(u) ?? 0) + (by.b.people.get(u) ?? 0)]));
    return [{ title: "Click map", subject: c.subject, blocks: c.blocks, html: await draw(c, { delivered: by.a.delivered + by.b.delivered, people }) }];
  }
  return [
    { title: "Click map, version A", subject: c.subject, blocks: c.blocks, html: await draw(c, by.a) },
    { title: "Click map, version B", subject: c.abTest?.subjectB ?? "", blocks: other, html: await draw({ ...c, blocks: other }, by.b) },
  ];
}

function AbPanel({ ab }: { ab: NonNullable<Awaited<ReturnType<typeof abResults>>> }) {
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
        <td className="py-2 text-right">{ab.winner === v && <Badge tone="leaf">Winner</Badge>}</td>
      </tr>
    );
  };
  return (
    <Panel className="mb-5" title="A/B test">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th className="pb-2 pr-3 font-medium" />
            <th className="pb-2 pr-3 font-medium">Subject</th>
            <th className="pb-2 pr-3 text-right font-medium">Sent</th>
            <th className="pb-2 pr-3 text-right font-medium">{ab.metric === "clicks" ? "Clicked" : "Opened"}</th>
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
          ? `${ab.winner.toUpperCase()} won on ${ab.metric}. ${int(ab.rest.sent)} more ${ab.rest.sent === 1 ? "person" : "people"} got it.`
          : ab.decideAt ? `The rest get the version with more ${ab.metric} after ${dateTime(ab.decideAt)}. A tie goes to A.` : "The test group is still being sent. The wait begins with its last email."}
      </p>
    </Panel>
  );
}
