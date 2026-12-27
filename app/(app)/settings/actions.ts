"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";
import { checkActiveProvider, getActiveProvider, saveProvider } from "@/lib/providers";
import { checkHelp, testHelp } from "./provider-help";

export type ProviderFormState = { ok?: string; error?: string; /** Saved, but the provider did not accept the details when asked. */ warning?: string } | null;

const common = {
  fromName: z.string().trim().min(1, m("Add a from name.")).max(100),
  fromEmail: z.string().trim().toLowerCase().email(m("Enter a valid from address.")),
  ratePerSecond: z.coerce.number().int(m("Use a whole number of emails per second.")).min(1, m("Send at least 1 email per second.")).max(1000, m("Use at most 1000 emails per second.")),
};
const schema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("smtp"),
    host: z.string().trim().min(1, m("Enter the SMTP server.")),
    port: z.coerce.number().int().min(1, m("Enter a valid port.")).max(65535, m("Enter a valid port.")),
    secure: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
    user: z.string().trim().default(""),
    password: z.string().default(""),
    ...common,
  }),
  z.object({
    kind: z.literal("ses"),
    region: z.string().trim().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, m("Enter an AWS region such as eu-west-1.")),
    accessKeyId: z.string().trim().min(16, m("Enter the access key ID.")),
    secretAccessKey: z.string().default(""),
    configurationSet: z.string().trim().default(""),
    ...common,
  }),
  z.object({ kind: z.literal("postmark"), serverToken: z.string().trim().default(""), messageStream: z.string().trim().max(100).default("broadcast").transform((s) => s || "broadcast"), ...common }),
  z.object({ kind: z.literal("resend"), apiKey: z.string().trim().default(""), ...common }),
  z.object({ kind: z.literal("mailgun"), domain: z.string().trim().toLowerCase().min(3, m("Enter the sending domain from Mailgun.")).max(253), region: z.enum(["us", "eu"]), apiKey: z.string().trim().default(""), ...common }),
  z.object({ kind: z.literal("sendgrid"), apiKey: z.string().trim().default(""), ...common }),
]);

export async function saveProviderAction(_: ProviderFormState, form: FormData): Promise<ProviderFormState> {
  await requireUser("manage");
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? m("Check the fields.") };
  try {
    await saveProvider(parsed.data);
  } catch (e) {
    // A missing password or key is said in plain words ("Enter the …"). Anything else is ours, and may quote the database.
    if (e instanceof Error && /^Enter the /.test(e.message)) return { error: e.message };
    console.error("[mail provider] could not save:", e instanceof Error ? ((e.cause as Error | undefined)?.message ?? e.name) : "error");
    return { error: m("Could not save. Nothing was changed. Try again, and if it keeps failing, the reason is in the server's log.") };
  }
  const warning = await checkActiveProvider();
  revalidatePath("/settings");
  if (!warning) return { ok: m("Saved.") };
  const t = await getT();
  return { ok: m("Saved."), warning: `${t("Saved, but the check of these details failed.")} ${checkHelp(t, parsed.data.kind, warning)}` };
}

export async function sendTestEmailAction(): Promise<ProviderFormState> {
  const owner = await requireUser("manage");
  const active = await getActiveProvider();
  if (!active) return { error: m("Connect a mail provider in Settings first.") };
  const t = await getT();
  const body = t("This is a test from Inboxmill. Your mail provider works.");
  const r = await active.provider.send({
    to: owner.email,
    subject: t("Inboxmill test email"),
    html: `<p>${body}</p>`,
    text: body,
    headers: {},
  });
  if (!r.ok) return { error: testHelp(t, active.kind, r) };
  // It also cleared a failed check, which the page may still show.
  revalidatePath("/settings");
  return { ok: t("Sent to {email}. Check your inbox.", { email: owner.email }) };
}
