"use client";

/** Shown when an action fails on the server, for example when a role may not do it. */
export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="font-display text-xl font-semibold">That did not work</h1>
      <p className="mt-2 text-[13.5px] text-muted">Something went wrong, or your role cannot do this. Owners and admins can do everything; editors cannot send or change settings; viewers can only look.</p>
      <button type="button" onClick={reset} className="mt-5 inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
        Try again
      </button>
    </div>
  );
}
