"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import type { PostDrafts } from "@/lib/email/new-posts";
import { savePostDraftsAction } from "./blog-actions";
import { useT } from "@/components/i18n";

/** The start of a web address: the same in every language. */
const WEB = "https://";

/** A draft campaign for each new post on the blog. */
export function BlogPanel({ view, templates }: { view: PostDrafts; templates: { id: string; name: string }[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-5">
      <p className="max-w-[60ch] break-words text-[13.5px] text-muted">
        {view.on ? t("Each new post on {feed} becomes a draft campaign within the hour. You read it and send it yourself.", { feed: view.feed }) : t("Inboxmill can write a draft campaign for each new post on your blog. It never sends one by itself.")}
      </p>
      <button type="button" className={quiet} onClick={() => setOpen(true)} aria-label={t("Change the drafts for new blog posts")}>
        {view.on ? t("Change") : t("Set up")}
      </button>
      {open && <BlogDialog view={view} templates={templates} onClose={() => setOpen(false)} />}
    </div>
  );
}

function BlogDialog({ view, templates, onClose }: { view: PostDrafts; templates: { id: string; name: string }[]; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [v, setV] = useState<PostDrafts>({ ...view, on: true });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = (next: PostDrafts) =>
    start(async () => {
      setError(null);
      const r = await savePostDraftsAction(next);
      if ("error" in r) return setError(r.error);
      router.refresh();
      onClose();
    });
  return (
    <Dialog label={t("Drafts for new blog posts")} title={t("Drafts for new blog posts")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save(v);
        }}
      >
        <label className="block text-[13px] font-medium">
          {t("Address of your blog")}
          <input required className={`${field} mt-1`} placeholder={WEB} value={v.feed} onChange={(e) => setV({ ...v, feed: e.target.value })} />
          <span className="mt-1 block text-xs font-normal text-muted">{t("The blog's own page, or its RSS feed.")}</span>
        </label>
        <label className="block text-[13px] font-medium">
          {t("Start from the template")}
          <select className={`${field} mt-1`} value={v.templateId ?? ""} onChange={(e) => setV({ ...v, templateId: e.target.value || null })}>
            <option value="">{t("None: the post alone")}</option>
            {templates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs font-normal text-muted">{t("The post takes the place of the template's “Blog posts” block, or comes at its end.")}</span>
        </label>
        <p className="rounded-xl bg-mist px-3 py-2.5 text-[13px]">{t("Posts that are on the blog now get no draft, only those that come later.")}</p>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {view.on && <button type="button" className={`${quiet} mr-auto`} disabled={pending} onClick={() => save({ ...view, on: false })}>{t("Turn off")}</button>}
          <button type="button" className={quiet} onClick={onClose}>{t("Cancel")}</button>
          <button type="submit" className={primary} disabled={pending}>{pending ? t("Saving") : t("Save")}</button>
        </div>
      </form>
    </Dialog>
  );
}
