import { redirect } from "next/navigation";
import { pendingConnect, syncAccounts } from "@/lib/social/accounts";
import { NotAllowed, requireUser } from "@/lib/session";

/** Where the network's login page sends the owner back to. What it adds to the address is not trusted: Zernio is asked. */
export async function GET() {
  try {
    await requireUser("manage");
  } catch (e) {
    if (e instanceof NotAllowed) redirect("/social");
    throw e;
  }
  const c = await pendingConnect();
  await syncAccounts();
  redirect(c?.status === "awaiting_selection" ? "/social?choose=1" : c && c.status !== "connected" ? "/social?failed=1" : "/social?connected=1");
}
