import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sends } from "@/db/schema";
import { verifyToken } from "@/lib/crypto";
import { getActiveProviderRow } from "@/lib/providers";
import { unsubscribeAction } from "./actions";

export const metadata = { title: "Unsubscribe", robots: { index: false } };

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-full place-items-center bg-mist p-6">
      <div className="w-full max-w-md rounded-2xl bg-surface p-8 text-center shadow-sm">{children}</div>
    </main>
  );
}

/** Public page. Opening it changes nothing; only pressing the button unsubscribes. */
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  const { done } = await searchParams;
  const t = verifyToken(token);
  if (t?.k !== "u") return <Card><p className="font-semibold">This link is no longer valid.</p></Card>;
  if (t.s === "test")
    return <Card><p className="font-semibold">This was a test email.</p><p className="mt-2 text-muted">There is nothing to unsubscribe from.</p></Card>;

  const [send] = /^[0-9a-f-]{36}$/i.test(t.s) ? await db.select({ email: sends.email }).from(sends).where(eq(sends.id, t.s)) : [];
  if (!send) return <Card><p className="font-semibold">This link is no longer valid.</p></Card>;
  if (done)
    return <Card><h1 className="font-display text-2xl font-semibold">You are unsubscribed.</h1><p className="mt-2 text-muted">{send.email} will get no more emails from this sender.</p></Card>;

  const provider = await getActiveProviderRow();
  return (
    <Card>
      <h1 className="font-display text-2xl font-semibold">
        Unsubscribe {send.email} from {provider?.fromName || "this sender"}?
      </h1>
      <form action={unsubscribeAction} className="mt-6">
        <input type="hidden" name="token" value={token} />
        <button className="inline-flex h-10 items-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90">Unsubscribe</button>
      </form>
    </Card>
  );
}
