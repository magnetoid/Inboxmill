import Link from "next/link";
import { Suspense } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { quietZone } from "@/lib/channels/settings";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { titled } from "@/lib/page-title";
import { readBoard } from "@/lib/reports/board";
import { cardText } from "@/lib/reports/cards";
import { getShop } from "@/lib/shop/connection";
import { weeklyMembers } from "@/lib/reports/weekly";
import { can } from "@/lib/roles";
import { requireUser } from "@/lib/session";
import { listMembers } from "@/lib/team";
import { CARD_VIEW } from "./cards";
import { ArrangeButton, WeeklyButton } from "./tools";

export const generateMetadata = titled(m("Reports"));

export default async function Reports({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const me = await requireUser("view");
  const t = await getT();
  const days = (await searchParams).days === "90" ? 90 : 30;
  const manage = can(me.role, "manage");
  const shop = !!(await getShop());
  const [cards, weekly] = await Promise.all([readBoard(me.id, shop), manage ? Promise.all([listMembers(), weeklyMembers(), quietZone()]) : null]);
  const tab = (d: number) => `rounded-lg px-3 py-1.5 text-[13px] font-medium ${d === days ? "bg-ink text-white" : "border border-line text-muted hover:text-ink"}`;

  return (
    <>
      <PageHeader
        title={t("Reports")}
        lead={t("What you sent in the last {days} days, and what came of it.", { days })}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {weekly && <WeeklyButton team={weekly[0].map(({ id, name, email }) => ({ id, name, email }))} chosen={weekly[1]} zone={weekly[2]} />}
            <ArrangeButton cards={cards} shop={shop} />
            <nav aria-label={t("Period")} className="flex gap-1.5 sm:ml-2">
              <Link href="/reports" className={tab(30)} aria-current={days === 30 ? "page" : undefined}>
                {t("{n} days", { n: 30 })}
              </Link>
              <Link href="/reports?days=90" className={tab(90)} aria-current={days === 90 ? "page" : undefined}>
                {t("{n} days", { n: 90 })}
              </Link>
            </nav>
          </div>
        }
      />
      <div className="grid gap-5 [&>*]:min-w-0">
        {cards.map((id) => {
          const Card = CARD_VIEW[id];
          return (
            <Suspense
              key={`${id} ${days}`}
              fallback={
                <Panel title={t(cardText(id, shop).title)}>
                  <div role="status" className="late h-28 animate-pulse rounded-lg bg-mist">
                    <span className="sr-only">{t("Loading")}</span>
                  </div>
                </Panel>
              }
            >
              <Card days={days} />
            </Suspense>
          );
        })}
      </div>
    </>
  );
}
