"use client";

import { useState, useTransition } from "react";
import { Sparkles } from "lucide-react";
import { useT } from "@/components/i18n";
import { subjectIdeasAction } from "../../actions";

type Idea = { subject: string; preview: string };
/** Subjects and preview texts from Janus. Choosing one fills both boxes; nothing is sent or saved before. */
export function SubjectIdeas({ id, save, onUse }: { id: string; /** Janus reads the email as it is saved. */ save: () => Promise<string | null>; onUse: (i: Idea) => void }) {
  const t = useT();
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const look = () =>
    start(async () => {
      setError(null);
      const problem = await save();
      const r = problem ? { error: problem } : await subjectIdeasAction(id);
      if ("error" in r) return setError(r.error);
      setIdeas(r.ideas);
    });
  return (
    <div>
      <button type="button" onClick={look} disabled={pending} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist disabled:opacity-60">
        <Sparkles size={14} /> {pending ? t("Janus is reading the email") : ideas ? t("Other ideas") : t("Suggest with Janus")}
      </button>
      {error && <p role="alert" className="mt-2 text-[13px] text-stamp">{error}</p>}
      {ideas && (
        <ul aria-label={t("Ideas from Janus")} className="mt-2 divide-y divide-line rounded-xl border border-line">
          {ideas.map((x, i) => (
            <li key={i}>
              <button
                type="button"
                onClick={() => {
                  onUse(x);
                  setIdeas(null);
                }}
                className="block w-full px-3 py-2 text-left hover:bg-mist"
              >
                <span className="block text-[13px] font-medium">{x.subject}</span>
                {x.preview && <span className="block text-xs text-muted">{x.preview}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
