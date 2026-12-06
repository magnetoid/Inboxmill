import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { readSetting, writeSetting } from "@/lib/channels/settings";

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

/** Saves where this app's Janus runs and the key of its API. An empty key keeps the saved one. */
export async function saveJanusSettings(input: { url: string; apiKey: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  let url: URL;
  try {
    url = new URL(String(input.url ?? "").trim());
  } catch {
    return { ok: false, error: "Enter the address where Janus runs, for example http://127.0.0.1:8643." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: "The address must start with http:// or https://." };
  const before = await readSetting<Stored>("janus");
  const plain = String(input.apiKey ?? "").trim();
  if (!plain && !before?.key) return { ok: false, error: "Enter the key of Janus's API (API_SERVER_KEY in Janus's settings)." };
  await writeSetting("janus", { url: url.href.replace(/\/+$/, ""), key: plain ? encryptSecret(plain) : before!.key });
  return { ok: true };
}

export async function removeJanus(): Promise<void> {
  await db.delete(settings).where(eq(settings.key, "janus"));
}
