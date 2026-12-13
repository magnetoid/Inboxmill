"use client";

import { useState } from "react";
import { Code2, Settings2 } from "lucide-react";
import { useConfirm } from "@/components/confirm";
import { useT } from "@/components/i18n";
import { SEND_ONLY, useCan } from "@/components/role";
import { REPLY_MAX, type ReviewSettings, type ReviewStatus } from "@/lib/reviews/types";
import { CopyBox, Dialog } from "../forms/forms-client";
import { field, primary, quiet } from "../forms/styles";
import { useRun } from "../social/run";
import { answerAction, approveAnswerAction, decideAction, declineAnswerAction, deleteReviewAction, saveReviewSettingsAction } from "./actions";

export function ReviewActions({ id, product, status, reply, written }: { id: string; product: string; status: ReviewStatus; reply: string; written: string }) {
  const t = useT();
  const ask = useConfirm();
  const may = useCan("send");
  const { run, pending, line } = useRun();
  const [text, setText] = useState<string | null>(null);
  if (!may) return <p className="mt-3 text-[13px] text-muted">{t(SEND_ONLY)}</p>;
  const remove = async () => {
    if (await ask(t("Delete this review of {product}, with its pictures? This cannot be undone.", { product }), t("Delete"))) run(() => deleteReviewAction(id));
  };
  return (
    <div className="mt-4">
      {text === null ? (
        <div className="flex flex-wrap gap-2">
          {status !== "published" && <button type="button" className={primary} disabled={pending} onClick={() => run(() => decideAction(id, "published", written))}>{t("Publish")}</button>}
          {status !== "rejected" && <button type="button" className={quiet} disabled={pending} onClick={() => run(() => decideAction(id, "rejected", written))}>{status === "published" ? t("Take down") : t("Turn down")}</button>}
          <button type="button" className={quiet} disabled={pending} onClick={() => setText(reply)}>{reply ? t("Change the answer") : t("Answer")}</button>
          <button type="button" className={quiet} disabled={pending} onClick={remove}>{t("Delete")}</button>
        </div>
      ) : (
        <form
          className="max-w-2xl"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => answerAction(id, text), () => setText(null));
          }}
        >
          <label className="block text-[13px] font-medium">
            {t("Your answer")}
            <textarea autoFocus rows={3} maxLength={REPLY_MAX} value={text} onChange={(e) => setText(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
            <span className="block text-xs font-normal text-muted">{t("Shown under the review, for everyone to read. Leave it empty to take an answer away.")}</span>
          </label>
          <div className="mt-2 flex gap-2">
            <button className={primary} disabled={pending || (!text.trim() && !reply)}>{pending ? t("Saving") : t("Save answer")}</button>
            <button type="button" className={quiet} disabled={pending} onClick={() => setText(null)}>{t("Cancel")}</button>
          </div>
        </form>
      )}
      {line}
    </div>
  );
}

/** An answer an agent suggests. */
export function Suggested({ id, text, seenHash }: { id: string; text: string; seenHash: string }) {
  const t = useT();
  const may = useCan("send");
  const { run, pending, line } = useRun();
  return (
    <div className="mt-3 max-w-2xl rounded-xl border border-wheat bg-wheat-soft px-4 py-3 text-[13.5px]">
      <p className="text-xs font-semibold">{t("Answer suggested by an agent")}</p>
      <p className="mt-1 whitespace-pre-wrap break-words">{text}</p>
      {may && (
        <div className="mt-3 flex gap-2">
          <button type="button" className={primary} disabled={pending} onClick={() => run(() => approveAnswerAction(id, seenHash))}>{t("Approve answer")}</button>
          <button type="button" className={`${quiet} bg-surface`} disabled={pending} onClick={() => run(() => declineAnswerAction(id))}>{t("Decline")}</button>
        </div>
      )}
      {line}
    </div>
  );
}

