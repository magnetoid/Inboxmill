"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ArrowUp } from "lucide-react";
import { useT } from "@/components/i18n";
import { PageHeader } from "@/components/ui";
import { m } from "@/lib/i18n/translate";
import { newChatAction } from "./actions";

type Msg = { id: string; role: "you" | "janus"; text: string; error: boolean };

/** Shown and sent in the reader's language: Janus answers in the language it is written to. */
const starters = [m("How did my last campaign do?"), m("Which customers are probably lost, and what should I send them?"), m("Draft a campaign for people who ordered once and never came back")];
let seq = 0;
const localId = () => `local-${++seq}`;

export function Chat({ ready, initial }: { ready: boolean; initial: Msg[] }) {
  const t = useT();
  const [messages, setMessages] = useState<Msg[]>(initial);
  const [text, setText] = useState("");
  const [replying, setReplying] = useState(false);
  const [clearing, startClear] = useTransition();
  const log = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);

  // Keep the newest text in view while a reply arrives. Leaving the page stops the reply; what arrived is kept.
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);
  useEffect(() => () => abort.current?.abort(), []);

  async function send(words: string) {
    const q = words.trim();
    if (!ready || replying || !q) return;
    const reply: Msg = { id: localId(), role: "janus", text: "", error: false };
    setMessages((ms) => [...ms, { id: localId(), role: "you", text: q, error: false }, reply]);
    setText("");
    setReplying(true);
    const show = (said: string, error = false) => setMessages((ms) => ms.map((x) => (x.id === reply.id ? { ...x, text: said, error } : x)));
    const control = new AbortController();
    abort.current = control;
    try {
      const res = await fetch("/api/janus/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: q }), signal: control.signal });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        show(typeof body?.error === "string" ? body.error : t("Something went wrong. Try again."), true);
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let whole = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          whole += decoder.decode(value, { stream: true });
          show(whole);
        }
        if (!whole) show(t("Janus sent an empty reply. Try again."), true);
      }
    } catch {
      if (!control.signal.aborted) show(t("The connection dropped before Janus finished. Reload the page to see what arrived."), true);
    }
    setReplying(false);
  }

  return (
    <div className="flex h-[calc(100dvh-7rem)] min-h-[420px] flex-col">
      <PageHeader
        title="Janus"
        lead={t("Ask about your subscribers and your messages, or hand over a piece of work.")}
        actions={
          <button
            type="button"
            className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50"
            disabled={replying || clearing || messages.length === 0}
            onClick={() =>
              startClear(async () => {
                await newChatAction();
                setMessages([]);
              })
            }
          >
            {t("New chat")}
          </button>
        }
      />

      <div ref={log} role="log" aria-label={t("Conversation with Janus")} aria-busy={replying} className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-line bg-surface">
        <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-4 px-5 py-6">
          {!ready && (
            <p className="rounded-lg bg-wheat-soft p-3 text-[13.5px]">
              {t.rich("Janus is not connected yet. <a>Connect it in Settings</a>. Everything else in Inboxmill works as usual.", {
                a: (c) => (
                  <Link href="/settings#janus" className="font-semibold underline">
                    {c}
                  </Link>
                ),
              })}
            </p>
          )}
          {ready && messages.length === 0 && (
            <div>
              <p className="text-[13.5px] text-muted">{t("Janus works with your contacts, campaigns, flows and reports. Start with one of these, or write your own.")}</p>
              <ul className="mt-3 flex flex-col items-start gap-2">
                {starters.map((s) => (
                  <li key={s}>
                    <button type="button" className="rounded-lg border border-line px-3 py-2 text-left text-[13.5px] hover:bg-mist" onClick={() => void send(t(s))}>
                      {t(s)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {messages.map((msg) =>
            msg.role === "you" ? (
              <p key={msg.id} className="ml-auto max-w-[85%] whitespace-pre-wrap rounded-2xl bg-mist px-3.5 py-2 text-[14px] [overflow-wrap:anywhere]">
                {msg.text}
              </p>
            ) : msg.error ? (
              <p key={msg.id} role="alert" className="max-w-[85%] whitespace-pre-wrap rounded-lg border border-stamp/40 bg-stamp/5 px-3.5 py-2 text-[13.5px] text-stamp [overflow-wrap:anywhere]">
                {msg.text}
              </p>
            ) : (
              <div key={msg.id} className="max-w-[85%]">
                <p className="mb-0.5 text-xs font-semibold text-muted">Janus</p>
                <p className={`whitespace-pre-wrap text-[14px] leading-relaxed [overflow-wrap:anywhere] ${msg.text ? "" : "text-muted"}`}>{msg.text || t("Working on it…")}</p>
              </div>
            ),
          )}
        </div>
      </div>

      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <label className="sr-only" htmlFor="janus-message">
          {t("Message to Janus")}
        </label>
        <textarea
          id="janus-message"
          rows={2}
          maxLength={20000}
          value={text}
          disabled={!ready}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text);
            }
          }}
          placeholder={ready ? t("Write to Janus. Enter sends, Shift and Enter starts a new line.") : t("Connect Janus in Settings first.")}
          className="min-h-[52px] flex-1 resize-none rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[14px] disabled:opacity-60"
        />
        <button type="submit" disabled={!ready || replying || !text.trim()} aria-label={t("Send")} className="grid h-[52px] w-[52px] place-items-center rounded-xl bg-blue text-white hover:bg-[#1b39c4] disabled:opacity-50">
          <ArrowUp size={18} />
        </button>
      </form>
    </div>
  );
}
