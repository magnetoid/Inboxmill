import type { Metadata } from "next";
import { I18nProvider } from "@/components/i18n";
import { getBrand } from "@/lib/email/brand";
import { formatFor } from "@/lib/format";
import { customerCatalog, customerT } from "@/lib/i18n/server";
import { money } from "@/lib/money";
import { readReviewLink } from "@/lib/reviews/link";
import { photosOf, reviewable } from "@/lib/reviews/service";
import { getReviewSettings } from "@/lib/reviews/settings";
import { thankFor } from "@/lib/reviews/thanks";
import { getShop } from "@/lib/shop/connection";
import { Reviews, type Thanked } from "./form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await customerT();
  return { title: { absolute: t("How do you like it?") }, robots: { index: false }, referrer: "no-referrer" };
}

/** Where someone reviews what they ordered. Opening it changes nothing. */
export default async function ReviewPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ p?: string; stars?: string }> }) {
  const { token } = await params;
  const q = await searchParams;
  const t = await customerT();
  const link = readReviewLink(token);
  const order = link && (await reviewable(link.orderId, link.contactId));
  if (!order?.items.length)
    return (
      <main lang={t.locale} className="grid min-h-full place-items-center bg-mist p-6">
        <div className="w-full max-w-md rounded-2xl bg-surface p-8 text-center shadow-sm">
          <p className="font-semibold">{order ? t("The products of this order can no longer be reviewed.") : t("This link is no longer valid.")}</p>
        </div>
      </main>
    );
  const [brand, { thanks }, pictures] = await Promise.all([getBrand(), getReviewSettings(), photosOf(order.items.map((i) => ({ id: i.product, photos: i.mine?.photos ?? [] })))]);
  const got = order.items.some((i) => i.mine) ? await thankFor(order.orderId) : null;
  const thanked: Thanked | null = got && { code: got.code, until: formatFor(t.locale).date(got.expiresAt, { day: "numeric", month: "long", year: "numeric" }) };
  const off = thanks && !thanked ? (thanks.type === "percent" ? formatFor(t.locale).number(thanks.amount / 100, { style: "percent", maximumFractionDigits: 2 }) : money(thanks.amount * 100, (await getShop())?.currency ?? "EUR", t.locale)) : null;
  const clicked = Math.round(Number(q.stars));
  return (
    <main lang={t.locale} className="min-h-full bg-mist px-4 py-10">
      <div className="mx-auto w-full max-w-xl">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {brand.logo && <img src={brand.logo} alt="" className="mx-auto mb-6 h-12 max-w-full object-contain" />}
        <h1 className="text-center font-display text-3xl font-semibold">{t("How do you like it?")}</h1>
        <p className="mx-auto mt-2 max-w-md text-center text-muted">{t("Order {number}. Your words help other people choose.", { number: order.number })}</p>
        {off && <p className="mx-auto mt-4 max-w-md rounded-xl bg-wheat-soft px-4 py-3 text-center text-sm">{t("As a thank-you you get {amount} off your next order, however many stars you give.", { amount: off })}</p>}
        <I18nProvider locale={t.locale} catalog={customerCatalog(t.locale)}>
          <Reviews
            token={token}
            name={order.name}
            thanked={thanked}
            open={q.p ?? ""}
            stars={clicked >= 1 && clicked <= 5 ? clicked : 0}
            items={order.items.map((i) => ({ product: i.product, name: i.name, image: i.image, mine: i.mine && { ...i.mine, pictures: i.mine.photos.length === pictures.get(i.product)?.length ? i.mine.photos.map((id, n) => ({ id, url: pictures.get(i.product)![n] })) : [] } }))}
          />
        </I18nProvider>
      </div>
    </main>
  );
}
