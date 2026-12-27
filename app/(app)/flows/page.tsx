import Link from "next/link";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { requireUser } from "@/lib/session";
import { listFlows } from "@/lib/flows/service";
import { allSteps, describeTrigger, type FlowStatus, type Step } from "@/lib/flows/types";
import { listFieldNames, listTagNames } from "@/lib/contacts/service";
import { readyFlows } from "@/lib/flows/library";
import { NewFlowButton, ReadyFlowsButton } from "./flows-client";
import { getShop } from "@/lib/shop/connection";
import { flowRevenue } from "@/lib/shop/stats";
import { getFormat, getT } from "@/lib/i18n/server";
import { m, type T } from "@/lib/i18n/translate";
import { titled } from "@/lib/page-title";

const statusLabel: Record<FlowStatus, [string, Tone]> = { live: [m("Live"), "leaf"], paused: [m("Paused"), "wheat"], draft: [m("Draft"), "grey"] };

function stepSummary(t: T, tree: Step[]): string {
  const steps = allSteps(tree);
  const count = (type: Step["type"]) => steps.filter((s) => s.type === type).length;
  const parts = [
    [count("email"), (n: number) => t("{n, plural, one {# email} other {# emails}}", { n })],
    [count("sms"), (n: number) => t("{n, plural, one {# SMS} other {# SMS}}", { n })],
    [count("whatsapp"), (n: number) => t("{n, plural, one {# WhatsApp message} other {# WhatsApp messages}}", { n })],
    [count("push"), (n: number) => t("{n, plural, one {# notification} other {# notifications}}", { n })],
  ] as const;
  const said = parts.flatMap(([n, say]) => (n ? [say(n)] : []));
  return said.length ? said.join(", ") : t("No messages yet");
}

export const generateMetadata = titled(m("Flows"));

export default async function Flows() {
  await requireUser("view");
  const t = await getT();
  const f = await getFormat();
  const int = (n: number) => f.number(n);
  const [flows, tags, fields, shop] = await Promise.all([listFlows(), listTagNames(), listFieldNames(), getShop()]);
  const earned = shop ? await flowRevenue(flows.map((x) => x.id)) : null;
  const ready = readyFlows(!!shop).map((r) => ({
    id: r.id,
    name: t(r.name),
    about: t(r.about),
    needs: r.needs && t(r.needs),
    emails: r.parts.filter((p) => "mail" in p).length,
    made: flows.some((x) => x.trigger.type === r.trigger.type && describeTrigger(x.trigger) === describeTrigger(r.trigger)),
  }));
  return (
    <>
      <PageHeader title={t("Flows")} lead={shop ? t("Messages that send themselves when someone does something: subscribes, gets a tag, orders, leaves a cart, or stops ordering.") : t("Messages that send themselves when someone does something: subscribes, gets a tag, or reaches a date such as a birthday.")} actions={<><ReadyFlowsButton items={ready} shop={!!shop} /><NewFlowButton tags={tags} fields={fields} shop={!!shop} /></>} />
      {flows.length ? (
        <Panel flush>
          <div className="overflow-x-auto">
            <table className="w-full text-[13.5px]">
              <thead className="border-b border-line">
                <tr>
                  <th className={th}>{t("Flow")}</th>
                  <th className={th}>{t("Sends")}</th>
                  <th className={`${th} text-right`}>{t("Entered")}</th>
                  <th className={`${th} text-right`}>{t("In it now")}</th>
                  <th className={`${th} text-right`}>{t("Finished")}</th>
                  <th className={`${th} text-right`}>{t("Left early")}</th>
                  {earned && <th className={`${th} text-right`}>{t("Sales")}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {flows.map((fl) => (
                  <tr key={fl.id} className="hover:bg-mist/50">
                    <td className={td}>
                      <Link href={`/flows/${fl.id}`} className="flex flex-wrap items-center gap-2 font-medium hover:text-blue">
                        {fl.name} <Badge tone={statusLabel[fl.status][1]}>{t(statusLabel[fl.status][0])}</Badge>
                        {fl.stopped > 0 && <Badge tone="stamp">{t("{n, plural, one {# email paused} other {# emails paused}}", { n: fl.stopped })}</Badge>}
                      </Link>
                      <p className="text-xs text-muted">
                        {describeTrigger(fl.trigger, t)}
                        {fl.transactional && <> · {t("About an order")}</>}
                      </p>
                    </td>
                    <td className={`${td} text-muted`}>{stepSummary(t, fl.steps)}</td>
                    <td className={`${td} num text-right`}>{int(fl.entered)}</td>
                    <td className={`${td} num text-right`}>{int(fl.waiting)}</td>
                    <td className={`${td} num text-right`}>{int(fl.done)}</td>
                    <td className={`${td} num text-right`}>{int(fl.left)}</td>
                    {earned && <td className={`${td} num text-right font-medium`}>{earned.has(fl.id) ? f.money(earned.get(fl.id)!.revenueCents, shop!.currency) : "–"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : (
        <div className="canvas-dots grid min-h-[300px] place-items-center rounded-2xl border border-line p-8 text-center">
          <div className="max-w-md">
            <p className="font-display text-lg font-semibold">{t("No flows yet")}</p>
            <p className="mt-1 text-[13.5px] text-muted">{t("Take a ready-made one, such as a welcome in three emails, and change the words. Or build your own step by step.")}</p>
            <div className="mt-4 flex justify-center gap-2">
              <ReadyFlowsButton items={ready} shop={!!shop} />
              <NewFlowButton tags={tags} fields={fields} shop={!!shop} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
