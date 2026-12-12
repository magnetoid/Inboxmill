"use client";
import { useConfirm, useUnsaved } from "@/components/confirm";
import { SEND_ONLY, useCan } from "@/components/role";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ImagePlus, X } from "lucide-react";
import { useT } from "@/components/i18n";
import { MediaPicker, Thumb } from "@/components/media-picker";
import { Panel } from "@/components/ui";
import type { MediaView } from "@/lib/media/service";
import type { SocialOptions } from "@/db/schema/social";
import { countChars, fullText, PLATFORMS, platformLabel, problems } from "@/lib/social/platforms";
import { field, primary, quiet } from "../../forms/styles";
import { deletePostAction, savePostAction } from "../actions";

type Channel = { id: string; platform: string; name: string; status: string };
type Post = { id: string; text: string; link: string; options: SocialOptions; media: MediaView[]; scheduledAt: string | null; targets: { accountId: string; textOverride: string | null }[] };

const pad = (n: number) => String(n).padStart(2, "0");
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** The start of a web address: the same in every language. */
const WEB = "https://";
const area = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px]";

export function Composer({ channels, post, day }: { channels: Channel[]; post: Post | null; day: string | null }) {
  const t = useT();
  const ask = useConfirm();
  const canSend = useCan("send");
  const router = useRouter();
  const [text, setText] = useState(post?.text ?? "");
  const [link, setLink] = useState(post?.link ?? "");
  const [options, setOptions] = useState<SocialOptions>(post?.options ?? {});
  const [media, setMedia] = useState<MediaView[]>(post?.media ?? []);
  // Channel id -> its own text, or null for the shared one.
  const [targets, setTargets] = useState<Record<string, string | null>>(Object.fromEntries((post?.targets ?? []).filter((t) => channels.some((c) => c.id === t.accountId)).map((t) => [t.accountId, t.textOverride])));
  const [later, setLater] = useState(!!post?.scheduledAt || !!day);
  // The time is the browser's, which the server does not know: filled in after the page is up.
  const [at, setAt] = useState("");
  const plan = later ? at : "";
  const [keptPlan, setKeptPlan] = useState("");
  const [zone, setZone] = useState("");
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, " "));
    const first = post?.scheduledAt ? localInput(new Date(post.scheduledAt)) : day ? `${day}T10:00` : localInput(new Date(Date.now() + 3600_000));
    setAt(first);
    setKeptPlan(later ? first : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chosen = channels.filter((c) => c.id in targets);
  const uses = (what: "title" | "firstComment" | "story") => chosen.some((c) => PLATFORMS[c.platform]?.[what]);
  const found = problems({ text, link: link.trim(), options, media, targets: chosen.map((c) => ({ platform: c.platform, textOverride: targets[c.id] })) }, t);

  // What a save would keep. The time is apart, because the page fills it in by itself at first.
  const now = JSON.stringify([text, link, options, media.map((m) => m.id), targets]);
  const [kept, setKept] = useState(now);
  useUnsaved(now !== kept || plan !== keptPlan);

  const save = (go: boolean) =>
    start(async () => {
      setError(null);
      setSaved(false);
      const when = later && at ? new Date(at) : null;
      if (go && when && when.getTime() < Date.now()) return setError(t("That time has passed. Choose a later one."));
      const r = await savePostAction(post?.id ?? null, { text, link: link.trim(), options, mediaIds: media.map((m) => m.id), targets: chosen.map((c) => ({ accountId: c.id, textOverride: targets[c.id] })), scheduledAt: when }, go);
      if (!("id" in r)) return setError(r.error);
      setKept(now);
      setKeptPlan(plan);
      if (r.error) setError(r.error);
      else if (go) return router.push(`/social/${r.id}`);
      else setSaved(true);
      if (!post) router.replace(`/social/compose?id=${r.id}`);
    });

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[1fr_360px]">
      <div className="space-y-5">
        <Panel title={t("Where")}>
          {channels.length === 0 ? (
            <p className="text-[13px] text-muted">
              {t.rich("No channels yet. <a>Connect one</a> first.", {
                a: (c) => (
                  <Link href="/social" className="font-medium text-blue hover:underline">
                    {c}
                  </Link>
                ),
              })}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {channels.map((c) => (
                <label key={c.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-[13px] ${c.id in targets ? "border-blue bg-blue-soft" : "border-line hover:bg-mist"}`}>
                  <input
                    type="checkbox"
                    checked={c.id in targets}
                    onChange={(e) =>
                      setTargets(({ [c.id]: _, ...rest }) => (e.target.checked ? { ...rest, [c.id]: null } : rest))
                    }
                  />
                  <span className="font-medium">{platformLabel(c.platform)}</span> <span className="text-muted">{c.name}</span>
                  {c.status === "reconnect" && <span className="text-stamp">{t("log in again")}</span>}
                </label>
              ))}
            </div>
          )}
        </Panel>

        <Panel title={t("What")}>
          <div className="space-y-4">
            <label className="block text-[13px] font-medium">
              {t("Text")}
              <textarea rows={7} className={`${area} mt-1`} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <label className="block text-[13px] font-medium">
              {t("Link")}
              <input className={`${field} mt-1`} type="url" placeholder={WEB} value={link} onChange={(e) => setLink(e.target.value)} />
            </label>
            <div>
              <p className="text-[13px] font-medium">{t("Pictures and videos")}</p>
              <ul className="mt-1 flex flex-wrap gap-2">
                {media.map((m) => (
                  <li key={m.id} className="relative h-20 w-20 overflow-hidden rounded-lg border border-line bg-mist">
                    <Thumb m={m} />
                    <button type="button" aria-label={t("Remove {name}", { name: m.filename })} onClick={() => setMedia((l) => l.filter((x) => x.id !== m.id))} className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-ink/70 text-white">
                      <X size={12} />
                    </button>
                  </li>
                ))}
                <li>
                  <button type="button" onClick={() => setPicking(true)} aria-label={t("Add a file")} className="grid h-20 w-20 place-items-center rounded-lg border border-dashed border-line text-muted hover:bg-mist">
                    <ImagePlus size={20} />
                  </button>
                </li>
              </ul>
            </div>
            {uses("title") && (
              <label className="block text-[13px] font-medium">
                {t("Title for YouTube and Pinterest")}
                <input className={`${field} mt-1`} maxLength={100} value={options.title ?? ""} onChange={(e) => setOptions((o) => ({ ...o, title: e.target.value }))} />
              </label>
            )}
            {uses("firstComment") && (
              <label className="block text-[13px] font-medium">
                {t("First comment")}
                <input className={`${field} mt-1`} maxLength={2000} value={options.firstComment ?? ""} onChange={(e) => setOptions((o) => ({ ...o, firstComment: e.target.value }))} />
                <span className="mt-1 block text-xs font-normal text-muted">{t("Posted under it by your own account, where the network allows it.")}</span>
              </label>
            )}
            {uses("story") && (
              <label className="flex items-center gap-2 text-[13px] font-medium">
                <input type="checkbox" checked={!!options.story} onChange={(e) => setOptions((o) => ({ ...o, story: e.target.checked }))} /> {t("Post as a story on Instagram and Facebook")}
              </label>
            )}
          </div>
        </Panel>

        {chosen.length > 0 && (
          <Panel title={t("On each channel")}>
            <ul className="space-y-4">
              {chosen.map((c) => {
                const own = targets[c.id];
                const n = countChars(c.platform, fullText(c.platform, own ?? text, link.trim()));
                const max = PLATFORMS[c.platform]?.chars ?? 0;
                return (
                  <li key={c.id}>
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="font-medium">
                        {platformLabel(c.platform)} <span className="font-normal text-muted">{c.name}</span>
                      </span>
                      <span className={`num text-xs ${n > max ? "font-semibold text-stamp" : "text-muted"}`}>
                        {n} / {max}
                      </span>
                    </div>
                    {own === null ? (
                      <button type="button" className="text-xs font-medium text-blue hover:underline" onClick={() => setTargets((x) => ({ ...x, [c.id]: text }))}>
                        {t("Use a different text here")}
                      </button>
                    ) : (
                      <>
                        <textarea rows={4} aria-label={t("Text for {platform} {name}", { platform: platformLabel(c.platform), name: c.name })} className={`${area} mt-1`} value={own} onChange={(e) => setTargets((x) => ({ ...x, [c.id]: e.target.value }))} />
                        <button type="button" className="text-xs font-medium text-blue hover:underline" onClick={() => setTargets((x) => ({ ...x, [c.id]: null }))}>
                          {t("Use the shared text")}
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      </div>

      <Panel title={t("When")} className="lg:sticky lg:top-5">
        <div className="space-y-4">
          <fieldset className="space-y-2 text-[13px]">
            <legend className="sr-only">{t("When to post")}</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="when" checked={!later} onChange={() => setLater(false)} /> {t("Now")}
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="when" checked={later} onChange={() => setLater(true)} /> {t("Later")}
            </label>
            {later && (
              <div>
                <input type="datetime-local" aria-label={t("Date and time")} className={`${field} num`} value={at} onChange={(e) => setAt(e.target.value)} />
                <p className="mt-1 text-xs text-muted">{t("{zone} time", { zone })}</p>
              </div>
            )}
          </fieldset>
          {found.length > 0 && (
            <ul aria-label={t("Before this can be posted")} className="space-y-1 rounded-lg bg-mist p-3 text-[13px] text-muted">
              {found.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
          {chosen.some((c) => c.platform === "tiktok") && <p className="text-xs text-muted">{t("By posting to TikTok you agree to its music usage rules. The post is public and open to comments.")}</p>}
          {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
          {saved && <p role="status" className="text-[13px] text-leaf">{t("Saved.")}</p>}
          <div className="flex flex-wrap gap-2">
            <button className={primary} disabled={pending || found.length > 0 || (later && !at) || !canSend} title={canSend ? undefined : t(SEND_ONLY)} onClick={() => save(true)}>
              {pending ? t("Working") : later ? t("Schedule") : t("Post now")}
            </button>
            <button className={quiet} disabled={pending} onClick={() => save(false)}>
              {t("Save draft")}
            </button>
            {post && (
              <button
                className={quiet}
                disabled={pending}
                onClick={async () => {
                  if (!(await ask(t("Delete this draft?"), t("Delete")))) return;
                  start(async () => {
                    const r = await deletePostAction(post.id);
                    if ("error" in r) setError(r.error);
                    else router.push("/social");
                  });
                }}
              >
                {t("Delete")}
              </button>
            )}
          </div>
        </div>
      </Panel>

      {picking && (
        <MediaPicker
          onClose={() => setPicking(false)}
          onPick={(m) => {
            setMedia((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}
