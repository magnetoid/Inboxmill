import Link from "next/link";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { requireUser } from "@/lib/session";
import { listFlows } from "@/lib/flows/service";
import { allSteps, describeTrigger, type FlowStatus, type Step } from "@/lib/flows/types";
import { listFieldNames, listTagNames } from "@/lib/contacts/service";
import { NewFlowButton } from "./flows-client";

const statusLabel: Record<FlowStatus, [string, Tone]> = { live: ["Live", "leaf"], paused: ["Paused", "wheat"], draft: ["Draft", "grey"] };
const int = (n: number) => n.toLocaleString("en-IE");
const KINDS: Record<string, string> = { email: "email", sms: "SMS", whatsapp: "WhatsApp message", push: "notification" };

function stepSummary(tree: Step[]): string {
  const steps = allSteps(tree);
  const parts = Object.entries(KINDS).flatMap(([type, word]) => {
    const n = steps.filter((s) => s.type === type).length;
    return n ? [`${n} ${word}${n === 1 || word === "SMS" ? "" : "s"}`] : [];
  });
  return parts.length ? parts.join(", ") : "No messages yet";
}

export default async function Flows() {
  await requireUser("view");
  const [flows, tags, fields] = await Promise.all([listFlows(), listTagNames(), listFieldNames()]);
  return (
    <>
      <PageHeader title="Flows" lead="Messages that send themselves when a shopper does something: subscribes, gets a tag, orders, leaves a cart, or stops ordering." actions={<NewFlowButton tags={tags} fields={fields} />} />
      {flows.length ? (
        <Panel flush>
          <div className="overflow-x-auto">
            <table className="w-full text-[13.5px]">
              <thead className="border-b border-line">
                <tr>
                  <th className={th}>Flow</th>
                  <th className={th}>Sends</th>
                  <th className={`${th} text-right`}>Entered</th>
                  <th className={`${th} text-right`}>In it now</th>
                  <th className={`${th} text-right`}>Finished</th>
                  <th className={`${th} text-right`}>Left early</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {flows.map((f) => (
                  <tr key={f.id} className="hover:bg-mist/50">
                    <td className={td}>
                      <Link href={`/flows/${f.id}`} className="flex flex-wrap items-center gap-2 font-medium hover:text-blue">
                        {f.name} <Badge tone={statusLabel[f.status][1]}>{statusLabel[f.status][0]}</Badge>
                      </Link>
                      <p className="text-xs text-muted">{describeTrigger(f.trigger)}</p>
                    </td>
                    <td className={`${td} text-muted`}>{stepSummary(f.steps)}</td>
                    <td className={`${td} num text-right`}>{int(f.entered)}</td>
                    <td className={`${td} num text-right`}>{int(f.waiting)}</td>
                    <td className={`${td} num text-right`}>{int(f.done)}</td>
                    <td className={`${td} num text-right`}>{int(f.left)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : (
        <div className="canvas-dots grid min-h-[300px] place-items-center rounded-2xl border border-line p-8 text-center">
          <div className="max-w-md">
            <p className="font-display text-lg font-semibold">No flows yet</p>
            <p className="mt-1 text-[13.5px] text-muted">Start with a welcome: when someone subscribes, wait a day, then send one email. You write it once and it goes to every new subscriber.</p>
            <div className="mt-4 inline-block">
              <NewFlowButton tags={tags} fields={fields} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
