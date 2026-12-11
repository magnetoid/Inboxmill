import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Badge, PageHeader, Panel, type Tone } from "@/components/ui";
import { fingerprint } from "@/lib/approvals";
import { quietZone } from "@/lib/channels/settings";
import { getItem, noReply, readThread, replySnapshot } from "@/lib/social/inbox";
import { platformLabel } from "@/lib/social/platforms";
import { requireUser } from "@/lib/session";
import { quiet } from "../../../forms/styles";
import { formatWhen, KIND } from "../../shared";
import { DoneButton, ReplyBox, SuggestedReply } from "./answer";

const REPLY: Record<string, [string, Tone]> = { awaiting_approval: ["Waits for your approval", "wheat"], sending: ["Sending", "blue"], sent: ["Sent", "leaf"], failed: ["Failed", "stamp"], unconfirmed: ["Not confirmed", "wheat"], declined: ["Declined", "grey"] };

export default async function InboxItemPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const item = await getItem(id);
  if (!item) notFound();
  const [thread, zone] = await Promise.all([readThread(item), quietZone()]);
  const no = noReply(item);

  return (
    <>
      <PageHeader title={`${KIND[item.kind]} from ${item.author || "someone"}`} lead={`${platformLabel(item.account.platform)}: ${item.account.name}, ${formatWhen(item.receivedAt, zone)}`} actions={<><Link href="/social/inbox" className={quiet}>Back to the inbox</Link><DoneButton id={item.id} done={item.status === "done"} /></>} />
      <div className="max-w-2xl space-y-5">
        <Panel>
          {item.about && <p className="mb-3 text-[13px] text-muted">About your post: {item.about}</p>}
          {item.rating && <p className="mb-2 font-semibold">{item.rating} of 5 stars</p>}
          {thread.length > 0 ? (
            <ul className="space-y-2">
              {thread.map((m) => (
                <li key={m.id} className={`flex ${m.mine ? "justify-end" : ""}`}>
                  <p className={`max-w-[80%] whitespace-pre-wrap break-words rounded-xl px-3.5 py-2 text-[13.5px] ${m.mine ? "bg-blue-soft" : "bg-mist"}`}>
                    <span className="sr-only">{m.mine ? "You: " : `${item.author || "They"}: `}</span>
                    {m.text || "A picture or file"}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="whitespace-pre-wrap break-words text-[13.5px]">{item.text || "No text"}</p>
          )}
          {item.url && <a href={item.url} target="_blank" rel="noreferrer" className="mt-3 inline-block text-[13px] font-medium text-blue hover:underline">See it on {platformLabel(item.account.platform)}</a>}
        </Panel>
        {item.replies.map((r) => (
          <Panel key={r.id} title={r.createdByKeyId ? "Answer suggested by an agent" : "Your answer"} aside={<Badge tone={REPLY[r.status]?.[1]}>{REPLY[r.status]?.[0] ?? r.status}</Badge>}>
            <p className="whitespace-pre-wrap break-words text-[13.5px]">{r.text}</p>
            {r.error && <p className="mt-2 text-[13px] text-stamp">{r.error}</p>}
            {r.status === "awaiting_approval" && <SuggestedReply id={r.id} seenHash={fingerprint(replySnapshot(item, r))} />}
          </Panel>
        ))}
        {no ? <p className="text-[13.5px] text-muted">{no}</p> : <ReplyBox id={item.id} note={item.kind === "review" ? "Everyone can read it. A new answer replaces an earlier one." : item.kind === "message" ? null : "Everyone can read it."} />}
      </div>
    </>
  );
}
