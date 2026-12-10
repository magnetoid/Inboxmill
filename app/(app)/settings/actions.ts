"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import { getActiveProvider, saveProvider } from "@/lib/providers";

export type ProviderFormState = { ok?: string; error?: string } | null;

const common = {
  fromName: z.string().trim().min(1, "Add a from name.").max(100),
  fromEmail: z.string().trim().toLowerCase().email("Enter a valid from address."),
  ratePerSecond: z.coerce.number().int("Use a whole number of emails per second.").min(1, "Send at least 1 email per second.").max(1000, "Use at most 1000 emails per second."),
};
const schema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("smtp"),
    host: z.string().trim().min(1, "Enter the SMTP server."),
    port: z.coerce.number().int().min(1, "Enter a valid port.").max(65535, "Enter a valid port."),
    secure: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
    user: z.string().trim().default(""),
    password: z.string().default(""),
    ...common,
  }),
  z.object({
    kind: z.literal("ses"),
    region: z.string().trim().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Enter an AWS region such as eu-west-1."),
    accessKeyId: z.string().trim().min(16, "Enter the access key ID."),
    secretAccessKey: z.string().default(""),
    configurationSet: z.string().trim().default(""),
    ...common,
  }),
  z.object({ kind: z.literal("postmark"), serverToken: z.string().trim().default(""), messageStream: z.string().trim().max(100).default("broadcast").transform((s) => s || "broadcast"), ...common }),
  z.object({ kind: z.literal("resend"), apiKey: z.string().trim().default(""), ...common }),
  z.object({ kind: z.literal("mailgun"), domain: z.string().trim().toLowerCase().min(3, "Enter the sending domain from Mailgun.").max(253), region: z.enum(["us", "eu"]), apiKey: z.string().trim().default(""), ...common }),
  z.object({ kind: z.literal("sendgrid"), apiKey: z.string().trim().default(""), ...common }),
]);

export async function saveProviderAction(_: ProviderFormState, form: FormData): Promise<ProviderFormState> {
  await requireUser("manage");
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  try {
    await saveProvider(parsed.data);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not save." };
  }
  revalidatePath("/settings");
  return { ok: "Saved." };
}

export async function sendTestEmailAction(): Promise<ProviderFormState> {
  const owner = await requireUser("manage");
  const active = await getActiveProvider();
  if (!active) return { error: "Connect a mail provider in Settings first." };
  const r = await active.provider.send({
    to: owner.email,
    subject: "Inboxmill test email",
    html: "<p>This is a test from Inboxmill. Your mail provider works.</p>",
    text: "This is a test from Inboxmill. Your mail provider works.",
    headers: {},
  });
  return r.ok ? { ok: `Sent to ${owner.email}. Check your inbox.` } : { error: r.error };
}
