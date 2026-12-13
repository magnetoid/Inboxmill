import { getT } from "@/lib/i18n/server";

/** Grey shapes where the page will be, so a click is answered at once. They wait a moment: a quick page shows none. */
export default async function Loading() {
  const t = await getT();
  return (
    <div role="status" className="late">
      <span className="sr-only">{t("Loading")}</span>
      <div aria-hidden="true" className="animate-pulse">
        <div className="h-8 w-48 rounded-lg bg-line" />
        <div className="mt-3 h-4 w-80 max-w-full rounded bg-line" />
        <div className="mt-8 h-72 rounded-2xl bg-surface" />
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="h-56 rounded-2xl bg-surface" />
          <div className="h-56 rounded-2xl bg-surface" />
        </div>
      </div>
    </div>
  );
}
