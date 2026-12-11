"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

/** Runs an action, shows what went wrong, and reads the page again. */
export function useRun() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true } | { error: string }>, then?: () => void) =>
    start(async () => {
      const r = await fn();
      setError("error" in r ? r.error : null);
      if (!("error" in r)) then?.();
      router.refresh();
    });
  const line = error && <p role="alert" className="mt-2 text-[13px] text-stamp">{error}</p>;
  return { run, pending, line };
}
