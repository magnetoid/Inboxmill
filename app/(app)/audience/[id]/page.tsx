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

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const c = await getContact(id);
  if (!c) notFound();
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
  const [activity, bought, inFlows, browsers, expect] = await Promise.all([contactActivity(c.id, 30), contactOrders(c.id, 20), contactFlows(c.id), contactBrowsers(c.id), getPrediction(c.id)]);
  const riskWords = { low: "Low", medium: "Medium", high: "High" } as const;
  const dayOf = (d: Date) => d.toLocaleDateString("en-IE", { day: "numeric", month: "short", year: "numeric" });
  const flowState = (f: { status: string; reason: string | null; heldOut: boolean }) => (f.heldOut ? "Held back, to measure what the flow adds" : f.status === "done" ? "Finished" : f.status === "left" ? `Left early${f.reason ? `: ${f.reason}` : ""}` : "In it now");
  const orderState: Record<string, string> = { processing: "Processing", completed: "Completed", refunded: "Refunded", cancelled: "Cancelled", failed: "Failed", pending: "Not paid yet", "on-hold": "On hold" };
  const what: Record<string, string> = { page_view: "Viewed a page", product_view: "Viewed a product", form_view: "Saw a form", form_submit: "Signed up through a form", add_to_cart: "Put something in the cart", checkout: "Opened the checkout", remove_from_cart: "Took something out of the cart" };
  const when = (d: Date) => d.toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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
        <ArrowLeft size={15} /> Audience
      </Link>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="font-display text-[26px] font-semibold tracking-tight">{name || c.email}</h1>
        <StatusBadge status={c.status} />
      </div>
      <Panel>
        <ContactEditor
          contact={{ id: c.id, email: c.email, firstName: c.firstName ?? "", lastName: c.lastName ?? "", tags: c.tags, status: c.status, fields: c.fields }}
        />
      </Panel>
      {c.status === "pending" && <p className="mt-3 text-[13px] text-muted">This person signed up on your site and has not pressed the button in the confirmation email yet. They get no campaigns until they do.</p>}
      <Panel title="Other channels" className="mt-5" flush>
        <ContactChannels contact={{ id: c.id, phone: c.phone, sms: c.smsConsentAt?.toISOString() ?? null, whatsapp: c.whatsappConsentAt?.toISOString() ?? null, browsers }} />
      </Panel>
      {inFlows.length > 0 && (
        <Panel title="Flows" className="mt-5" flush>
          <ul className="mt-2 divide-y divide-line">
            {inFlows.map((f) => (
              <li key={f.flowId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px]">
                <span className="min-w-0">
                  <Link href={`/flows/${f.flowId}`} className="font-medium hover:text-blue">
                    {f.name}
                  </Link>
                  <span className="text-muted"> · {flowState(f)}</span>
                </span>
                <span className="num shrink-0 text-xs text-muted">Entered {when(f.enteredAt)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {expect && (
        <Panel title="What we expect" aside={<span className="text-xs text-muted">{expect.group ? `${GROUP_LABEL[expect.group]}. ` : ""}From {expect.orders === 1 ? "1 order" : `${expect.orders} orders`}</span>} className="mt-5">
          <dl className="grid gap-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted">Next order</dt>
              <dd className="font-display text-lg font-semibold">{expect.nextOrderAt.getTime() < Date.now() ? `Overdue since ${dayOf(expect.nextOrderAt)}` : `Around ${dayOf(expect.nextOrderAt)}`}</dd>
              <dd className="text-xs text-muted">Orders about every {Math.round(expect.gapDays)} days</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Risk of losing them</dt>
              <dd className={`font-display text-lg font-semibold ${expect.risk === "high" ? "text-stamp" : expect.risk === "low" ? "text-leaf" : ""}`}>{riskWords[expect.risk]}</dd>
              <dd className="text-xs text-muted">Last order {dayOf(expect.lastOrderAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Expected spend, next 12 months</dt>
              <dd className="num font-display text-lg font-semibold">{money(expect.expectedCents, expect.currency)}</dd>
              <dd className="text-xs text-muted">Average order {money(expect.avgOrderCents, expect.currency)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted">
            {expect.orders === 1
              ? "With one order to go on, these numbers come from how your typical customer behaves. They get more personal with every order."
              : "Worked out from this person's own orders and the usual time between orders in your shop. A rough guide, not a promise."}
          </p>
        </Panel>
      )}
      {bought.orders.length > 0 && (
        <Panel title="Orders" aside={<span className="text-xs text-muted">{bought.count === 1 ? "1 order" : `${bought.count} orders`}, {money(bought.spentCents, bought.currency)} spent</span>} className="mt-5" flush>
          <ul className="mt-2 divide-y divide-line">
            {bought.orders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px]">
                <span className="min-w-0">
                  <span className="font-medium">Order {o.number}</span>
                  <span className={(COUNTED as readonly string[]).includes(o.status) ? "text-muted" : "text-stamp"}> · {orderState[o.status] ?? o.status}</span>
                  <span className="block truncate text-xs text-muted">{o.items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name)).join(", ")}</span>
                </span>
                <span className="num shrink-0 text-right">
                  {money(o.totalCents, o.currency)}
                  <span className="block text-xs text-muted">{o.placedAt.toLocaleDateString("en-IE", { day: "numeric", month: "short", year: "numeric" })}</span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {activity.length > 0 && (
        <Panel title="On your site" className="mt-5" flush>
          <ul className="mt-2 divide-y divide-line">
            {activity.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px]">
                <span className="min-w-0">
                  <span className="font-medium">{what[a.kind]}</span>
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
        Added {c.createdAt.toLocaleDateString("en-IE", { day: "numeric", month: "long", year: "numeric" })}
        {c.source ? `. ${c.source}.` : ""}
      </p>
    </div>
  );
}
