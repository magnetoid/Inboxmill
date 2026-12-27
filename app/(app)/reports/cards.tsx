// The cards of Reports. Each reads its own numbers, so one slow card holds up no other.
import Link from "next/link";
import { cache, type ReactNode } from "react";
import { Download as DownloadIcon } from "lucide-react";
import { Panel, Stat, td, th } from "@/components/ui";
import { Legend, LineChart, MillStream } from "@/components/charts";
import { GrowthBars } from "@/components/dashboard-charts";
import { deliveryByProvider, type MailService, type Warning } from "@/lib/campaigns/delivery";
import type { Format } from "@/lib/format";
import { growth } from "@/lib/home";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { predictionCounts } from "@/lib/predictions/compute";
import { cohorts, report } from "@/lib/reports";
import { cardText, type CardId, type Download } from "@/lib/reports/cards";
import { boughtTogether, customerValue, firstPurchases, flowSales, formSales, productSales, sales, WINDOWS, type Part } from "@/lib/reports/sales";
import { getShop } from "@/lib/shop/connection";
import { money } from "@/lib/shop/stats";
import { socialReport } from "@/lib/social/metrics";
import { platformLabel } from "@/lib/social/platforms";
import { zernioConnection } from "@/lib/social/zernio";
import { tracking } from "@/lib/tracking";

type Days = 30 | 90;
type Props = { days: Days };
const helpers = (f: Format) => ({
  int: (n: number) => f.number(n),
  pct: (part: number, whole: number) => (whole ? f.percent(part / whole) : "–"),
});

const MAIL_SERVICE: Record<MailService, string> = { gmail: "Gmail", outlook: "Outlook", yahoo: "Yahoo", apple: "iCloud", other: m("Others") };
const WARNING: Record<Warning, string> = {
  complaints: m("{service}: more than 1 in 1,000 people reported your emails as spam. Write only to people who asked for it, and leave out those who stopped reading."),
  bounces: m("{service}: more than 2 in 100 addresses do not exist or refused the email. Clean your list before the next campaign."),
  opens: m("{service}: people open less than half as often as elsewhere. Your emails may land in the spam folder there."),
};


