import type { Metadata } from "next";
import { cookies } from "next/headers";
import { I18nProvider } from "@/components/i18n";
import { getBrand } from "@/lib/email/brand";
import { hubPage, type HubOrder, type Wish } from "@/lib/hub/page";
import { COOKIE, hiddenEmail, signedIn } from "@/lib/hub/session";
import { getHubSettings } from "@/lib/hub/settings";
import { customerCatalog, customerT } from "@/lib/i18n/server";
import type { T } from "@/lib/i18n/translate";
import { removeWishAction, saveTopicsAction, signOutAction } from "./actions";
import { SignIn } from "./sign-in";

export async function generateMetadata(): Promise<Metadata> {
  const t = await customerT();
  return { title: { absolute: t("Your page") }, robots: { index: false }, referrer: "same-origin" };
}

/* eslint-disable @next/next/no-img-element */
const Picture = ({ src, className }: { src: string | null | undefined; className: string }) => (src ? <img src={src} alt="" loading="lazy" className={`${className} shrink-0 rounded-lg bg-mist object-cover`} /> : <span aria-hidden className={`${className} shrink-0 rounded-lg bg-mist`} />);

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="rounded-2xl bg-surface p-5 shadow-sm sm:p-6">
      <h2 id={`${id}-title`} className="font-display text-xl font-semibold">
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}
const link = "font-medium text-blue hover:underline";

function Order({ o, t }: { o: HubOrder; t: T }) {
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-semibold">{t("Order {number}", { number: o.number })}</h3>
        {o.says && <span className="rounded-full bg-mist px-2.5 py-0.5 text-[13px] font-medium">{t(o.says)}</span>}
      </div>
      <p className="num text-sm text-muted">
        {o.date} · {o.total}
        {o.refund && <> · {t("{amount} given back", { amount: o.refund })}</>}
      </p>
      <ul className="mt-3 space-y-2">
        {o.lines.map((l, i) => (
          <li key={i} className="flex items-center gap-3 text-[15px]">
            <Picture src={l.image} className="h-11 w-11" />
            <span className="min-w-0 flex-1">
              {l.url ? <a href={l.url} className="hover:underline">{l.name}</a> : l.name}
              {l.quantity > 1 && <span className="num text-muted"> × {l.quantity}</span>}
            </span>
            <span className="num text-sm text-muted">{l.price}</span>
          </li>
        ))}
      </ul>
      {(o.trackingUrl || o.trackingNumber || o.reviewUrl) && (
        <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {o.trackingUrl ? <a href={o.trackingUrl} rel="noreferrer" className={link}>{t("Follow the parcel")}</a> : o.trackingNumber && <span className="num text-muted">{[o.carrier, o.trackingNumber].filter(Boolean).join(" ")}</span>}
          {o.reviewUrl && <a href={o.reviewUrl} className={link}>{t("Write a review")}</a>}
        </p>
      )}
    </li>
  );
}

function Wished({ w, t }: { w: Wish; t: T }) {
  return (
    <li className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
      <Picture src={w.image} className="h-16 w-16" />
      <div className="min-w-0 flex-1">
        {w.url ? <a href={w.url} className="font-medium hover:underline">{w.name}</a> : <span className="font-medium">{w.name}</span>}
        <p className="num text-sm text-muted">
          {w.was && (
            <>
              <span className="sr-only">{t("Before:")} </span>
              <s>{w.was}</s>{" "}
            </>
          )}
          <span className={w.was ? "font-semibold text-leaf" : ""}>{w.price}</span>
          {w.soldOut && `${w.price && " · "}${t("Sold out")}`}
        </p>
      </div>
      <form action={removeWishAction}>
        <input type="hidden" name="product" value={w.id} />
        <button aria-label={t("Take {product} off the list", { product: w.name })} className="rounded-lg px-3 py-2 text-sm text-muted hover:bg-mist hover:text-ink">
          {t("Take off")}
        </button>
      </form>
    </li>
  );
}

