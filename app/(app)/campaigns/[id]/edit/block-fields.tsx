"use client";

import { useEffect, useState, useTransition } from "react";
import { field, quiet } from "@/app/(app)/forms/styles";
import type { Block } from "@/lib/email/blocks";
import { OWN_SOURCES } from "@/lib/email/sources";
import { stars } from "@/lib/reviews/types";
import { findBlogAction, productCategoriesAction, reviewsToShowAction, type ReviewChoice } from "../../actions";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { usePageForms } from "./page-context";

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

/** What the names of the contact fields with answers start with. */
const KEPT_AS = "survey_";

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

export function SurveyFields({ b, onChange }: { b: Of<"survey">; onChange: (b: Block) => void }) {
  const t = useT();
  const set = (i: number, v: string) => onChange({ ...b, options: b.options.map((o, j) => (j === i ? v : o)) });
  return (
    <>
      <label className={label}>
        {t("The question")}
        <textarea rows={2} maxLength={200} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" value={b.question} onChange={(e) => onChange({ ...b, question: e.target.value })} />
      </label>
      <label className={label}>
        {t("Answers")}
        <select className={inp} value={b.kind} onChange={(e) => onChange({ ...b, kind: e.target.value as typeof b.kind, ...(e.target.value === "choice" && b.options.length < 2 ? { options: [t("Yes"), t("No")] } : {}) })}>
          <option value="nps">{t("0 to 10")}</option>
          <option value="stars">{t("1 to 5 stars")}</option>
          <option value="choice">{t("Words of your own")}</option>
        </select>
      </label>
      {b.kind === "choice" && (
        <fieldset className="space-y-1.5">
          <legend className="sr-only">{t("Answers")}</legend>
          {b.options.map((o, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <input aria-label={t("Answer {n}", { n: i + 1 })} maxLength={60} className={field} value={o} onChange={(e) => set(i, e.target.value)} />
              <button type="button" disabled={b.options.length <= 2} aria-label={t("Remove answer {n}", { n: i + 1 })} className="px-1 text-muted hover:text-stamp disabled:opacity-30" onClick={() => onChange({ ...b, options: b.options.filter((_, j) => j !== i) })}>
                ×
              </button>
            </div>
          ))}
          {b.options.length < 5 && (
            <button type="button" className={quiet} onClick={() => onChange({ ...b, options: [...b.options, ""] })}>
              {t("Add an answer")}
            </button>
          )}
        </fieldset>
      )}
      <label className={label}>
        {t("Kept on the contact as")}
        <span className="mt-1 flex items-center gap-1 font-normal text-muted">
          <code>{KEPT_AS}</code>
          <input maxLength={30} className={field} value={b.field ?? ""} onChange={(e) => onChange({ ...b, field: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") || undefined })} />
        </span>
        <span className={hint}>{t("So filters and emails can use the answer. Leave empty to keep it only in the report.")}</span>
      </label>
      <p className="text-xs text-muted">{t("One click answers. The page it opens thanks them and asks for a few words.")}</p>
    </>
  );
}

const FORM_STATUS: Record<string, string> = { draft: m("Draft"), live: m("Live"), paused: m("Paused") };
export function PageFormFields({ b, onChange }: { b: Of<"form">; onChange: (b: Block) => void }) {
  const t = useT();
  const forms = usePageForms() ?? [];
  return (
    <label className={label}>
      {t("Form")}
      <select className={inp} value={b.form} onChange={(e) => onChange({ ...b, form: e.target.value })}>
        <option value="">{t("Choose a form")}</option>
        {forms.map((x) => (
          <option key={x.id} value={x.id}>
            {t("{name} ({status})", { name: x.name, status: t(FORM_STATUS[x.status] ?? x.status) })}
          </option>
        ))}
      </select>
      <span className={hint}>{forms.length ? t("Forms that stand on the page itself. The form must be live before the page can be.") : t("Make a form of the kind “Embedded” under Forms first.")}</span>
    </label>
  );
}
