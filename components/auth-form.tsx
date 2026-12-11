"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/(auth)/actions";
import { useT } from "@/components/i18n";

type Field = { name: string; label: string; type: string; autoComplete: string; hint?: string; value?: string };

export function AuthForm({
  action,
  fields,
  submit,
  hidden = {},
}: {
  action: (s: FormState, f: FormData) => Promise<FormState>;
  fields: Field[];
  submit: string;
  /** Sent with the form, not shown. */
  hidden?: Record<string, string>;
}) {
  const t = useT();
  const [state, run, pending] = useActionState(action, undefined);
  return (
    <form action={run} className="space-y-3.5">
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {fields.map((f) => (
        <label key={f.name} className="block">
          <span className="mb-1 block text-[13px] font-medium">{f.label}</span>
          <input name={f.name} type={f.type} autoComplete={f.autoComplete} required defaultValue={f.value} readOnly={f.value !== undefined} className="h-10 w-full rounded-lg border border-line px-3 read-only:bg-mist read-only:text-muted" />
          {f.hint && <span className="mt-1 block text-xs text-muted">{f.hint}</span>}
        </label>
      ))}
      {state?.ok && (
        <p role="status" className="rounded-lg bg-leaf-soft px-3 py-2 text-[13px] text-leaf">
          {state.ok}
        </p>
      )}
      {state?.error && (
        <p role="alert" className="rounded-lg bg-stamp-soft px-3 py-2 text-[13px] text-stamp">
          {state.error}
        </p>
      )}
      <button disabled={pending} className="h-10 w-full rounded-lg bg-blue text-[14px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-60">
        {pending ? t("One moment") : submit}
      </button>
    </form>
  );
}
