import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Panel } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { requireUser } from "@/lib/session";
import { getContact } from "@/lib/contacts/service";
import { contactActivity } from "@/lib/site/events";
import { contactOrders, money } from "@/lib/shop/stats";
import { COUNTED } from "@/lib/shop/link";
import { ContactEditor } from "./contact-editor";
import { ContactChannels } from "./channels";
import { contactFlows } from "@/lib/flows/service";
import { contactBrowsers } from "@/lib/channels/push";
import { GROUP_LABEL } from "@/lib/predictions/groups";
import { getPrediction } from "@/lib/predictions/compute";
import { contactWishes } from "@/lib/hub/wishlist";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { titledBy } from "@/lib/page-title";

export const generateMetadata = titledBy(m("Contact"), async (id) => {
  const c = await getContact(id);
  return c && ([c.firstName, c.lastName].filter(Boolean).join(" ") || c.email);
});

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const t = await getT();
  const f = await getFormat();
  const cash = (cents: number, currency: string) => money(cents, currency, f.locale);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const c = await getContact(id);
  if (!c) notFound();
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
  const [wished, activity, bought, inFlows, browsers, expect] = await Promise.all([contactWishes(c.id), contactActivity(c.id, 30), contactOrders(c.id, 20), contactFlows(c.id), contactBrowsers(c.id), getPrediction(c.id)]);
  const riskWords = { low: m("Low"), medium: m("Medium"), high: m("High") } as const;
  const dayOf = (d: Date) => f.date(d);
  const flowState = (x: { status: string; reason: string | null; heldOut: boolean }) =>
    x.heldOut
      ? t("Held back, to measure what the flow adds")
      : x.status === "done"
        ? t("Finished")
        : x.status === "left"
          ? x.reason
            ? t("Left early: {reason}", { reason: t(x.reason) })
            : t("Left early")
          : t("In it now");
  const orderState: Record<string, string> = { processing: m("Processing"), completed: m("Completed"), refunded: m("Refunded"), cancelled: m("Cancelled"), failed: m("Failed"), pending: m("Not paid yet"), "on-hold": m("On hold") };
  const what: Record<string, string> = { page_view: m("Viewed a page"), product_view: m("Viewed a product"), form_view: m("Saw a form"), form_submit: m("Signed up through a form"), add_to_cart: m("Put something in the cart"), checkout: m("Opened the checkout"), remove_from_cart: m("Took something out of the cart") };
  const when = (d: Date) => f.dateTime(d);
  const path = (u: string) => {
    try {
      const x = new URL(u);
      return x.host + (x.pathname === "/" ? "" : x.pathname);
    } catch {
      return u;
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/audience" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> {t("Audience")}
      </Link>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="font-display text-[26px] font-semibold tracking-tight">{name || c.email}</h1>
        <StatusBadge status={c.customerOnly ? "customer" : c.status} />
      </div>
      <Panel>
        <ContactEditor
          contact={{ id: c.id, email: c.email, firstName: c.firstName ?? "", lastName: c.lastName ?? "", tags: c.tags, status: c.status, customerOnly: c.customerOnly, fields: c.fields }}
        />
      </Panel>
      {c.quietAt && <p className="mt-3 text-[13px] text-muted">{t("Stopped reading your emails, so campaigns leave them out. Any open, click, order or visit changes that.")}</p>}
      {c.status === "pending" && <p className="mt-3 text-[13px] text-muted">{t("This person signed up on your site and has not pressed the button in the confirmation email yet. They get no campaigns until they do.")}</p>}
      <Panel title={t("Other channels")} className="mt-5" flush>
        <ContactChannels contact={{ id: c.id, phone: c.phone, sms: c.smsConsentAt?.toISOString() ?? null, whatsapp: c.whatsappConsentAt?.toISOString() ?? null, browsers }} />
      </Panel>
      {inFlows.length > 0 && (
        <Panel title={t("Flows")} className="mt-5" flush>
          <ul className="mt-2 divide-y divide-line">
            {inFlows.map((fl) => (
              <li key={fl.flowId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px]">
                <span className="min-w-0">
                  <Link href={`/flows/${fl.flowId}`} className="font-medium hover:text-blue">
                    {fl.name}
                  </Link>
                  <span className="text-muted"> · {flowState(fl)}</span>
                </span>
                <span className="num shrink-0 text-xs text-muted">{t("Entered {when}", { when: when(fl.enteredAt) })}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {expect && (
        <Panel
          title={t("What we expect")}
          aside={
            <span className="text-xs text-muted">
              {expect.group ? `${t(GROUP_LABEL[expect.group])}. ` : ""}
              {t("From {n, plural, one {1 order} other {{count} orders}}", { n: expect.orders, count: String(expect.orders) })}
            </span>
          }
          className="mt-5"
        >
          <dl className="grid gap-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted">{t("Next order")}</dt>
              <dd className="font-display text-lg font-semibold">{expect.nextOrderAt.getTime() < Date.now() ? t("Overdue since {day}", { day: dayOf(expect.nextOrderAt) }) : t("Around {day}", { day: dayOf(expect.nextOrderAt) })}</dd>
              <dd className="text-xs text-muted">{t("Orders about every {n, plural, one {{count} day} other {{count} days}}", { n: Math.round(expect.gapDays), count: String(Math.round(expect.gapDays)) })}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">{t("Risk of losing them")}</dt>
              <dd className={`font-display text-lg font-semibold ${expect.risk === "high" ? "text-stamp" : expect.risk === "low" ? "text-leaf" : ""}`}>{t(riskWords[expect.risk])}</dd>
              <dd className="text-xs text-muted">{t("Last order {day}", { day: dayOf(expect.lastOrderAt) })}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">{t("Expected spend, next 12 months")}</dt>
              <dd className="num font-display text-lg font-semibold">{cash(expect.expectedCents, expect.currency)}</dd>
              <dd className="text-xs text-muted">{t("Average order {amount}", { amount: cash(expect.avgOrderCents, expect.currency) })}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted">
            {expect.orders === 1
              ? t("With one order to go on, these numbers come from how your typical customer behaves. They get more personal with every order.")
              : t("Worked out from this person's own orders and the usual time between orders in your shop. A rough guide, not a promise.")}
          </p>
        </Panel>
      )}
      {wished.length > 0 && (
        <Panel title={t("Wish list")} aside={<span className="text-xs text-muted">{t("{n, plural, one {# product} other {# products}}", { n: wished.length })}</span>} className="mt-5" flush>
          <ul className="mt-2 divide-y divide-line">
            {wished.map((w) => (
              <li key={w.externalId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px]">
                {w.url ? <a href={w.url} target="_blank" rel="noreferrer" className="min-w-0 font-medium hover:text-blue">{w.name}</a> : <span className="min-w-0 font-medium">{w.name}</span>}
                <span className="num shrink-0 text-xs text-muted">{t("Added {when}", { when: when(w.addedAt) })}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {bought.orders.length > 0 && (
        <Panel
          title={t("Orders")}
          aside={<span className="text-xs text-muted">{t("{n, plural, one {1 order} other {{count} orders}}, {amount} spent", { n: bought.count, count: String(bought.count), amount: cash(bought.spentCents, bought.currency) })}</span>}
          className="mt-5"
          flush
        >
          <ul className="mt-2 divide-y divide-line">
            {bought.orders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px]">
                <span className="min-w-0">
                  <span className="font-medium">{t("Order {number}", { number: o.number })}</span>
                  <span className={(COUNTED as readonly string[]).includes(o.status) ? "text-muted" : "text-stamp"}> · {orderState[o.status] ? t(orderState[o.status]) : o.status}</span>
                  <span className="block truncate text-xs text-muted">{o.items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name)).join(", ")}</span>
                </span>
                <span className="num shrink-0 text-right">
                  {cash(o.totalCents, o.currency)}
                  <span className="block text-xs text-muted">{f.date(o.placedAt)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {activity.length > 0 && (
        <Panel title={t("On your site")} className="mt-5" flush>
          <ul className="mt-2 divide-y divide-line">
            {activity.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px]">
                <span className="min-w-0">
                  <span className="font-medium">{what[a.kind] ? t(what[a.kind]) : a.kind}</span>
                  {a.kind === "product_view" && a.product?.name ? <span>: {a.product.name}</span> : null}
                  {a.kind !== "form_submit" && <span className="block truncate text-xs text-muted">{a.title ? `${a.title}, ` : ""}{path(a.url)}</span>}
                </span>
                <span className="num shrink-0 text-xs text-muted">{when(a.at)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <p className="mt-3 text-xs text-muted">
        {t("Added {day}", { day: f.dateWith(c.createdAt, { day: "numeric", month: "long", year: "numeric" }) })}
        {c.source ? `. ${c.source}.` : ""}
      </p>
      {c.engagement !== null && <p className="mt-1 text-xs text-muted">{t("Engagement score {score} of 100, from emails read, visits and orders in the last 90 days.", { score: String(c.engagement) })}</p>}
    </div>
  );
}