const readReport = cache((days: Days) => report(days));
const readShop = cache(getShop);
const tools = async () => {
  const [t, f] = await Promise.all([getT(), getFormat()]);
  const shortDay = (iso: string) => f.dateWith(`${iso}T00:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" });
  return { t, f, shortDay, ...helpers(f) };
};

/** A card's corner: its legend, if it has one, and its table as a file. */
async function Aside({ card, days, children }: { card: Download; days: Days; children?: ReactNode }) {
  const t = await getT();
  const name = t("Download “{title}” as CSV", { title: t(cardText(card, !!(await readShop())).title) });
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
      {children}
      <a href={`/api/export/reports/${card}?days=${days}`} download aria-label={name} title={name} className="-my-1 grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist hover:text-ink">
        <DownloadIcon size={15} aria-hidden="true" />
      </a>
    </div>
  );
}
const Note = ({ children }: { children: ReactNode }) => <p className="border-t border-line px-5 py-3.5 text-[13px] text-muted">{children}</p>;
const Nothing = ({ children }: { children: ReactNode }) => <p className="px-5 py-5 text-[13.5px] text-muted">{children}</p>;

/** Columns of words and numbers. The first column names the row. */
function Table({ label, head, rows }: { label: string; head: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return (
    <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-[13.5px]">
        <thead>
          <tr className="border-b border-line">
            {head.map((h, i) => (
              <th key={h} scope="col" className={i ? `${th} text-right` : th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => (i ? <td key={i} className={`${td} num whitespace-nowrap text-right`}>{c}</td> : <th key={i} scope="row" className={`${td} text-left font-medium`}>{c}</th>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

async function SalesCard({ days }: Props) {
  const { t, f, pct } = await tools();
  const [s, rules] = await Promise.all([sales(days), tracking()]);
  if (!s.shop)
    return (
      <Panel title={t("Where sales come from")}>
        <p className="text-[13.5px] text-muted">
          {t.rich("Connect your shop in <a>Settings</a> to see what your emails sell.", {
            a: (c) => (
              <Link href="/settings#shop" className="underline">
                {c}
              </Link>
            ),
          })}
        </p>
      </Panel>
    );
  const cash = (p: Part) => money(p.revenueCents, s.currency, f.locale);
  const parts = [
    { name: t("Campaigns"), color: "#2347e6", p: s.campaigns },
    { name: t("Flows"), color: "#e9a93a", p: s.flows },
    { name: t("Not from an email"), color: "#9aa6ba", p: s.rest },
  ];
  return (
    <Panel title={t("Where sales come from")} aside={<Aside card="sales" days={days} />}>
      <div className="mb-5 grid grid-cols-2 gap-5 lg:grid-cols-4">
        <Stat label={t("All sales")} value={cash(s.all)} note={t("{n, plural, one {# order} other {# orders}}", { n: s.all.orders })} />
        <Stat label={t("From your emails")} value={money(s.campaigns.revenueCents + s.flows.revenueCents, s.currency, f.locale)} note={t("{pct} of all sales", { pct: pct(s.campaigns.revenueCents + s.flows.revenueCents, s.all.revenueCents) })} />
        <Stat label={t("New customers")} value={cash(s.fresh)} note={t("{n, plural, one {# order} other {# orders}}", { n: s.fresh.orders })} />
        <Stat label={t("Returning customers")} value={cash(s.returning)} note={t("{n, plural, one {# order} other {# orders}}", { n: s.returning.orders })} />
      </div>
      {s.all.revenueCents > 0 && (
        <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
          {parts.map((x) => x.p.revenueCents > 0 && <span key={x.name} style={{ background: x.color, flexGrow: x.p.revenueCents, flexBasis: 0, minWidth: 4 }} />)}
        </div>
      )}
      <dl className="mt-4 grid gap-x-8 gap-y-2 text-[13.5px] sm:grid-cols-3">
        {parts.map((x) => (
          <div key={x.name} className="flex items-baseline gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: x.color }} aria-hidden="true" />
            <dt className="text-muted">{x.name}</dt>
            <dd className="num ml-auto font-medium">{cash(x.p)}</dd>
            <dd className="num w-14 text-right text-muted">{pct(x.p.revenueCents, s.all.revenueCents)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-[13px] text-muted">
        {t("An order counts when it was placed within {days, plural, one {# day} other {# days}} after a click in one of your emails.", { days: rules.clickDays })} {t("Clicks in SMS and WhatsApp messages are not measured, so what they sell is under “Not from an email”.")}
      </p>
    </Panel>
  );
}

async function EmailCard({ days }: Props) {
  const { t, int, pct, shortDay } = await tools();
  const r = await readReport(days);
  const last = r.daily.length - 1;
  const labels = [0, 0.25, 0.5, 0.75, 1].map((x) => shortDay(r.daily[Math.round(x * last)].day));
  return (
    <Panel title={t("Email")} aside={<Aside card="email" days={days}><Legend items={[{ name: t("Sent"), color: "#9aa6ba" }, { name: t("Opened"), color: "#2347e6" }, { name: t("Clicked"), color: "#1f8a5b" }]} /></Aside>}>
      <div className="mb-5 grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label={t("Sent")} value={int(r.sent)} />
        <Stat label={t("Opened")} value={int(r.opened)} note={t("{pct} of delivered", { pct: pct(r.opened, r.delivered) })} />
        <Stat label={t("Clicked")} value={int(r.clicked)} note={t("{pct} of delivered", { pct: pct(r.clicked, r.delivered) })} />
        <Stat label={t("Bounced")} value={int(r.bounced)} note={t("{pct} of sent", { pct: pct(r.bounced, r.sent) })} />
        <Stat label={t("Unsubscribed")} value={int(r.unsubscribed)} />
        <Stat label={t("New subscribers")} value={int(r.newSubscribers)} />
      </div>
      {r.sent > 0 ? (
        <LineChart
          height={180}
          series={[
            { name: t("Sent"), color: "#9aa6ba", values: r.daily.map((d) => d.sent) },
            { name: t("Opened"), color: "#2347e6", values: r.daily.map((d) => d.opened), fill: true },
            { name: t("Clicked"), color: "#1f8a5b", values: r.daily.map((d) => d.clicked) },
          ]}
          labels={labels}
        />
      ) : (
        <p className="text-[13.5px] text-muted">{t("Nothing was sent in this period.")}</p>
      )}
    </Panel>
  );
}

async function FunnelCard({ days }: Props) {
  const { t, int } = await tools();
  const [r, shop] = await Promise.all([readReport(days), readShop()]);
  if (!r.funnel.sent) return null;
  return (
    <Panel title={shop ? t("From sent to ordered") : t("From sent to clicked")}>
      <MillStream
        steps={[
          { label: t("Sent"), value: r.funnel.sent, display: int(r.funnel.sent) },
          { label: t("Delivered"), value: r.funnel.delivered, display: int(r.funnel.delivered) },
          { label: t("Opened"), value: r.funnel.opened, display: int(r.funnel.opened) },
          { label: t("Clicked"), value: r.funnel.clicked, display: int(r.funnel.clicked) },
          ...(shop ? [{ label: t("Ordered"), value: r.funnel.ordered, display: int(r.funnel.ordered) }] : []),
        ]}
      />
      <p className="mt-3 text-[13px] text-muted">{t("The emails that went out in these {days} days, and what happened to them since. A click counts as an open too, because some mail apps hide opens.", { days })}</p>
    </Panel>
  );
}

async function FlowsCard({ days }: Props) {
  const { t, f, int, pct } = await tools();
  const [rows, shop] = await Promise.all([flowSales(days), readShop()]);
  return (
    <Panel title={shop ? t("Sales by flow") : t("Flows")} aside={<Aside card="flows" days={days} />} flush>
      {rows.length ? (
        <Table
          label={t("Sales by flow")}
          head={[t("Flow"), t("Sent"), t("Clicked"), ...(shop ? [t("Orders"), t("Sales")] : [])]}
          rows={rows.slice(0, 10).map((x) => ({
            key: x.id,
            cells: [<Link key="a" href={`/flows/${x.id}`} className="hover:underline">{x.name}</Link>, int(x.sent), pct(x.clicked, x.sent), ...(shop ? [int(x.orders), money(x.revenueCents, shop.currency, f.locale)] : [])],
          }))}
        />
      ) : (
        <Nothing>{t("No flow sent an email in this period.")}</Nothing>
      )}
    </Panel>
  );
}

async function ProductsCard({ days }: Props) {
  const { t, f, int, pct } = await tools();
  const shop = await readShop();
  if (!shop) return null;
  const rows = await productSales(days, 15);
  return (
    <Panel title={t("What sells")} aside={<Aside card="products" days={days} />} flush>
      {rows.length ? (
        <>
          <Table
            label={t("What sells")}
            head={[t("Product"), t("Pieces"), t("Orders"), t("Sales"), t("Bought again")]}
            rows={rows.map((x) => ({
              key: x.product,
              cells: [x.name, int(x.pieces), int(x.orders), x.revenueCents === null ? "–" : money(x.revenueCents, shop.currency, f.locale), <span key="a" title={t("{n} of {total}", { n: int(x.again), total: int(x.buyers) })}>{pct(x.again, x.buyers)}</span>],
            }))}
          />
          <Note>{t("“Bought again”: of everyone who bought it in the last year, the share who have it in two orders or more. “–” under Sales: the shop did not say what it cost in every order.")}</Note>
        </>
      ) : (
        <Nothing>{t("Nothing was sold in this period.")}</Nothing>
      )}
    </Panel>
  );
}

async function TogetherCard({ days }: Props) {
  const { t, int } = await tools();
  if (!(await readShop())) return null;
  const rows = await boughtTogether(10);
  return (
    <Panel title={t("Bought by the same people")} aside={<Aside card="together" days={days} />} flush>
      {rows.length ? (
        <>
          <Table label={t("Bought by the same people")} head={[t("Products"), t("People")]} rows={rows.map((x) => ({ key: `${x.one} ${x.other}`, cells: [t("{one} and {other}", x), int(x.people)] }))} />
          <Note>{t("Counted each night from a year of orders. A good pair for an offer, or for an email a while after the first one was bought.")}</Note>
        </>
      ) : (
        <Nothing>{t("No two products were bought by the same people yet. Counted each night.")}</Nothing>
      )}
    </Panel>
  );
}

async function FirstCard({ days }: Props) {
  const { t, f, int, pct } = await tools();
  const shop = await readShop();
  if (!shop) return null;
  const r = await firstPurchases(15);
  const cash = (n: number) => money(n, shop.currency, f.locale);
  return (
    <Panel title={t("What a first purchase leads to")} aside={<Aside card="first" days={days} />} flush>
      {r.products.length ? (
        <>
          <Table
            label={t("What a first purchase leads to")}
            head={[t("In the first order"), t("People"), t("Ordered again"), t("Spent in 90 days")]}
            rows={r.products.map((x) => ({ key: x.product, cells: [x.name, int(x.people), pct(x.again, x.people), <span key="a" className={x.averageCents > r.averageCents ? "font-semibold text-leaf" : ""}>{cash(x.averageCents)}</span>] }))}
          />
          <Note>{t("For each person, in the 90 days from their first order. All customers together: {money}. Green is above that. Only people who have had the whole 90 days, and products at least three people began with.", { money: cash(r.averageCents) })}</Note>
        </>
      ) : (
        <Nothing>{t("This needs a few customers whose first order is at least 90 days old.")}</Nothing>
      )}
    </Panel>
  );
}

async function FormsCard({ days }: Props) {
  const { t, f, int } = await tools();
  const [rows, shop] = await Promise.all([formSales(days), readShop()]);
  return (
    <Panel title={shop ? t("Sales by form") : t("Signups by form")} aside={<Aside card="forms" days={days} />} flush>
      {rows.length ? (
        <>
          <Table
            label={t("Sales by form")}
            head={[t("Form"), t("Signups"), ...(shop ? [t("Orders"), t("Sales")] : [])]}
            rows={rows.slice(0, 10).map((x) => ({ key: x.id, cells: [<Link key="a" href={`/forms/${x.id}`} className="hover:underline">{x.name}</Link>, int(x.signups), ...(shop ? [int(x.orders), money(x.revenueCents, shop.currency, f.locale)] : [])] }))}
          />
          {shop && <Note>{t("Orders in this period by everyone who ever signed up through the form, after they did. Someone who used two forms counts for both.")}</Note>}
        </>
      ) : (
        <Nothing>{t("Nobody signed up through a form in this period.")}</Nothing>
      )}
    </Panel>
  );
}

async function ValueCard({ days }: Props) {
  const { t, f, int } = await tools();
  if (!(await readShop())) return null;
  const v = await customerValue();
  if (!v.people) return null;
  const cash = (n: number) => money(n, v.currency, f.locale);
  return (
    <Panel title={t("What a customer is worth")} aside={<Aside card="value" days={days} />} flush>
      <div className="grid grid-cols-2 gap-5 p-5 sm:grid-cols-4">
        <Stat label={t("Spent so far, on average")} value={cash(v.averageCents)} />
        <Stat label={t("Orders each")} value={f.number(v.ordersEach, { maximumFractionDigits: 1 })} />
        <Stat label={t("An order comes to")} value={cash(v.orderCents)} />
        <Stat label={t("Customers")} value={int(v.people)} />
      </div>
      {v.quarters.length > 0 && (
        <>
          <Table
            label={t("What a customer is worth, by quarter")}
            head={[t("First order in"), t("New customers"), t("First order"), ...WINDOWS.map((d) => t("{n} days", { n: d }))]}
            rows={v.quarters.map((q) => ({ key: q.quarter, cells: [t("Q{q} {year}", { q: q.quarter.slice(-1), year: q.quarter.slice(0, 4) }), int(q.people), cash(q.firstCents), ...q.after.map((n) => (n === null ? <span className="text-muted">–</span> : cash(n)))] }))}
          />
          <Note>{t("What one new customer spent on average from their first order on, that order included. “–”: not everyone from that quarter has been a customer that long yet.")}</Note>
        </>
      )}
    </Panel>
  );
}

async function GrowthCard({ days }: Props) {
  const { t, shortDay } = await tools();
  const weeks = await growth(12);
  return (
    <Panel title={t("Audience growth")} aside={<Aside card="growth" days={days}><Legend items={[{ name: t("Joined"), color: "#2347e6" }, { name: t("Left the list"), color: "#d3887c" }]} /></Aside>}>
      {weeks.some((w) => w.joined || w.left) ? (
        <GrowthBars weeks={weeks.map((w) => ({ ...w, week: shortDay(w.week) }))} />
      ) : (
        <p className="text-[13px] text-muted">{t("Nobody joined or left in the last 12 weeks.")}</p>
      )}
      <p className="mt-3 text-xs text-muted">{t("Per week, the last 12 weeks. “Left the list” means unsubscribed, bounced or marked as spam.")}</p>
    </Panel>
  );
}

async function DeliveryCard({ days }: Props) {
  const { t, f, int, pct } = await tools();
  const delivery = await deliveryByProvider(days);
  if (!delivery.length) return null;
  return (
    <Panel title={t("How mail services treat your emails")} aside={<Aside card="delivery" days={days} />} flush>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-[13.5px]">
          <thead>
            <tr className="border-b border-line">
              <th className={th}>{t("Mail service")}</th>
              <th className={`${th} text-right`}>{t("Sent")}</th>
              <th className={`${th} text-right`}>{t("Opened")}</th>
              <th className={`${th} text-right`}>{t("Clicked")}</th>
              <th className={`${th} text-right`}>{t("Bounced")}</th>
              <th className={`${th} text-right`}>{t("Reported spam")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {delivery.map((d) => {
              const arrived = d.sent - d.bounced;
              const loud = (w: Warning) => (d.warnings.includes(w) ? "font-semibold text-stamp" : "");
              return (
                <tr key={d.provider}>
                  <th scope="row" className={`${td} text-left font-medium`}>{t(MAIL_SERVICE[d.provider])}</th>
                  <td className={`${td} num text-right`}>{int(d.sent)}</td>
                  <td className={`${td} num text-right ${loud("opens")}`}>{pct(d.opened, arrived)}</td>
                  <td className={`${td} num text-right`}>{pct(d.clicked, arrived)}</td>
                  <td className={`${td} num text-right ${loud("bounces")}`}>{pct(d.bounced, d.sent)}</td>
                  <td className={`${td} num text-right ${loud("complaints")}`}>{d.sent ? f.percent(d.complained / d.sent, 2) : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="space-y-2 border-t border-line px-5 py-4 text-[13px]">
        {delivery.flatMap((d) => d.warnings.map((w) => (
          <p key={`${d.provider}-${w}`} className="rounded-xl bg-wheat-soft px-3 py-2">{t(WARNING[w], { service: t(MAIL_SERVICE[d.provider]) })}</p>
        )))}
        <p className="text-muted">{t("Told apart by the address. Company addresses that run on Google or Microsoft are under Others. A click counts as an open too.")}</p>
      </div>
    </Panel>
  );
}

async function TextsCard({ days }: Props) {
  const { t, int } = await tools();
  const r = await readReport(days);
  return (
    <Panel title={t("Other channels")}>
      <div className="grid grid-cols-3 gap-5">
        <Stat label="SMS" value={int(r.texts.sms)} />
        <Stat label="WhatsApp" value={int(r.texts.whatsapp)} />
        <Stat label={t("Browser notifications")} value={int(r.texts.push)} />
      </div>
      <p className="mt-4 text-[13px] text-muted">{t("Messages sent by your flows and campaigns.")}</p>
    </Panel>
  );
}

async function RiskCard() {
  const { t, int } = await tools();
  const risk = await predictionCounts();
  if (!(risk.low + risk.medium + risk.high)) return null;
  return (
    <Panel title={t("Customers at risk")}>
      <div className="grid grid-cols-3 gap-5">
        <Stat label={t("Ordering as usual")} value={int(risk.low)} />
        <Stat label={t("Later than usual")} value={int(risk.medium)} />
        <Stat label={t("Probably lost")} value={int(risk.high)} note={t("three times later than usual, or more")} />
      </div>
      <p className="mt-4 text-[13px] text-muted">
        {t.rich("Worked out from each customer's order history. In <a>Audience</a>, filter on risk to write to one of these groups.", {
          a: (c) => (
            <Link href="/audience" className="underline">
              {c}
            </Link>
          ),
        })}
      </p>
    </Panel>
  );
}

async function SocialCard({ days }: Props) {
  const { t, int } = await tools();
  const [social, zernio] = await Promise.all([socialReport(days), zernioConnection()]);
  if (!zernio && !social.posts) return null;
  return (
    <Panel title={t("Social")} aside={<Aside card="social" days={days} />}>
      <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
        <Stat label={t("Posts on channels")} value={int(social.posts)} />
        <Stat label={t("Views")} value={int(social.views)} />
        <Stat label={t("Reactions and comments")} value={int(social.engagement)} />
        <Stat label={t("Clicks")} value={int(social.clicks)} />
      </div>
      {typeof zernio?.state.metricsOff === "string" && <p className="mt-4 text-[13px] text-muted">{t(zernio.state.metricsOff)}</p>}
      {social.channels.length > 0 && (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-[13.5px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>{t("Channel")}</th>
                <th className={`${th} text-right`}>{t("Followers")}</th>
                <th className={`${th} text-right`}>{t("Gained")}</th>
                <th className={`${th} text-right`}>{t("Posts")}</th>
                <th className={`${th} text-right`}>{t("Views")}</th>
                <th className={`${th} text-right`}>{t("Reactions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {social.channels.map((c) => (
                <tr key={c.id}>
                  <td className={td}>{platformLabel(c.platform)}: {c.name}</td>
                  <td className={`${td} num text-right`}>{c.followers === null ? "–" : int(c.followers)}</td>
                  <td className={`${td} num text-right`}>{c.gained === null ? "–" : int(c.gained)}</td>
                  <td className={`${td} num text-right`}>{int(c.posts)}</td>
                  <td className={`${td} num text-right`}>{int(c.views)}</td>
                  <td className={`${td} num text-right`}>{int(c.engagement)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

async function BestCard({ days }: Props) {
  const { t, f, int, pct } = await tools();
  const r = await readReport(days);
  return (
    <Panel title={t("What worked best")} aside={<Aside card="best" days={days} />} flush>
      {r.top.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[13.5px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>{t("Email")}</th>
                <th className={`${th} text-right`}>{t("Sent")}</th>
                <th className={`${th} text-right`}>{t("Opened")}</th>
                <th className={`${th} text-right`}>{t("Clicked")}</th>
                <th className={`${th} text-right`}>{t("Orders")}</th>
                <th className={`${th} text-right`}>{t("Revenue")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {r.top.map((c) => (
                <tr key={c.id}>
                  <td className={td}>
                    <Link href={`/campaigns/${c.id}`} className="font-medium hover:underline">
                      {c.name}
                    </Link>
                    {c.flow && <span className="ml-2 text-xs text-muted">{t("in a flow")}</span>}
                  </td>
                  <td className={`${td} num text-right`}>{int(c.sent)}</td>
                  <td className={`${td} num text-right`}>{pct(c.opened, c.sent)}</td>
                  <td className={`${td} num text-right`}>{pct(c.clicked, c.sent)}</td>
                  <td className={`${td} num text-right`}>{int(c.orders)}</td>
                  <td className={`${td} num text-right`}>{money(c.revenueCents, r.currency, f.locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-5 py-6 text-[13.5px] text-muted">{t("No emails went out in this period. Send a campaign or turn on a flow to see it here.")}</p>
      )}
    </Panel>
  );
}

/** New customers by month, and the share of them who ordered in each month after. The darker, the more came back. */
async function CohortsCard({ days }: Props) {
  if (!(await readShop())) return null;
  const months = await cohorts();
  if (!months.length) return null;
  const { t, f, int, pct } = await tools();
  const monthName = (month: string) => f.dateWith(`${month}-01T00:00:00Z`, { month: "short", year: "numeric", timeZone: "UTC" });
  const most = Math.max(0, ...months.flatMap((c) => c.later.map((n) => n / c.buyers)));
  const columns = Math.max(0, ...months.map((c) => c.later.length));
  return (
    <Panel title={t("Do new customers come back?")} aside={<Aside card="cohorts" days={days} />} flush>
      <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label={t("New customers by month")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-y border-line bg-mist/50">
              <th scope="col" className={th}>{t("First order in")}</th>
              <th scope="col" className={`${th} text-right`}>{t("New customers")}</th>
              <th scope="col" className={`${th} text-right`}>{t("Came back")}</th>
              {Array.from({ length: columns }, (_, i) => (
                <th key={i} scope="col" className="whitespace-nowrap px-2 py-2.5 text-center text-xs font-medium text-muted">
                  {t.rich("<sr>Ordered in month </sr>+{n}", { n: i + 1, sr: (c) => <span className="sr-only">{c}</span> })}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {months.map((c) => (
              <tr key={c.month}>
                <th scope="row" className={`${td} whitespace-nowrap text-left font-medium`}>{monthName(c.month)}</th>
                <td className={`${td} num text-right`}>{int(c.buyers)}</td>
                <td className={`${td} num text-right font-semibold`}>{pct(c.again, c.buyers)}</td>
                {Array.from({ length: columns }, (_, i) => {
                  const n = c.later[i];
                  if (n === undefined) return <td key={i} />;
                  const strength = most ? n / c.buyers / most : 0;
                  return (
                    <td key={i} title={t("{n} of {total}", { n: int(n), total: int(c.buyers) })} className="num px-2 py-3 text-center" style={{ background: n ? `rgb(35 71 230 / ${(0.08 + strength * 0.77).toFixed(2)})` : undefined, color: strength > 0.55 ? "#fff" : undefined }}>
                      {n ? f.percent(n / c.buyers, 0) : <span className="text-muted">{f.percent(0, 0)}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-5 py-4 text-[13px] text-muted">{t("“+1” is the month after the first order. “Came back” is everyone who ordered a second time, at any moment since. The current month is not over yet. A first order is the first one in the orders Inboxmill has from your shop.")}</p>
    </Panel>
  );
}

export const CARD_VIEW: Record<CardId, (p: Props) => Promise<ReactNode>> = {
  sales: SalesCard,
  email: EmailCard,
  funnel: FunnelCard,
  flows: FlowsCard,
  best: BestCard,
  products: ProductsCard,
  together: TogetherCard,
  first: FirstCard,
  forms: FormsCard,
  growth: GrowthCard,
  value: ValueCard,
  cohorts: CohortsCard,
  risk: RiskCard,
  delivery: DeliveryCard,
  texts: TextsCard,
  social: SocialCard,
};
