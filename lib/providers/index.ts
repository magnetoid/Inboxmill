import { eq } from "drizzle-orm";
import { db } from "@/db";
import { providers } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { createSmtpProvider } from "./smtp";
import { createSesProvider } from "./ses";
import type { MailProvider, ProviderInput } from "./types";

export type { MailProvider, OutgoingEmail, ProviderInput, SendResult } from "./types";

type SaveInput = ProviderInput & { fromName: string; fromEmail: string; ratePerSecond: number };

/** Settings safe to show on screen; the secret never leaves this module. */
function publicConfig(input: ProviderInput): Record<string, unknown> {
  if (input.kind === "smtp") return { host: input.host, port: input.port, secure: input.secure, user: input.user };
  return { region: input.region, accessKeyId: input.accessKeyId, configurationSet: input.configurationSet ?? "" };
}

/**
 * Saves the provider and makes it the active one. An empty password or secret key keeps
 * the one already saved for the same kind of provider; SMTP with no username saves without one.
 */
export async function saveProvider(input: SaveInput): Promise<void> {
  const plain = input.kind === "smtp" ? input.password : input.secretAccessKey;
  await db.transaction(async (tx) => {
    let secret: string;
    if (plain) secret = encryptSecret(plain);
    // An SMTP server with no username needs no login (a local relay, Mailpit).
    else if (input.kind === "smtp" && !input.user) secret = encryptSecret("");
    else {
      const [current] = await tx.select().from(providers).where(eq(providers.active, true));
      if (current?.kind !== input.kind) throw new Error(input.kind === "smtp" ? "Enter the SMTP password." : "Enter the secret access key.");
      secret = current.secret;
    }
    await tx.update(providers).set({ active: false }).where(eq(providers.active, true));
    await tx.insert(providers).values({
      kind: input.kind,
      config: publicConfig(input),
      secret,
      fromName: input.fromName,
      fromEmail: input.fromEmail,
      ratePerSecond: Math.max(1, Math.min(1000, Math.round(input.ratePerSecond))),
      active: true,
    });
  });
}

export async function getActiveProviderRow() {
  const [row] = await db.select().from(providers).where(eq(providers.active, true));
  return row ?? null;
}

/** `keepOpen` reuses one SMTP connection between sends; the caller must call `provider.close()` when done. */
export async function getActiveProvider(opts: { keepOpen?: boolean } = {}): Promise<{ provider: MailProvider; fromName: string; fromEmail: string; ratePerSecond: number; kind: "smtp" | "ses" } | null> {
  const row = await getActiveProviderRow();
  if (!row) return null;
  const c = row.config as Record<string, never>;
  const sender = { fromName: row.fromName, fromEmail: row.fromEmail };
  const secret = decryptSecret(row.secret);
  const provider =
    row.kind === "smtp"
      ? createSmtpProvider({ kind: "smtp", host: c.host, port: c.port, secure: c.secure, user: c.user, password: secret }, sender, opts)
      : createSesProvider({ kind: "ses", region: c.region, accessKeyId: c.accessKeyId, secretAccessKey: secret, configurationSet: c.configurationSet }, sender);
  return { provider, kind: row.kind, fromName: row.fromName, fromEmail: row.fromEmail, ratePerSecond: row.ratePerSecond };
}
