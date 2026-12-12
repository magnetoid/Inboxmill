import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Badge, PageHeader, Panel, type Tone } from "@/components/ui";
import { fingerprint } from "@/lib/approvals";
import { quietZone } from "@/lib/channels/settings";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { getItem, noReply, readThread, replySnapshot, REVIEW_WORDS } from "@/lib/social/inbox";
import { platformLabel } from "@/lib/social/platforms";
import { requireUser } from "@/lib/session";
import { quiet } from "../../../forms/styles";
import { formatWhen } from "../../shared";
import { DoneButton, ReplyBox, SuggestedReply } from "./answer";
import { titled } from "@/lib/page-title";

const REPLY: Record<string, [string, Tone]> = { awaiting_approval: [m("Waits for your approval"), "wheat"], sending: [m("Sending"), "blue"], sent: [m("Sent"), "leaf"], failed: [m("Failed"), "stamp"], unconfirmed: [m("Not confirmed"), "wheat"], declined: [m("Declined"), "grey"] };
const WORDS: string[] = Object.values(REVIEW_WORDS);

export const generateMetadata = titled(m("Social inbox"));

export default async function InboxItemPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const [t, f] = await Promise.all([getT(), getFormat()]);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const item = await getItem(id);
  if (!item) notFound();
  const [thread, zone] = await Promise.all([readThread(item), quietZone()]);
  const no = noReply(item, t);

  return (
    <>
      <PageHeader
        title={
          item.author
            ? t("{kind, select, comment {Comment} message {Message} review {Review} other {Mention}} from {author}", { kind: item.kind, author: item.author })
            : t("{kind, select, comment {Comment} message {Message} review {Review} other {Mention}} from someone", { kind: item.kind })
        }
        lead={`${platformLabel(item.account.platform)}: ${item.account.name}, ${formatWhen(f, item.receivedAt, zone)}`}
        actions={<><Link href="/social/inbox" className={quiet}>{t("Back to the inbox")}</Link><DoneButton id={item.id} done={item.status === "done"} /></>}
      />
      <div className="max-w-2xl space-y-5">
        <Panel>
          {item.about && <p className="mb-3 text-[13px] text-muted">{t("About your post: {about}", { about: item.about })}</p>}
          {item.rating && <p className="mb-2 font-semibold">{t("{rating, number} of 5 stars", { rating: item.rating })}</p>}
          {thread.length > 0 ? (
            <ul className="space-y-2">
              {thread.map((x) => (
                <li key={x.id} className={`flex ${x.mine ? "justify-end" : ""}`}>
                  <p className={`max-w-[80%] whitespace-pre-wrap break-words rounded-xl px-3.5 py-2 text-[13.5px] ${x.mine ? "bg-blue-soft" : "bg-mist"}`}>
                    <span className="sr-only">
                      {x.mine ? t("You:") : item.author ? t("{author}:", { author: item.author }) : t("They:")}{" "}
                    </span>
                    {x.text || t("A picture or file")}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="whitespace-pre-wrap break-words text-[13.5px]">{(WORDS.includes(item.text) ? t(item.text) : item.text) || t("No text")}</p>
          )}
          {item.url && <a href={item.url} target="_blank" rel="noreferrer" className="mt-3 inline-block text-[13px] font-medium text-blue hover:underline">{t("See it on {platform}", { platform: platformLabel(item.account.platform) })}</a>}
        </Panel>
        {item.replies.map((r) => (
          <Panel key={r.id} title={r.createdByKeyId ? t("Answer suggested by an agent") : t("Your answer")} aside={<Badge tone={REPLY[r.status]?.[1]}>{REPLY[r.status] ? t(REPLY[r.status][0]) : r.status}</Badge>}>
            <p className="whitespace-pre-wrap break-words text-[13.5px]">{r.text}</p>
            {r.error && <p className="mt-2 text-[13px] text-stamp">{t(r.error)}</p>}
            {r.status === "awaiting_approval" && <SuggestedReply id={r.id} seenHash={fingerprint(replySnapshot(item, r))} />}
          </Panel>
        ))}
        {no ? <p className="text-[13.5px] text-muted">{no}</p> : <ReplyBox id={item.id} note={item.kind === "review" ? t("Everyone can read it. A new answer replaces an earlier one.") : item.kind === "message" ? null : t("Everyone can read it.")} />}
      </div>
    </>
  );
}
