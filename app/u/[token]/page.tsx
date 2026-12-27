import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, sends } from "@/db/schema";
import { verifyToken } from "@/lib/crypto";
import { customerT } from "@/lib/i18n/server";
import { getActiveProviderRow } from "@/lib/providers";
import { preferencesAction, unsubscribeAction } from "./actions";
import { hiddenPart } from "@/lib/contacts/service";
import { preferencesOf } from "@/lib/contacts/topics";

export async function generateMetadata(): Promise<Metadata> {
  const t = await customerT();
  return { title: { absolute: t("Email preferences") }, robots: { index: false } };
}

// The root layout's <html lang> follows the reader's own language; this page is in the customer language, so it says so here.
function Card({ lang, children }: { lang: string; children: React.ReactNode }) {
  return (
    <main lang={lang} className="grid min-h-full place-items-center bg-mist p-6">
      <div className="w-full max-w-md rounded-2xl bg-surface p-8 text-center shadow-sm">{children}</div>
    </main>
  );
}

/** Public page. Opening it changes nothing; only pressing the button unsubscribes. */
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string; saved?: string }> }) {
  const { token } = await params;
  const { done, saved } = await searchParams;
  const t = await customerT();
  const lang = t.locale;
  const tok = verifyToken(token);
  if (tok?.k !== "u") return <Card lang={lang}><p className="font-semibold">{t("This link is no longer valid.")}</p></Card>;
  if (tok.s === "test")
    return <Card lang={lang}><p className="font-semibold">{t("This was a test email.")}</p><p className="mt-2 text-muted">{t("There is nothing to unsubscribe from.")}</p></Card>;

  const [send] = /^[0-9a-f-]{36}$/i.test(tok.s) ? await db.select({ email: sends.email, contactId: sends.contactId }).from(sends).where(eq(sends.id, tok.s)) : [];
  if (!send) return <Card lang={lang}><p className="font-semibold">{t("This link is no longer valid.")}</p></Card>;
  // Their contact was deleted since: the address is not known any more.
  const nameless = hiddenPart(send.email) !== null;
  if (done)
    return <Card lang={lang}><h1 className="font-display text-2xl font-semibold">{t("You are unsubscribed.")}</h1><p className="mt-2 text-muted">{nameless ? t("You will get no more emails from this sender.") : t("{email} will get no more emails from this sender.", { email: send.email })}</p></Card>;

  const provider = await getActiveProviderRow();
  const sender = provider?.fromName || "";
  const [person] = send.contactId ? await db.select({ status: contacts.status }).from(contacts).where(eq(contacts.id, send.contactId)) : [];
  const choices = person?.status === "subscribed" && send.contactId ? await preferencesOf(send.contactId) : [];
  if (choices.length)
    return (
      <Card lang={lang}>
        <h1 className="font-display text-2xl font-semibold">{sender ? t("Choose what {sender} sends you", { sender }) : t("Choose what this sender sends you")}</h1>
        <p className="mt-2 text-sm text-muted">{send.email}</p>
        {saved && <p role="status" className="mt-4 rounded-lg bg-leaf-soft px-3 py-2 text-sm text-leaf">{t("Saved. You get only what is ticked.")}</p>}
        <form action={preferencesAction} className="mt-6 space-y-3 text-left">
          <input type="hidden" name="token" value={token} />
          {choices.map((c) => (
            <label key={c.id} className="flex items-start gap-3 rounded-xl border border-line p-3">
              <input type="checkbox" name="topic" value={c.id} defaultChecked={c.wanted} className="mt-1 accent-blue" />
              <span>
                <span className="block font-medium">{c.name}</span>
                {c.description && <span className="block text-sm text-muted">{c.description}</span>}
              </span>
            </label>
          ))}
          <button className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90">{t("Save my choices")}</button>
        </form>
        <form action={unsubscribeAction} className="mt-4 border-t border-line pt-4">
          <input type="hidden" name="token" value={token} />
          <button className="text-sm font-medium text-stamp hover:underline">{t("Unsubscribe from everything")}</button>
        </form>
      </Card>
    );
  return (
    <Card lang={lang}>
      <h1 className="font-display text-2xl font-semibold">
        {nameless
          ? sender ? t("Unsubscribe from {sender}?", { sender }) : t("Unsubscribe from this sender?")
          : sender ? t("Unsubscribe {email} from {sender}?", { email: send.email, sender }) : t("Unsubscribe {email} from this sender?", { email: send.email })}
      </h1>
      <form action={unsubscribeAction} className="mt-6">
        <input type="hidden" name="token" value={token} />
        <button className="inline-flex h-10 items-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90">{t("Unsubscribe")}</button>
      </form>
    </Card>
  );
}