/** A customer's own page, in the customer language. Opening it changes nothing. */
export default async function AccountPage({ searchParams }: { searchParams: Promise<{ old?: string; saved?: string }> }) {
  const [t, brand, { on }, { old, saved }] = await Promise.all([customerT(), getBrand(), getHubSettings(), searchParams]);
  const person = on ? await signedIn((await cookies()).get(COOKIE)?.value) : null;
  const logo = brand.logo && <img src={brand.logo} alt="" className="mx-auto mb-6 h-12 max-w-full object-contain" />;
  if (!person)
    return (
      <main lang={t.locale} className="grid min-h-full place-items-center bg-mist p-6">
        <div className="w-full max-w-md">
          {logo}
          <div className="rounded-2xl bg-surface p-8 text-center shadow-sm">
            {on ? (
              <>
                <h1 className="font-display text-2xl font-semibold">{t("See your orders and wish list")}</h1>
                <p className="mt-2 mb-6 text-muted">{old ? t("That link is no longer valid. Type your email address and we send you a code instead.") : t("No password needed. Type your email address and we send you a code.")}</p>
                <I18nProvider locale={t.locale} catalog={customerCatalog(t.locale)}>
                  <SignIn />
                </I18nProvider>
              </>
            ) : (
              <h1 className="font-semibold">{t("This page is not available.")}</h1>
            )}
          </div>
        </div>
      </main>
    );
  const page = await hubPage(person, t.locale);
  const sure = person.level === "code";
  return (
    <main lang={t.locale} className="min-h-full bg-mist px-4 py-10">
      <div className="mx-auto w-full max-w-2xl space-y-5">
        <header className="text-center">
          {logo}
          <h1 className="font-display text-3xl font-semibold">{sure && person.firstName ? t("Hello, {name}", { name: person.firstName }) : t("Your page")}</h1>
          <form action={signOutAction} className="mt-2 text-sm text-muted">
            {sure ? person.email : hiddenEmail(person.email)} ·{" "}
            <button className={link}>{t("Sign out of this page")}</button>
          </form>
        </header>

        <Section id="orders" title={t("Your orders")}>
          {!page.orders ? (
            <>
              <p className="mb-4 text-muted">{t("To keep your orders private, we first send a code to your email address.")}</p>
              <div className="max-w-sm">
                <I18nProvider locale={t.locale} catalog={customerCatalog(t.locale)}>
                  <SignIn known={hiddenEmail(person.email)} />
                </I18nProvider>
              </div>
            </>
          ) : page.orders.length ? (
            <ul className="divide-y divide-line">
              {page.orders.map((o) => (
                <Order key={o.id} o={o} t={t} />
              ))}
            </ul>
          ) : (
            <p className="text-muted">{t("No orders yet.")}</p>
          )}
        </Section>

        <Section id="wishes" title={t("Your wish list")}>
          {page.wishes.length ? (
            <ul className="divide-y divide-line">
              {page.wishes.map((w) => (
                <Wished key={w.id} w={w} t={t} />
              ))}
            </ul>
          ) : (
            <p className="text-muted">{t("Nothing here yet. Press the heart next to a product in the shop and it waits for you here.")}</p>
          )}
        </Section>

        {!!page.viewed?.length && (
          <Section id="viewed" title={t("You looked at")}>
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {page.viewed.map((p) => (
                <li key={p.id}>
                  <a href={p.url} className="block text-sm hover:underline">
                    <Picture src={p.image} className="mb-2 block aspect-square w-full" />
                    {p.name}
                  </a>
                  <span className="num text-sm text-muted">{p.price}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {(!page.subscribed || page.topics.length > 0) && (
          <Section id="emails" title={t("Emails from us")}>
            {page.subscribed ? (
              <form action={saveTopicsAction} className="space-y-3">
                {saved && <p role="status" className="rounded-lg bg-leaf-soft px-3 py-2 text-sm text-leaf">{t("Saved. You get only what is ticked.")}</p>}
                {page.topics.map((c) => (
                  <label key={c.id} className="flex items-start gap-3 rounded-xl border border-line p-3">
                    <input type="checkbox" name="topic" value={c.id} defaultChecked={c.wanted} className="mt-1 accent-blue" />
                    <span>
                      <span className="block font-medium">{c.name}</span>
                      {c.description && <span className="block text-sm text-muted">{c.description}</span>}
                    </span>
                  </label>
                ))}
                <button className="inline-flex h-10 items-center justify-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90">{t("Save my choices")}</button>
              </form>
            ) : (
              <p className="text-muted">{t("You do not get our newsletter. Messages about your orders still reach you.")}</p>
            )}
          </Section>
        )}
      </div>
    </main>
  );
}