const STARS_PLACE = "<div data-inboxmill-stars></div>";
const LIST_PLACE = "<div data-inboxmill-reviews></div>";
export function OnSiteButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={quiet} onClick={() => setOpen(true)}><Code2 size={15} /> {t("Show on your site")}</button>
      {open && (
        <Dialog label={t("Show on your site")} title={t("Show reviews on your site")} onClose={() => setOpen(false)} wide>
          <p className="text-[13px] text-muted">{t("Put these two places in the template of your product page. The site script, which you find under Forms, fills them with the published reviews of that product. Without any they stay empty.")}</p>
          <CopyBox label={t("Stars, for example under the product name")} text={STARS_PLACE} />
          <CopyBox label={t("The reviews themselves")} text={LIST_PLACE} />
          <p className="text-[13px] text-muted">{t.rich("If your page does not say which product it shows, add its SKU: <c>data-product=\"SKU\"</c>.", { c: (c) => <code className="num text-xs text-ink">{c}</code> })}</p>
          <p className="text-[13px] text-muted">{t("Google gets the stars in its own format too, unless your page already has a rating of its own.")}</p>
        </Dialog>
      )}
    </>
  );
}

export function SettingsButton({ value, currency, codes }: { value: ReviewSettings; currency: string | null; /** The shop can make discount codes. */ codes: boolean }) {
  const t = useT();
  const may = useCan("manage");
  const [open, setOpen] = useState(false);
  if (!may) return null;
  return (
    <>
      <button type="button" className={quiet} onClick={() => setOpen(true)}><Settings2 size={15} /> {t("Review settings")}</button>
      {open && <SettingsDialog value={value} currency={currency} codes={codes} onClose={() => setOpen(false)} />}
    </>
  );
}

function SettingsDialog({ value, currency, codes, onClose }: { value: ReviewSettings; currency: string | null; codes: boolean; onClose: () => void }) {
  const t = useT();
  const { run, pending, line } = useRun();
  const [s, setS] = useState(value);
  const c = s.thanks;
  const label = "block text-[13px] font-medium";
  const num = (v: string) => Number(v) || 0;
  return (
    <Dialog label={t("Review settings")} title={t("Review settings")} onClose={onClose}>
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => saveReviewSettingsAction(s), onClose);
        }}
      >
        <fieldset className="space-y-2 text-[13px]">
          <legend className="mb-1 font-semibold">{t("When someone writes a review")}</legend>
          <label className="flex items-center gap-2"><input type="radio" name="publish" checked={s.publish === "wait"} onChange={() => setS({ ...s, publish: "wait" })} className="h-4 w-4 accent-blue" /> {t("It waits until you publish it")}</label>
          <label className="flex items-center gap-2"><input type="radio" name="publish" checked={s.publish === "now"} onChange={() => setS({ ...s, publish: "now" })} className="h-4 w-4 accent-blue" /> {t("It is published at once")}</label>
          <p className="text-xs text-muted">{t("Turn a review down for insults, spam or someone's private details, not for few stars: in many countries it is against the law to hide bad reviews.")}</p>
        </fieldset>
        <fieldset className="space-y-3 text-[13px]">
          <legend className="mb-1 font-semibold">{t("A thank-you code")}</legend>
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!codes && !c} checked={!!c} onChange={(e) => setS({ ...s, thanks: e.target.checked ? { type: "percent", amount: 10, days: 30 } : null })} className="h-4 w-4 accent-blue" />
            {t("Give a discount code for writing a review")}
          </label>
          {!codes && <p className="text-xs text-muted">{t("Needs a connected WooCommerce or Shopify shop: the code is made there.")}</p>}
          {c && (
            <div className="grid grid-cols-3 gap-2">
              <label className={label}>
                {t("Discount")}
                <select className={`${field} mt-1`} value={c.type} onChange={(e) => setS({ ...s, thanks: { ...c, type: e.target.value as typeof c.type } })}>
                  <option value="percent">{t("Percent")}</option>
                  <option value="fixed">{currency ?? t("Amount")}</option>
                </select>
              </label>
              <label className={label}>
                {t("Amount")}
                <input type="number" min={0.01} step="any" required className={`${field} num mt-1`} value={c.amount || ""} onChange={(e) => setS({ ...s, thanks: { ...c, amount: num(e.target.value) } })} />
              </label>
              <label className={label}>
                {t("Valid, days")}
                <input type="number" min={1} max={365} required className={`${field} num mt-1`} value={c.days || ""} onChange={(e) => setS({ ...s, thanks: { ...c, days: Math.round(num(e.target.value)) } })} />
              </label>
            </div>
          )}
          {c && <p className="text-xs text-muted">{t("One code for each order, for one use, whatever the number of stars. The page says so before they write.")}</p>}
        </fieldset>
        <button className={primary} disabled={pending}>{pending ? t("Saving") : t("Save")}</button>
        {line}
      </form>
    </Dialog>
  );
}
