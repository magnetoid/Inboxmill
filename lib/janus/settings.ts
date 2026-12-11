import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { m } from "@/lib/i18n/translate";

type Stored = { url: string; key: string };

/** What the screens may see: never the key. */
export async function getJanusSettings(): Promise<{ url: string; hasKey: boolean }> {
  const s = await readSetting<Stored>("janus");
  return { url: s?.url ?? "", hasKey: !!s?.key };
}

/** For talking to Janus only. */
export async function janusCredentials(): Promise<{ url: string; apiKey: string } | null> {
  const s = await readSetting<Stored>("janus");
  return s?.key ? { url: s.url, apiKey: decryptSecret(s.key) } : null;
}

/** Saves where this app's Janus runs and the key of its API. An empty key keeps the saved one while the address stays the same. */
export async function saveJanusSettings(input: { url: string; apiKey: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  let url: URL;
  try {
    url = new URL(String(input.url ?? "").trim());
  } catch {
    return { ok: false, error: m("Enter the address where Janus runs, for example http://127.0.0.1:8643.") };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: m("The address must start with http:// or https://.") };
  if (url.username || url.password) return { ok: false, error: m("Leave the username and password out of the address.") };
  const address = url.href.replace(/\/+$/, "");
  const before = await readSetting<Stored>("janus");
  const plain = String(input.apiKey ?? "").trim();
  if (!plain && !before?.key) return { ok: false, error: m("Enter the key of Janus's API (API_SERVER_KEY in Janus's settings).") };
  // The saved key belongs to the saved address; it is never sent anywhere else.
  if (!plain && before!.url !== address) return { ok: false, error: m("The address changed. Enter Janus's key again.") };
  await writeSetting("janus", { url: address, key: plain ? encryptSecret(plain) : before!.key });
  return { ok: true };
}

export async function removeJanus(): Promise<void> {
  await db.delete(settings).where(eq(settings.key, "janus"));
}
