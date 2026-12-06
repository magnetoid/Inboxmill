"use client";

import { useState } from "react";
import { ArrowUp, Check, Mail, MessageSquareText, Sparkles } from "lucide-react";
import { Badge, Button, PageHeader } from "@/components/ui";

type Msg = { from: "you" | "copilot"; text: string; plan?: boolean };

const starters = [
  "Plan a campaign for the matcha restock on Monday",
  "Why did sales from flows grow this month?",
  "Build a segment of people who buy gifts in December",
];

const canned: Record<string, Msg> = {
  [starters[0]]: {
    from: "copilot",
    text: "3,260 people viewed matcha in the last 30 days and did not order. 412 of them asked for a back in stock alert. Here is a plan that reaches the keenest first.",
    plan: true,
  },
  [starters[1]]: {
    from: "copilot",
    text: "Flow sales are up 24%, and almost all of it is the abandoned cart flow. Two things changed: the free shipping branch for carts over €60 went live on 12 Nov (it now earns €4,480 a month), and Black Friday traffic sent 38% more people into the flow.",
  },
  [starters[2]]: {
    from: "copilot",
    text: "Done as a draft: \"December gift buyers\", 1,870 contacts. They ordered in a past December, shipped to a different name or address, or bought a gift box. Open it in Audience to adjust the rules.",
  },
};

function Plan() {
  const [approved, setApproved] = useState(false);
  const steps = [
    { icon: Mail, when: "Mon 08:00", who: "Asked for a restock alert (412)", what: "Email: Matcha is back, yours is set aside for 24 hours" },
    { icon: MessageSquareText, when: "Mon 12:00", who: "SMS subscribers who viewed matcha (590)", what: "SMS: Ceremonial matcha is back. 300 tins." },
    { icon: Mail, when: "Tue, best time per person", who: "Everyone else who viewed matcha (2,258)", what: "Email: How we whisk it, with the restock news" },
  ];
  return (
    <div className="mt-3 rounded-xl border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <p className="font-display font-semibold">Matcha restock, 3 sends</p>
        <Badge tone="wheat">about €2,300 expected</Badge>
      </div>
      <ol className="divide-y divide-line">
        {steps.map((s) => (
          <li key={s.when} className="flex gap-3 px-4 py-3">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-soft text-blue">
              <s.icon size={15} />
            </span>
            <div>
              <p className="font-medium">{s.what}</p>
              <p className="text-xs text-muted">
                {s.when}, to {s.who}
              </p>
            </div>
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-2 border-t border-line px-4 py-3">
        {approved ? (
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-leaf">
            <Check size={16} /> Saved as 3 drafts in Campaigns. Nothing sends until you schedule it.
          </span>
        ) : (
          <>
            <Button onClick={() => setApproved(true)}>Save as drafts</Button>
            <Button kind="quiet">Change the plan</Button>
          </>
        )}
      </div>
    </div>
  );
}

export default function Copilot() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");

  const ask = (q: string) => {
    if (!q.trim()) return;
    const reply: Msg = canned[q] ?? {
      from: "copilot",
      text: "This is a dummy screen, so I can only answer the three example questions for now. In the real app I will read your shop data and answer anything.",
    };
    setMsgs((m) => [...m, { from: "you", text: q }, reply]);
    setText("");
  };

  return (
    <div className="mx-auto flex max-w-[760px] flex-col">
      <PageHeader
        preview
        title="Copilot"
        lead="Ask about your numbers, or hand over a job. Copilot drafts; you approve before anything is sent."
      />

      {msgs.length === 0 ? (
        <div className="mb-5 grid gap-2">
          {starters.map((s) => (
            <button
              key={s}
              onClick={() => ask(s)}
              className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left font-medium hover:border-blue"
            >
              <Sparkles size={16} className="shrink-0 text-wheat" />
              {s}
            </button>
          ))}
        </div>
      ) : (
        <div className="mb-5 space-y-4" aria-live="polite">
          {msgs.map((m, i) =>
            m.from === "you" ? (
              <p key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-white">
                {m.text}
              </p>
            ) : (
              <div key={i} className="max-w-[92%]">
                <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted">
                  <Sparkles size={13} className="text-wheat" /> Copilot
                </p>
                <p className="text-[15px] leading-relaxed">{m.text}</p>
                {m.plan && <Plan />}
              </div>
            ),
          )}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(text);
        }}
        className="flex items-center gap-2 rounded-2xl border border-line bg-surface p-2 focus-within:border-blue"
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask Copilot or describe a job"
          aria-label="Message to Copilot"
          className="h-9 flex-1 bg-transparent px-2 outline-none"
        />
        <button type="submit" aria-label="Send" className="grid h-9 w-9 place-items-center rounded-xl bg-blue text-white hover:bg-[#1b39c4]">
          <ArrowUp size={17} />
        </button>
      </form>
    </div>
  );
}
