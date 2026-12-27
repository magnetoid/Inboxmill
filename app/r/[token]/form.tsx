"use client";

import { useId, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { AUTHOR_MAX, PHOTO_MB, PHOTOS, TEXT_MAX, TITLE_MAX } from "@/lib/reviews/types";

export type Thanked = { code: string; until: string };
type Picture = { id: string; url: string };
type Mine = { rating: number; title: string; text: string; author: string; status: string; pictures: Picture[] };
type Item = { product: string; name: string; image: string | null; mine: Mine | null };

const field = "w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-[15px]";
const SAY = [m("Bad"), m("Not good"), m("All right"), m("Good"), m("Very good")];

function Stars({ name, value, onChange }: { name: string; value: number; onChange: (n: number) => void }) {
  const t = useT();
  const [over, setOver] = useState(0);
  const lit = over || value;
  return (
    <fieldset>
      <legend className="sr-only">{t("Stars for {product}", { product: name })}</legend>
      <div className="flex items-center gap-1" onMouseLeave={() => setOver(0)}>
        {SAY.map((word, i) => (
          <label key={word} onMouseEnter={() => setOver(i + 1)} className="cursor-pointer rounded-lg p-1 has-focus-visible:outline-2 has-focus-visible:outline-blue">
            <input type="radio" name="rating" value={i + 1} checked={value === i + 1} onChange={() => onChange(i + 1)} className="sr-only" />
            <span className="sr-only">{t("{n, plural, one {# star} other {# stars}}, {word}", { n: i + 1, word: t(word) })}</span>
            {/* An outline, not only another colour: both must be seen, and told apart, in poor light too. */}
            <span aria-hidden className={`block text-[34px] leading-none ${i < lit ? "text-[#e8a317]" : "text-muted"}`}>{i < lit ? "★" : "☆"}</span>
          </label>
        ))}
        <span aria-hidden className="ml-2 text-sm text-muted">{lit ? t(SAY[lit - 1]) : ""}</span>
      </div>
    </fieldset>
  );
}

function One({ item, token, name, stars, open, onThanks }: { item: Item; token: string; name: string; stars: number; open: boolean; onThanks: (t: Thanked) => void }) {
  const t = useT();
  const id = useId();
  const [mine, setMine] = useState(item.mine);
  const [rating, setRating] = useState(stars || item.mine?.rating || 0);
  const [editing, setEditing] = useState(open || (!item.mine && !!stars));
  const [kept, setKept] = useState<Picture[]>(item.mine?.pictures ?? []);
  const [added, setAdded] = useState<{ file: File; url: string }[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = (files: FileList | null) => {
    const list = [...(files ?? [])].slice(0, PHOTOS - kept.length - added.length);
    if (list.some((f) => f.size > PHOTO_MB * 1024 * 1024)) return setError(t("A picture can be at most {mb} MB.", { mb: PHOTO_MB }));
    setError(null);
    setAdded([...added, ...list.map((file) => ({ file, url: URL.createObjectURL(file) }))]);
  };
  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    if (!rating) return setError(t("Choose how many stars you give."));
    data.set("product", item.product);
    data.set("rating", String(rating));
    data.delete("photo");
    for (const a of added) data.append("photo", a.file);
    for (const k of kept) data.append("keep", k.id);
    setPending(true);
    setError(null);
    try {
      const r = await fetch(`/api/reviews/${token}`, { method: "POST", body: data });
      const said = (await r.json()) as { ok?: true; status: string; error?: string; thanks: Thanked | null };
      if (!said.ok) return setError(said.error || t("Something went wrong. Try again."));
      setMine({ rating, title: String(data.get("title") ?? ""), text: String(data.get("text") ?? ""), author: String(data.get("author") ?? ""), status: said.status, pictures: [] });
      setEditing(false);
      if (said.thanks) onThanks(said.thanks);
    } catch {
      setError(t("Something went wrong. Try again."));
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="rounded-2xl bg-surface p-5 shadow-sm" aria-label={item.name}>
      <div className="flex items-center gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {item.image && <img src={item.image} alt="" className="size-16 shrink-0 rounded-lg object-cover" />}
        <h2 className="min-w-0 flex-1 font-semibold">{item.name}</h2>
      </div>
      {mine && !editing ? (
        <div className="mt-4">
          <p role="status" className="rounded-lg bg-leaf-soft px-3 py-2 text-sm text-leaf">
            {mine.status === "published" ? t("Thank you. Your review is on our site.") : t("Thank you. We have your review and will read it soon.")}
          </p>
          <button type="button" onClick={() => setEditing(true)} className="mt-3 text-sm font-medium text-blue hover:underline">{t("Change my review")}</button>
        </div>
      ) : (
        <form onSubmit={send} className="mt-3 space-y-4">
          <Stars
            name={item.name}
            value={rating}
            onChange={(n) => {
              setRating(n);
              setEditing(true);
            }}
          />
          {editing && (
            <>
              <label className="block text-sm font-medium" htmlFor={`${id}-title`}>{t("In a few words")}
                <input id={`${id}-title`} name="title" maxLength={TITLE_MAX} defaultValue={mine?.title} className={`${field} mt-1 font-normal`} />
              </label>
              <label className="block text-sm font-medium" htmlFor={`${id}-text`}>{t("What is good, and what is not?")}
                <textarea id={`${id}-text`} name="text" rows={4} maxLength={TEXT_MAX} defaultValue={mine?.text} className={`${field} mt-1 font-normal`} />
              </label>
              <div>
                <p className="text-sm font-medium">{t("Pictures")}</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {[...kept.map((k) => ({ key: k.id, url: k.url, drop: () => setKept(kept.filter((x) => x !== k)) })), ...added.map((a) => ({ key: a.url, url: a.url, drop: () => setAdded(added.filter((x) => x !== a)) }))].map((p) => (
                    <span key={p.key} className="relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p.url} alt="" className="size-20 rounded-lg object-cover" />
                      <button type="button" aria-label={t("Take this picture away")} onClick={p.drop} className="absolute -right-1.5 -top-1.5 grid size-6 place-items-center rounded-full bg-ink text-white"><X size={14} /></button>
                    </span>
                  ))}
                  {kept.length + added.length < PHOTOS && (
                    <label className="grid size-20 cursor-pointer place-items-center rounded-lg border border-dashed border-line text-muted hover:bg-mist has-focus-visible:outline-2 has-focus-visible:outline-blue">
                      <ImagePlus size={22} aria-hidden />
                      <span className="sr-only">{t("Add a picture")}</span>
                      <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
                    </label>
                  )}
                </div>
              </div>
              <label className="block text-sm font-medium" htmlFor={`${id}-author`}>{t("Name to show")}
                <input id={`${id}-author`} name="author" maxLength={AUTHOR_MAX} defaultValue={mine?.author ?? name} className={`${field} mt-1 font-normal`} />
              </label>
              <p className="text-[13px] text-muted">{t("Your stars, words, pictures and this name can be shown on our site and in our emails.")}</p>
            </>
          )}
          {error && <p role="alert" className="text-sm text-stamp">{error}</p>}
          {editing && <button disabled={pending} className="inline-flex h-11 items-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90 disabled:opacity-50">{pending ? t("Sending") : t("Send review")}</button>}
        </form>
      )}
    </li>
  );
}

export function Reviews({ token, name, items, thanked, open, stars }: { token: string; name: string; items: Item[]; thanked: Thanked | null; /** The product whose stars were clicked in the email. */ open: string; stars: number }) {
  const t = useT();
  const [thanks, setThanks] = useState(thanked);
  return (
    <>
      {thanks && (
        <div role="status" className="mx-auto mt-6 rounded-2xl border-2 border-dashed border-ink bg-surface p-5 text-center">
          <p className="text-sm">{t("Thank you. This code is for your next order:")}</p>
          <p className="mt-1 font-mono text-2xl font-bold tracking-wide">{thanks.code}</p>
          <p className="mt-1 text-[13px] text-muted">{t("Works once, until {date}.", { date: thanks.until })}</p>
        </div>
      )}
      <ul className="mt-6 space-y-4">
        {items.map((i) => (
          <One key={i.product} item={i} token={token} name={name} open={!!open && i.product === open} stars={i.product === open ? stars : 0} onThanks={setThanks} />
        ))}
      </ul>
    </>
  );
}
