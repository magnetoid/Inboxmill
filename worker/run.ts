import { getBoss, JOBS, stopBoss } from "@/lib/queue";
import { runImport } from "@/lib/contacts/import";
import { recoverStuckSends, runCampaign } from "@/lib/campaigns/send";
import { pruneActions } from "@/lib/mcp/activity";
import { pruneSiteEvents } from "@/lib/site/events";
import { deliverConfirms, prunePending } from "@/lib/site/subscribe";
import { getShop } from "@/lib/shop/connection";
import { syncShop } from "@/lib/shop/sync";
import { enqueue } from "@/lib/queue";
import { advanceFlows, enterWinback } from "@/lib/flows/engine";
import { computePredictions } from "@/lib/predictions/compute";

type Handlers = Partial<Record<string, (data: Record<string, string>) => Promise<void>>>;

/** Extra job handlers registered by later parts of the app (campaign sending). */
export const handlers: Handlers = {
  [JOBS.importContacts]: async (d) => runImport(d.importId),
  // Works for a few minutes, then queues itself again, so a long campaign never outlives one job's time limit.
  [JOBS.sendCampaign]: async (d) => runCampaign(d.campaignId, { maxMs: 8 * 60_000 }),
  // Copies a few pages, then queues itself again while the shop has more.
  [JOBS.shopSync]: async () => {
    const r = await syncShop();
    if (r.ok && r.more) await enqueue(JOBS.shopSync, {}, { startAfter: 2 });
  },
  [JOBS.siteConfirm]: async () => void (await deliverConfirms()),
  [JOBS.recover]: async () => {
    await recoverStuckSends();
    // Confirmation emails that were held back, or whose job was lost.
    await deliverConfirms();
    // Everyone in a live flow whose wait is over takes their next step.
    await advanceFlows();
    // Once a night is plenty for tidying the agent activity record.
    const now = new Date();
    // Whatever a webhook missed is picked up every 15 minutes.
    if (now.getUTCMinutes() % 15 === 0 && (await getShop())) await enqueue(JOBS.shopSync, {}).catch(() => {});
    // Predictions follow the orders: a few minutes after each regular shop check.
    if (now.getUTCMinutes() % 15 === 5) await computePredictions().catch((e) => console.error("[predictions] failed", e instanceof Error ? e.message : e));
    if (now.getUTCHours() === 3 && now.getUTCMinutes() === 0) {
      await pruneActions();
      await pruneSiteEvents();
      await prunePending();
      await enterWinback();
    }
  },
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
  await boss.schedule(JOBS.recover, "* * * * *");
  return async () => {
    for (const name of Object.keys(handlers)) await boss.offWork(name).catch(() => {});
    await stopBoss();
  };
}
