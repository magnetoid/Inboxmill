import { getBoss, JOBS, stopBoss } from "@/lib/queue";
import { runImport } from "@/lib/contacts/import";

type Handlers = Partial<Record<string, (data: Record<string, string>) => Promise<void>>>;

/** Extra job handlers registered by later parts of the app (campaign sending). */
export const handlers: Handlers = {
  [JOBS.importContacts]: async (d) => runImport(d.importId),
};

/** Starts processing jobs. Returns a function that stops cleanly. */
export async function startWorker(opts: { pollSeconds?: number } = {}) {
  const boss = await getBoss();
  for (const [name, fn] of Object.entries(handlers)) {
    if (!fn) continue;
    await boss.work<Record<string, string>>(name, { pollingIntervalSeconds: opts.pollSeconds ?? 2 }, async (jobs) => {
      for (const job of jobs) await fn(job.data);
    });
  }
  return async () => {
    for (const name of Object.keys(handlers)) await boss.offWork(name).catch(() => {});
    await stopBoss();
  };
}
