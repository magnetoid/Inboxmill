"use client";

import { useEffect, useState, useTransition } from "react";
import { field, quiet } from "@/app/(app)/forms/styles";
import type { Block } from "@/lib/email/blocks";
import { OWN_SOURCES } from "@/lib/email/sources";
import { stars } from "@/lib/reviews/types";
import { findBlogAction, productCategoriesAction, reviewsToShowAction, type ReviewChoice } from "../../actions";
import { useT } from "@/components/i18n";

const label = "block text-[13px] font-medium";
const inp = `${field} mt-1`;
const hint = "block text-xs font-normal text-muted";
type Of<K extends Block["type"]> = Extract<Block, { type: K }>;

/** The start of a web address: the same in every language. */
const WEB = "https://";
/** A moment as a date box wants it, in the time zone of whoever looks. */
const local = (iso: string | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function CountdownFields({ b, onChange }: { b: Of<"countdown">; onChange: (b: Block) => void }) {
  const t = useT();
  const [zone, setZone] = useState("");
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  return (
    <>
      <label className={label}>
        {t("Counts down to")}
        <select className={inp} value={b.ends} onChange={(e) => onChange({ ...b, ends: e.target.value as typeof b.ends })}>
          <option value="date">{t("A date and time")}</option>
          <option value="hours">{t("A number of hours after they get it")}</option>
          <option value="coupon">{t("The end of the discount code")}</option>
        </select>
      </label>
      {b.ends === "date" && (
        <label className={label}>
          {t("Ends on")}
          <input type="datetime-local" className={`${inp} num`} value={local(b.at)} onChange={(e) => onChange({ ...b, at: e.target.value ? new Date(e.target.value).toISOString() : undefined })} />
          {zone && <span className={hint}>{t("{zone} time", { zone })}</span>}
        </label>
      )}
      {b.ends === "hours" && (
        <label className={label}>
          {t("Hours")}
          <input type="number" min={1} max={720} className={`${inp} num`} value={b.hours} onChange={(e) => onChange({ ...b, hours: Math.min(720, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} />
          <span className={hint}>{t("Each person has this long, from the moment the email goes out to them.")}</span>
        </label>
      )}
      {b.ends === "coupon" && <p className="text-xs text-muted">{t("Set the discount code in the first step. With a code for each person, everyone has their own end.")}</p>}
      <p className="text-xs text-muted">{t("The picture is drawn when someone opens the email, so it shows the time left at that moment. Some mail apps keep a picture and show an older time.")}</p>
    </>
  );
}

export function CouponBlockFields({ b, onChange }: { b: Of<"coupon">; onChange: (b: Block) => void }) {
  const t = useT();
  return (
    <>
      <label className={label}>
        {t("Words above the code")}
        <input className={inp} value={b.text} maxLength={200} onChange={(e) => onChange({ ...b, text: e.target.value })} />
      </label>
      <p className="text-xs text-muted">{t("Shows the discount code from the first step, and when it ends. A flow's shared code has no end, so that line is left out.")}</p>
    </>
  );
}

export function PostsFields({ b, onChange }: { b: Of<"posts">; onChange: (b: Block) => void }) {
  const t = useT();
  const [address, setAddress] = useState(b.feed);
  const [said, setSaid] = useState<{ ok: string } | { error: string } | null>(null);
  const [pending, start] = useTransition();
  const find = () =>
    start(async () => {
      const r = await findBlogAction(address);
      if ("error" in r) return setSaid(r);
      setAddress(r.url);
      onChange({ ...b, feed: r.url });
      setSaid({ ok: r.newest });
    });
  return (
    <>
      <label className={label}>
        {t("Address of your blog")}
        <input
          className={inp}
          placeholder={WEB}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") find();
          }}
        />
        <span className={hint}>{t("The blog's own page, or its RSS feed.")}</span>
      </label>
      <button type="button" className={quiet} disabled={pending || !address.trim()} onClick={find}>
        {pending ? t("Looking") : t("Find the posts")}
      </button>
      {said && (
        <p role="status" className={`text-[13px] ${"error" in said ? "text-stamp" : "text-leaf"}`}>
          {"error" in said ? said.error : t("Found. The newest post: {title}", { title: said.ok })}
        </p>
      )}
      <label className={label}>
        {t("At most")}
        <select className={inp} value={b.max} onChange={(e) => onChange({ ...b, max: Number(e.target.value) })}>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={b.pictures} onChange={(e) => onChange({ ...b, pictures: e.target.checked })} className="h-4 w-4 accent-blue" />
        {t("Show pictures")}
      </label>
      <label className={label}>
        {t("Button label")}
        <input className={inp} value={b.label} maxLength={100} onChange={(e) => onChange({ ...b, label: e.target.value })} />
      </label>
      <p className="text-xs text-muted">{t("A draft shows the newest posts. When you send or schedule it, the posts you see then are the ones that go out.")}</p>
    </>
  );
}

const MOST_REVIEWS = 6;
/** Which published reviews the email shows. */
export function ReviewsFields({ b, onChange }: { b: Of<"reviews">; onChange: (b: Block) => void }) {
  const t = useT();
  const [list, setList] = useState<ReviewChoice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const chosen = b.reviews.join(" ");
  useEffect(() => {
    let stale = false;
    reviewsToShowAction(chosen ? chosen.split(" ") : []).then((l) => !stale && setList(l), () => !stale && setFailed(true));
    return () => {
      stale = true;
    };
    // Read once: the boxes do not move while the owner ticks them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id]);
  // One that was turned down, changed or deleted since it was chosen.
  const gone = list ? b.reviews.filter((id) => !list.some((r) => r.id === id)) : [];
  return (
    <>
      {failed ? (
        <p role="alert" className="text-[13px] text-stamp">{t("The reviews could not be read. Reload the page.")}</p>
      ) : !list ? (
        <p className="text-xs text-muted">{t("Loading")}</p>
      ) : list.length === 0 ? (
        <p className="text-xs text-muted">{t("No published reviews yet. Publish one under Reviews, and it can be shown here.")}</p>
      ) : (
        <fieldset>
          <legend className="text-[13px] font-medium">{t("Choose up to {n}", { n: MOST_REVIEWS })}</legend>
          <ul className="mt-1 max-h-72 divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {list.map((r) => {
              const on = b.reviews.includes(r.id);
              return (
                <li key={r.id}>
                  <label className="flex cursor-pointer items-start gap-2 px-3 py-2 hover:bg-mist/50">
                    <input type="checkbox" checked={on} disabled={!on && b.reviews.length >= MOST_REVIEWS} onChange={() => onChange({ ...b, reviews: on ? b.reviews.filter((x) => x !== r.id) : [...b.reviews, r.id] })} className="mt-1 h-4 w-4 accent-blue" />
                    <span className="min-w-0 text-xs">
                      <span className="block truncate font-medium"><span aria-hidden className="text-[#b57a00]">{stars(r.rating)}</span><span className="sr-only">{t("{n} of 5 stars", { n: r.rating })}</span> {r.product}</span>
                      <span className="line-clamp-2 text-muted">{r.words || t("No text")}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      {gone.length > 0 && (
        <p className="text-[13px] text-stamp">
          {t("{n, plural, one {# chosen review is} other {# chosen reviews are}} no longer published, so the email leaves them out.", { n: gone.length })}{" "}
          <button type="button" className="font-medium underline" onClick={() => onChange({ ...b, reviews: b.reviews.filter((id) => !gone.includes(id)) })}>{t("Take them out")}</button>
        </p>
      )}
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={b.pictures} onChange={(e) => onChange({ ...b, pictures: e.target.checked })} className="h-4 w-4 accent-blue" />
        {t("Show pictures")}
      </label>
    </>
  );
}

/** Which products a block may pick from. */
export function OnlyFields({ b, onChange }: { b: Of<"products">; onChange: (b: Block) => void }) {
  const t = useT();
  const [categories, setCategories] = useState<string[]>([]);
  useEffect(() => {
    let stale = false;
    productCategoriesAction().then((c) => !stale && setCategories(c), () => {});
    return () => {
      stale = true;
    };
  }, []);
  if (OWN_SOURCES.includes(b.source)) return null;
  const o = b.only ?? {};
  const put = (p: typeof o) => {
    const next = Object.fromEntries(Object.entries({ ...o, ...p }).filter(([, v]) => v !== undefined && v !== ""));
    onChange({ ...b, only: Object.keys(next).length ? next : undefined });
  };
  const price = (v: string) => (v === "" || !(Number(v) >= 0) ? undefined : Number(v));
  return (
    <fieldset className="space-y-3 rounded-xl border border-line p-3">
      <legend className="px-1 text-[13px] font-medium">{t("Only these products")}</legend>
      <label className={label}>
        {t("Category")}
        <select className={inp} value={o.category ?? ""} onChange={(e) => put({ category: e.target.value || undefined })}>
          <option value="">{t("All")}</option>
          {[...new Set([...(o.category ? [o.category] : []), ...categories])].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className={label}>
          {t("Price from")}
          <input type="number" min={0} step="any" className={`${inp} num`} value={o.min ?? ""} onChange={(e) => put({ min: price(e.target.value) })} />
        </label>
        <label className={label}>
          {t("Price up to")}
          <input type="number" min={0} step="any" className={`${inp} num`} value={o.max ?? ""} onChange={(e) => put({ max: price(e.target.value) })} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={!!o.sale} onChange={(e) => put({ sale: e.target.checked || undefined })} className="h-4 w-4 accent-blue" />
        {t("Only what went down in price")}
      </label>
      <p className="text-xs text-muted">{t("Sold-out products are always left out.")}</p>
    </fieldset>
  );
}
