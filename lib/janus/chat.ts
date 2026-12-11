// Server-side: passes the owner's message to this app's Janus and streams the reply text back.
// Janus's key stays here. The browser only ever gets the reply text or an error message.
import { randomUUID } from "node:crypto";
import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { janusMessages } from "@/db/schema";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { janusCredentials } from "./settings";

export type JanusMessage = { id: string; role: "you" | "janus"; text: string; error: boolean; at: Date };

/** Shown when Janus ends a reply without a word. A Janus with no model set up does exactly that. */
export const NO_WORDS = m("Janus finished without saying anything. This usually means Janus has no model set up, or its model key is not accepted. Check Janus's own settings and its log.");
const STOPPED = m("(The reply stopped before it finished.)");
/** Added to a reply that ended before Janus said it was finished. */
export const CUT_OFF = `\n\n${STOPPED}`;
const MAX_TEXT = 20_000;
const SHOWN = 200;

/** What Janus is told at the start of every message. */
export const INSTRUCTIONS =
  "You are Janus, working inside Inboxmill, the owner's email and messaging app for their online shop. " +
  "You are talking with the owner in the app's chat. Work through the Inboxmill tools you have: look things up before you answer, and say plainly what you did and what you could not do. " +
  "Use plain words and short answers. Amounts, counts and names come from the tools, never from memory.";

async function sessionId(): Promise<string> {
  const s = await readSetting<{ sessionId: string }>("janus_chat");
  if (s?.sessionId) return s.sessionId;
  const fresh = randomUUID();
  await writeSetting("janus_chat", { sessionId: fresh });
  return fresh;
}

/** The conversation on screen: the latest messages of the current chat, oldest first. */
export async function conversation(): Promise<JanusMessage[]> {
  const s = await readSetting<{ sessionId: string }>("janus_chat");
  if (!s?.sessionId) return [];
  const rows = await db.select().from(janusMessages).where(eq(janusMessages.sessionId, s.sessionId)).orderBy(desc(janusMessages.createdAt), desc(janusMessages.id)).limit(SHOWN);
  return rows.reverse().map((r) => ({ id: r.id, role: r.role, text: r.text, error: r.error, at: r.createdAt }));
}

/** Starts a new chat. Janus begins without the earlier conversation; the old one is removed from the app. */
export async function newConversation(): Promise<void> {
  const s = await readSetting<{ sessionId: string }>("janus_chat");
  if (s?.sessionId) await db.delete(janusMessages).where(eq(janusMessages.sessionId, s.sessionId));
  await writeSetting("janus_chat", { sessionId: randomUUID() });
}

/**
 * The reply text from Janus's event stream. Other events, such as janus.tool.progress, are skipped.
 * Returns true when the stream ended with `data: [DONE]`.
 */
export async function* replyText(body: ReadableStream<Uint8Array>): AsyncGenerator<string, boolean> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true }).replace(/\r\n/g, "\n");
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let name = "message";
      const data: string[] = [];
      for (const line of event.split("\n")) {
        if (line.startsWith("event:")) name = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (name !== "message" || data.length === 0) continue;
      const payload = data.join("\n");
      if (payload === "[DONE]") return true;
      try {
        const content = JSON.parse(payload)?.choices?.[0]?.delta?.content;
        if (typeof content === "string" && content) yield content;
      } catch {
        // Not a chunk the chat shows.
      }
    }
  }
  return false;
}

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** Sends one message to Janus. The answer is a text stream for the browser, or JSON `{ error }` with a plain sentence. */
export async function askJanus(raw: string): Promise<Response> {
  // Only Inboxmill's own words are in the owner's language. What Janus says, and what it is told, is left as it is.
  const t = await getT();
  const noWords = t(NO_WORDS);
  const cutOff = `\n\n${t(STOPPED)}`;
  const text = String(raw ?? "").trim();
  if (!text) return refuse(400, t("Type a message first."));
  if (text.length > MAX_TEXT) return refuse(400, t("That message is too long. Keep it under 20,000 characters."));
  const janus = await janusCredentials();
  if (!janus) return refuse(503, t("Janus is not connected yet. Connect it in Settings."));

  const session = await sessionId();
  await db.insert(janusMessages).values({ sessionId: session, role: "you", text });
  const save = (reply: string, error = false) => db.insert(janusMessages).values({ sessionId: session, role: "janus", text: reply, error });
  const fail = async (message: string) => {
    await save(message, true);
    return refuse(502, message);
  };

  let answer: Response;
  try {
    answer = await fetch(`${janus.url}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${janus.apiKey}`, "Content-Type": "application/json", "X-Janus-Session-Id": session },
      body: JSON.stringify({ model: "janus-agent", stream: true, messages: [{ role: "system", content: INSTRUCTIONS }, { role: "user", content: text }] }),
    });
  } catch {
    return fail(t("Janus can't be reached at {url}. Check that it is running.", { url: janus.url }));
  }
  if (answer.status === 401 || answer.status === 403) return fail(t("Janus did not accept the key. Check the key in Settings."));
  if (!answer.ok || !answer.body) {
    let message = answer.statusText || t("no reason given");
    try {
      const body = await answer.json();
      if (typeof body?.error?.message === "string") message = body.error.message.slice(0, 300);
    } catch {
      // Keep the status text.
    }
    return fail(t("Janus refused the request ({status}): {message}", { status: answer.status, message }));
  }

  const replies = replyText(answer.body);
  const encoder = new TextEncoder();
  let whole = "";
  let saved = false;
  const finish = async (complete: boolean) => {
    if (saved) return;
    saved = true;
    if (!complete) whole += cutOff;
    await save(whole, whole === noWords);
  };
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await replies.next();
        if (!next.done) {
          // Janus often opens a reply with empty lines, for example after it used a tool.
          const piece = whole ? next.value : next.value.trimStart();
          whole += piece;
          if (piece) controller.enqueue(encoder.encode(piece));
          return;
        }
        if (!next.value) controller.enqueue(encoder.encode(cutOff));
        else if (!whole.trim()) {
          whole = noWords;
          controller.enqueue(encoder.encode(noWords));
        }
        await finish(next.value);
      } catch {
        controller.enqueue(encoder.encode(cutOff));
        await finish(false);
      }
      controller.close();
    },
    // The owner left the page mid-reply: keep what arrived, marked as unfinished.
    async cancel() {
      await replies.return(false);
      await finish(false);
    },
  });
  return new Response(stream, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
