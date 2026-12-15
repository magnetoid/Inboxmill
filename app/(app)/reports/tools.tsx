"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, LayoutList, Mail } from "lucide-react";
import { useT } from "@/components/i18n";
import { cardText, CARDS, SHOP_CARDS, type CardId } from "@/lib/reports/cards";
import { Dialog, primary, quiet } from "../forms/forms-client";
import { saveBoardAction, saveWeeklyAction, sendWeeklyNowAction } from "./actions";

export function ArrangeButton({ cards, shop }: { cards: CardId[]; shop: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // What was just saved, for whoever opens it again before the page has its new numbers.
  const [saved, setSaved] = useState(cards);
  return (
    <>
      <button type="button" className={`${quiet} inline-flex items-center gap-1.5`} onClick={() => setOpen(true)}>
        <LayoutList size={14} aria-hidden="true" /> {t("Arrange")}
      </button>
      {open && <ArrangeDialog cards={saved} shop={shop} onSaved={setSaved} onClose={() => setOpen(false)} />}
    </>
  );
}

function ArrangeDialog({ cards, shop, onSaved, onClose }: { cards: CardId[]; shop: boolean; onSaved: (cards: CardId[]) => void; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  // Chosen cards first, in their order; a card that is taken off keeps its place in the list until it is saved.
  const [order, setOrder] = useState<CardId[]>([...cards, ...CARDS.filter((c) => !cards.includes(c) && (shop || !SHOP_CARDS.includes(c)))]);
  const [on, setOn] = useState<Set<CardId>>(new Set(cards));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const move = (i: number, by: -1 | 1) => {
    const next = [...order];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setOrder(next);
  };
  const step = "grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent";
  return (
    <Dialog label={t("Arrange your reports")} title={t("Arrange your reports")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            const chosen = order.filter((c) => on.has(c));
            const r = await saveBoardAction(chosen);
            if ("error" in r) return setError(t(r.error));
            onSaved(chosen);
            router.refresh();
            onClose();
          });
        }}
      >
        <p className="text-[13.5px] text-muted">{t("Only you see this choice. Everyone else has their own. A card with nothing to show yet stays hidden.")}</p>
        <ol className="max-h-[52vh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
          {order.map((c, i) => {
            const title = t(cardText(c, shop).title);
            return (
              <li key={c} className="flex items-center gap-2 py-2 pl-3.5 pr-2">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-[13.5px]">
                  <input
                    type="checkbox"
                    checked={on.has(c)}
                    onChange={(e) => {
                      const next = new Set(on);
                      if (e.target.checked) next.add(c);
                      else next.delete(c);
                      setOn(next);
                    }}
                    className="mt-0.5 accent-blue"
                  />
                  <span className={on.has(c) ? "" : "text-muted"}>
                    <span className="font-medium">{title}</span>
                    <span className="block text-xs text-muted">{t(cardText(c, shop).hint)}</span>
                  </span>
                </label>
                <button type="button" className={step} disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("Move up: {title}", { title })}>
                  <ArrowUp size={15} aria-hidden="true" />
                </button>
                <button type="button" className={step} disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label={t("Move down: {title}", { title })}>
                  <ArrowDown size={15} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ol>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>{t("Cancel")}</button>
          <button type="submit" className={primary} disabled={pending || !on.size}>{pending ? t("Saving") : t("Save")}</button>
        </div>
      </form>
    </Dialog>
  );
}

type Person = { id: string; name: string; email: string };
export function WeeklyButton({ team, chosen, zone }: { team: Person[]; chosen: string[]; zone: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(chosen);
  return (
    <>
      <button type="button" className={`${quiet} inline-flex items-center gap-1.5`} onClick={() => setOpen(true)}>
        <Mail size={14} aria-hidden="true" /> {t("Weekly email")}
      </button>
      {open && <WeeklyDialog team={team} chosen={saved} onSaved={setSaved} zone={zone} onClose={() => setOpen(false)} />}
    </>
  );
}

function WeeklyDialog({ team, chosen, onSaved, zone, onClose }: { team: Person[]; chosen: string[]; onSaved: (chosen: string[]) => void; zone: string; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [on, setOn] = useState<string[]>(team.filter((p) => chosen.includes(p.id)).map((p) => p.id));
  const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [sending, send] = useTransition();
  return (
    <Dialog label={t("Weekly email")} title={t("Weekly email")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setSaid(null);
          start(async () => {
            const r = await saveWeeklyAction(on);
            if ("error" in r) return setSaid({ error: true, text: t(r.error) });
            onSaved(on);
            router.refresh();
            onClose();
          });
        }}
      >
        <p className="text-[13.5px] text-muted">{t("Last week’s sales, emails and subscribers next to the week before, every Monday after 8:00 ({zone}). A week in which nothing happened sends nothing.", { zone: zone.replace(/_/g, " ") })}</p>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-[13px] font-medium">{t("Who gets it")}</legend>
          {team.map((p) => (
            <label key={p.id} className="flex items-center gap-2.5 text-[13.5px]">
              <input type="checkbox" checked={on.includes(p.id)} onChange={(e) => setOn(e.target.checked ? [...on, p.id] : on.filter((x) => x !== p.id))} className="accent-blue" />
              <span className="font-medium">{p.name}</span>
              <span className="truncate text-muted">{p.email}</span>
            </label>
          ))}
        </fieldset>
        {said && <p role={said.error ? "alert" : "status"} className={`text-[13px] ${said.error ? "text-stamp" : "text-leaf"}`}>{said.text}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            className={quiet}
            disabled={sending}
            onClick={() => {
              setSaid(null);
              send(async () => {
                const r = await sendWeeklyNowAction();
                setSaid("error" in r ? { error: true, text: t(r.error) } : { error: false, text: t("Sent to {email}.", { email: r.to }) });
              });
            }}
          >
            {sending ? t("Sending") : t("Send me last week’s now")}
          </button>
          <div className="flex gap-2">
            <button type="button" className={quiet} onClick={onClose}>{t("Cancel")}</button>
            <button type="submit" className={primary} disabled={pending}>{pending ? t("Saving") : t("Save")}</button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
