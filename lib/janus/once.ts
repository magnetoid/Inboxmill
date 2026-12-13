// One question to Janus, in a conversation of its own that the owner's chat does not see.
import { randomUUID } from "node:crypto";
import { m } from "@/lib/i18n/translate";
import { replyText } from "./chat";
import { janusCredentials } from "./settings";

const TIMEOUT_MS = 90_000;
const NO_ANSWER = m("Janus did not answer. Try again in a moment.");
type Said = { role: "system" | "user" | "assistant"; content: string };

/**
 * Asks until `read` can use the answer, twice at most. `read` gets what Janus said and gives the value, or says in English what was
 * wrong with it, which Janus is told.
 */
export async function askJanus<V>(system: string, question: string, read: (said: string) => Promise<{ value: V } | { wrong: string }>, notUnderstood: string): Promise<{ ok: true; value: V } | { ok: false; error: string }> {
  const janus = await janusCredentials();
  if (!janus) return { ok: false, error: m("Janus is not connected yet. Connect it in Settings.") };
  const messages: Said[] = [
    { role: "system", content: system },
    { role: "user", content: question },
  ];
  const session = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    let said = "";
    try {
      const answer = await fetch(`${janus.url}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${janus.apiKey}`, "Content-Type": "application/json", "X-Janus-Session-Id": session },
        body: JSON.stringify({ model: "janus-agent", stream: true, messages }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (answer.status === 401 || answer.status === 403) return { ok: false, error: m("Janus did not accept the key. Check the key in Settings.") };
      if (!answer.ok || !answer.body) return { ok: false, error: NO_ANSWER };
      for await (const piece of replyText(answer.body)) said += piece;
    } catch {
      return { ok: false, error: NO_ANSWER };
    }
    const got = await read(said);
    if ("value" in got) return { ok: true, value: got.value };
    messages.push({ role: "assistant", content: said.slice(0, 4000) || "(nothing)" }, { role: "user", content: `${got.wrong} Answer again, with only the corrected JSON.` });
  }
  return { ok: false, error: notUnderstood };
}

/** The first JSON object or list in what Janus said, with or without words and a code fence around it. */
export function jsonIn(text: string, kind: "{" | "["): unknown {
  const [from, to] = [text.indexOf(kind), text.lastIndexOf(kind === "{" ? "}" : "]")];
  if (from < 0 || to < from) return null;
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return null;
  }
}
