import { createVerify } from "node:crypto";
import { noteProviderNotification, recordBounce } from "./events";

export type SnsMessage = {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
};

/** The exact text Amazon SNS signs, per its documentation. */
export function snsStringToSign(m: SnsMessage): string {
  const keys =
    m.Type === "Notification"
      ? (["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"] as const)
      : (["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"] as const);
  return keys.filter((k) => m[k] !== undefined).map((k) => `${k}\n${m[k]}\n`).join("");
}

function amazonUrl(raw: string | undefined, host: RegExp): URL | null {
  try {
    const u = new URL(raw ?? "");
    return u.protocol === "https:" && host.test(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

/** Checks the message really comes from Amazon SNS. The certificate is only fetched from an SNS host. */
export async function verifySnsMessage(msg: SnsMessage, fetchCert: (url: string) => Promise<string>): Promise<boolean> {
  const certUrl = amazonUrl(msg.SigningCertURL, /^sns\.[a-z0-9-]+\.amazonaws\.com$/);
  if (!certUrl || !certUrl.pathname.endsWith(".pem")) return false;
  if (typeof msg.Signature !== "string" || !["1", "2"].includes(msg.SignatureVersion)) return false;
  try {
    const cert = await fetchCert(certUrl.toString());
    return createVerify(msg.SignatureVersion === "1" ? "RSA-SHA1" : "RSA-SHA256").update(snsStringToSign(msg)).verify(cert, msg.Signature, "base64");
  } catch {
    return false;
  }
}

type SesEvent = {
  eventType?: string;
  notificationType?: string;
  mail?: { messageId?: string };
  bounce?: { bounceType?: string; bouncedRecipients?: { emailAddress?: string; diagnosticCode?: string }[] };
  complaint?: { complainedRecipients?: { emailAddress?: string }[] };
};

const certCache = new Map<string, string>();
async function defaultFetchCert(url: string) {
  const hit = certCache.get(url);
  if (hit) return hit;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error("certificate fetch failed");
  const pem = await res.text();
  certCache.set(url, pem);
  return pem;
}

/** Handles one SNS delivery: confirms the subscription, or applies SES bounces and complaints. */
export async function handleSns(
  msg: SnsMessage,
  deps: { fetchCert?: (url: string) => Promise<string>; fetchUrl?: (url: string) => Promise<void> } = {},
): Promise<Response> {
  if (!msg || typeof msg !== "object" || typeof msg.Type !== "string") return new Response("Bad request", { status: 400 });
  if (!(await verifySnsMessage(msg, deps.fetchCert ?? defaultFetchCert))) return new Response("Signature check failed", { status: 403 });

  if (msg.Type === "SubscriptionConfirmation") {
    const url = amazonUrl(msg.SubscribeURL, /^sns\.[a-z0-9-]+\.amazonaws\.com$/);
    if (!url) return new Response("Bad subscribe address", { status: 400 });
    await (deps.fetchUrl ?? (async (u: string) => void (await fetch(u, { signal: AbortSignal.timeout(10_000) }))))(url.toString());
    await noteProviderNotification();
    return new Response("", { status: 200 });
  }
  if (msg.Type !== "Notification") return new Response("", { status: 200 });

  let event: SesEvent;
  try {
    event = JSON.parse(msg.Message);
  } catch {
    return new Response("", { status: 200 });
  }
  await noteProviderNotification();
  const kind = (event.eventType ?? event.notificationType ?? "").toLowerCase();
  const messageId = event.mail?.messageId;
  if (!messageId) return new Response("", { status: 200 });
  if (kind === "bounce") {
    const permanent = event.bounce?.bounceType === "Permanent";
    for (const r of event.bounce?.bouncedRecipients ?? []) if (r.emailAddress) await recordBounce(r.emailAddress, messageId, "bounce", { permanent, detail: r.diagnosticCode });
  } else if (kind === "complaint") {
    for (const r of event.complaint?.complainedRecipients ?? []) if (r.emailAddress) await recordBounce(r.emailAddress, messageId, "complaint");
  }
  return new Response("", { status: 200 });
}
