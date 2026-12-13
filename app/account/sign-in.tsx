"use client";

import { useActionState, useId } from "react";
import { useT } from "@/components/i18n";
import { signInAction, type SignInState } from "./actions";

const field = "mt-1 h-11 w-full rounded-lg border border-line bg-surface px-3 text-[16px]";
const button = "inline-flex h-11 w-full items-center justify-center rounded-lg bg-ink px-5 text-sm font-semibold text-white hover:bg-ink/90 disabled:opacity-60";

/** Asks for the address and then for the code sent to it. `known`: the address a link from an email already gave, with its middle hidden. */
export function SignIn({ known }: { known?: string }) {
  const t = useT();
  const id = useId();
  const [state, act, pending] = useActionState<SignInState, FormData>(signInAction, { step: "ask", email: "" });
  const error = state.error && (
    <p id={`${id}-error`} role="alert" className="text-sm text-stamp">
      {state.error}
    </p>
  );
  if (state.step === "ask")
    return (
      <form action={act} className="space-y-3 text-left">
        <input type="hidden" name="do" value="ask" />
        {!known && (
          <label className="block text-sm font-medium">
            {t("Email address")}
            <input type="email" name="email" autoComplete="email" maxLength={320} required defaultValue={state.email} aria-describedby={state.error ? `${id}-error` : undefined} className={field} />
          </label>
        )}
        {error}
        <button disabled={pending} className={button}>
          {known ? t("Send a code to {email}", { email: known }) : t("Send me a code")}
        </button>
      </form>
    );
  return (
    <div className="space-y-3 text-left">
      <p role="status" className="text-sm text-muted">
        {known ? t("We sent a code to {email}. It can take a minute.", { email: known }) : t("If {email} belongs to a customer, a code is on its way. It can take a minute.", { email: state.email })}
      </p>
      <form action={act} className="space-y-3">
        <input type="hidden" name="do" value="check" />
        <input type="hidden" name="email" value={state.email} />
        <label className="block text-sm font-medium">
          {t("The six digits from the email")}
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={9} required autoFocus aria-describedby={state.error ? `${id}-error` : undefined} className={`${field} num text-center text-2xl tracking-[0.3em]`} />
        </label>
        {error}
        <button disabled={pending} className={button}>
          {t("Open my page")}
        </button>
      </form>
      <form action={act} className="text-center">
        <input type="hidden" name="do" value="ask" />
        <input type="hidden" name="email" value={state.email} />
        <button disabled={pending} className="text-sm font-medium text-blue hover:underline">
          {t("Send another code")}
        </button>
      </form>
    </div>
  );
}
