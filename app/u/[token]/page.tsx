import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, sends } from "@/db/schema";
import { verifyToken } from "@/lib/crypto";
import { getActiveProviderRow } from "@/lib/providers";
import { preferencesAction, unsubscribeAction } from "./actions";
import { preferencesOf } from "@/lib/contacts/topics";

export const metadata = { title: "Email preferences", robots: { index: false } };

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-full place-items-center bg-mist p-6">
      <div className="w-full max-w-md rounded-2xl bg-surface p-8 text-center shadow-sm">{children}</div>
    </main>
  );
}

/** Public page. Opening it changes nothing; only pressing the button unsubscribes. */
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string; saved?: string }> }) {
  const { token } = await params;
  const { done, saved } = await searchParams;
  const t = verifyToken(token);
  if (t?.k !== "u") return <Card><p className="font-semibold">This link is no longer valid.</p></Card>;
  if (t.s === "test")
    return <Card><p className="font-semibold">This was a test email.</p><p className="mt-2 text-muted">There is nothing to unsubscribe from.</p></Card>;

  const [send] = /^[0-9a-f-]{36}$/i.test(t.s) ? await db.select({ email: sends.email, contactId: sends.contactId }).from(sends).where(eq(sends.id, t.s)) : [];
  if (!send) return <Card><p className="font-semibold">This link is no longer valid.</p></Card>;
  if (done)
    return <Card><h1 className="font-display text-2xl font-semibold">You are unsubscribed.</h1><p className="mt-2 text-muted">{send.email} will get no more emails from this sender.</p></Card>;

  const provider = await getActiveProviderRow();
  const sender = provider?.fromName || "this sender";
  const [person] = send.contactId ? await db.select({ status: contacts.status }).from(contacts).where(eq(contacts.id, send.contactId)) : [];
  const choices = person?.status === "subscribed" && send.contactId ? await preferencesOf(send.contactId) : [];
  if (choices.length)
    return (
      <Card>
        <h1 className="font-display text-2xl font-semibold">Choose what {sender} sends you</h1>
        <p className="mt-2 text-sm text-muted">{send.email}</p>
        {saved && <p role="status" className="mt-4 rounded-lg bg-leaf-soft px-3 py-2 text-sm text-leaf">Saved. You get only what is ticked.</p>}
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
          <button className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90">Save my choices</button>
        </form>
        <form action={unsubscribeAction} className="mt-4 border-t border-line pt-4">
          <input type="hidden" name="token" value={token} />
          <button className="text-sm font-medium text-stamp hover:underline">Unsubscribe from everything</button>
        </form>
      </Card>
    );
  return (
    <Card>
      <h1 className="font-display text-2xl font-semibold">
        Unsubscribe {send.email} from {sender}?
      </h1>
      <form action={unsubscribeAction} className="mt-6">
        <input type="hidden" name="token" value={token} />
        <button className="inline-flex h-10 items-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90">Unsubscribe</button>
      </form>
    </Card>
  );
}
