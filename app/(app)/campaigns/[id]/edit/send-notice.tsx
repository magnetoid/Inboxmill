"use client";

import Link from "next/link";
import { useT } from "@/components/i18n";

/** What sendInfoAction tells about a campaign. */
export type SendInfo = { recipients: number; from: string | null; address: boolean; text?: boolean; limited?: number; quiet?: number; subscribed?: number };
type Why = "number" | "provider" | "address" | "empty" | "nobody" | "content";

/** The first thing that keeps a campaign from going out to `n` people, or null. `problem`: what is wrong with its content. */
export function whyNot(info: SendInfo, n: number, problem: string | null): Why | null {
  if (!info.from) return info.text ? "number" : "provider";
  if (!info.address) return "address";
  if (n === 0) return info.subscribed === 0 ? "empty" : "nobody";
  return problem ? "content" : null;
}

const link = "font-semibold underline";

/** Says it, with the way on. `error`: what went wrong just now comes first. `onAudience`: to where the owner chooses who gets it; null when there is no choice. */
export function SendNotice({ why, problem, error, onAudience }: { why: Why | null; problem: string | null; error: string | null; onAudience: (() => void) | null }) {
  const t = useT();
  if (!error && !why) return null;
  return (
    <p role="alert" className="text-[13px] text-stamp">
      {error ? (
        t(error)
      ) : why === "number" ? (
        t("Connect Twilio with a sender number in Settings first.")
      ) : why === "provider" ? (
        <Link href="/settings#mail" className="underline">{t("Connect a mail provider in Settings first.")}</Link>
      ) : why === "address" ? (
        <>
          {t("Add your business name and postal address: campaigns are not sent without them.")} <Link href="/settings#brand" className="underline">{t("Open Brand settings")}</Link>
        </>
      ) : why === "empty" ? (
        <>
          {t("You have no subscribers yet.")}
          <span className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
            <Link href="/audience/import" className={link}>{t("Import contacts")}</Link>
            <Link href="/forms" className={link}>{t("Make a signup form")}</Link>
          </span>
        </>
      ) : why === "nobody" ? (
        <>
          {t("Nobody matches. Choose who gets this campaign.")}
          {onAudience && <button type="button" onClick={onAudience} className={`mt-1.5 block ${link}`}>{t("Change who gets it")}</button>}
        </>
      ) : (
        problem && t(problem)
      )}
    </p>
  );
}
