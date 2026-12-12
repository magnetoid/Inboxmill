import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/ui";
import { getT } from "@/lib/i18n/server";
import { toView } from "@/lib/media/service";
import { baseUrl } from "@/lib/workspace/context";
import { listAccounts } from "@/lib/social/accounts";
import { getPost } from "@/lib/social/posts";
import { requireUser } from "@/lib/session";
import { Composer } from "./composer";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const generateMetadata = titled(m("Write a post"));

export default async function Compose({ searchParams }: { searchParams: Promise<{ id?: string; day?: string }> }) {
  await requireUser("view");
  const t = await getT();
  const { id, day } = await searchParams;
  if (id && !z.uuid().safeParse(id).success) notFound();
  const post = id ? await getPost(id) : null;
  if (id && !post) notFound();
  if (post && post.status !== "draft") redirect(`/social/${post.id}`);
  const channels = await listAccounts();
  return (
    <>
      <PageHeader title={post ? t("Edit post") : t("New post")} />
      {post?.declineReason && <p className="mb-4 rounded-xl bg-wheat-soft px-4 py-2.5 text-[13px]">{t("You declined this post: {reason}", { reason: t(post.declineReason) })}</p>}
      <Composer
        key={post?.id ?? "new"}
        channels={channels.map(({ id, platform, name, status }) => ({ id, platform, name, status }))}
        day={day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null}
        post={post && { id: post.id, text: post.text, link: post.link, options: post.options, media: post.media.map(toView(await baseUrl())), scheduledAt: post.scheduledAt?.toISOString() ?? null, targets: post.targets.map((t) => ({ accountId: t.accountId, textOverride: t.textOverride })) }}
      />
    </>
  );
}
