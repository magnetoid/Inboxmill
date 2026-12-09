import { getBoss, JOBS, stopBoss } from "@/lib/queue";
import { recheckDue } from "@/lib/domains/service";
import { runImport } from "@/lib/contacts/import";
import { recoverStuckSends, runCampaign } from "@/lib/campaigns/send";
import { pruneActions } from "@/lib/mcp/activity";
import { pruneSiteEvents } from "@/lib/site/events";
import { deliverConfirms, prunePending } from "@/lib/site/subscribe";
import { getShop } from "@/lib/shop/connection";
import { syncShop } from "@/lib/shop/sync";
import { enqueue } from "@/lib/queue";
import { advanceFlows, enterTimedFlows, enterWinback } from "@/lib/flows/engine";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { recoverApprovals } from "@/lib/social/posts";
import { followBoosts, recoverBoosts } from "@/lib/social/boosts";
import { pollInbox, recoverReplies } from "@/lib/social/inbox";
import { readMetrics } from "@/lib/social/metrics";
import { zernioConnection } from "@/lib/social/zernio";
import { publishRound, workWaiting } from "@/lib/social/publish";
import { pruneWebhookEvents } from "@/lib/connectors/store";
import { computePredictions } from "@/lib/predictions/compute";
import { deliverRound, deliveriesDue, pruneDeliveries, recoverDeliveries } from "@/lib/events/deliver";
import { pruneCustomEvents } from "@/lib/events/custom";
import { queueNightlySyncs, recoverAudienceApprovals, syncAudience } from "@/lib/ads/service";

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
  [JOBS.socialPublish]: async () => publishRound(),
  [JOBS.socialRead]: async (d) => {
    await pollInbox();
    await followBoosts();
    if (d.numbers) await readMetrics();
  },
  [JOBS.webhookDeliver]: async () => void (await deliverRound()),
  [JOBS.adsSync]: async (d) => void (await syncAudience(d.id)),
  [JOBS.recover]: async () => minuteRound(),
};

/** Starts processing jobs. Returns a function that stops cleanly. */
export async function startWorker(opts: { pollSeconds?: number } = {}) {
  const boss = await getBoss();
  for (const [name, fn] of Object.entries(handlers)) {
    if (!fn) continue;
    await boss.work<Record<string, string>>(name, { pollingIntervalSeconds: opts.pollSeconds ?? 2 }, async (jobs) => {
      for (const job of jobs) {
        try {
          await fn(job.data);
        } catch (e) {
          // The queue tries again by itself, but says nothing; without this line the reason is lost.
          console.error(`[worker] ${name} failed`, e);
          throw e;
        }
      }
    });
  }
  await boss.schedule(JOBS.recover, "* * * * *");
  return async () => {
    for (const name of Object.keys(handlers)) await boss.offWork(name).catch(() => {});
    await stopBoss();
  };
}

/**
 * The once-a-minute round. The time is read first and the clock-bound work is done before flow sending,
 * because flow sending calls outside services and can take long: it must not make the round miss its minute.
 */
export async function minuteRound(now: Date = new Date(), deps: { advance?: () => Promise<unknown> } = {}): Promise<void> {
  await recoverStuckSends();
  // Social posts that are due or under way. A job of its own: the networks can be slow.
  await recoverApprovals();
  await recoverReplies();
  await recoverBoosts();
  await recoverAudienceApprovals();
  // Comments, messages and boosts every ten minutes, numbers once an hour.
  if (now.getUTCMinutes() % 10 === 3 && (await zernioConnection())) await enqueue(JOBS.socialRead, now.getUTCMinutes() < 10 ? { numbers: "yes" } : {}, { singletonKey: "round" }).catch(() => {});
  if (await workWaiting(now)) await enqueue(JOBS.socialPublish, {}, { singletonKey: "round" }).catch(() => {});
  // Webhook deliveries whose pause is over, or whose worker died.
  await recoverDeliveries(now);
  if (await deliveriesDue(now)) await enqueue(JOBS.webhookDeliver, {}, { singletonKey: "round" }).catch(() => {});
  // Confirmation emails that were held back, or whose job was lost.
  await deliverConfirms();
  // Whatever a webhook missed is picked up every 15 minutes.
  if (now.getUTCMinutes() % 15 === 0 && (await getShop())) await enqueue(JOBS.shopSync, {}).catch(() => {});
  // Sending domains are checked again once a day, a few each hour.
  if (now.getUTCMinutes() === 30) await recheckDue().catch((e) => console.error("[domains] check failed", e instanceof Error ? e.message : e));
  // Abandoned carts and browsing, and dates, every 15 minutes: a few minutes after each shop check, so a fresh order counts.
  if (now.getUTCMinutes() % 15 === 3) await enterTimedFlows(now).catch((e) => console.error("[flows] timed entries failed", e instanceof Error ? e.message : e));
  // Predictions follow the orders: a few minutes after each regular shop check.
  if (now.getUTCMinutes() % 15 === 5) await computePredictions().catch((e) => console.error("[predictions] failed", e instanceof Error ? e.message : e));
  // Once a night is plenty for tidying: the first round after 03:00 UTC, so a busy or restarted worker does not skip a night.
  const today = now.toISOString().slice(0, 10);
  if (now.getUTCHours() >= 3 && (await readSetting<{ day: string }>("nightly"))?.day !== today) {
    await writeSetting("nightly", { day: today });
    // Ad audiences first, so a failed tidy-up below cannot skip a night of them.
    await queueNightlySyncs().catch((e) => console.error("[ads] nightly syncs failed", e instanceof Error ? e.message : e));
    await pruneActions();
    await pruneSiteEvents();
    await prunePending();
    await pruneWebhookEvents();
    await pruneDeliveries();
    await pruneCustomEvents();
    await enterWinback();
  }
  // Everyone in a live flow whose wait is over takes their next step.
  await (deps.advance ?? advanceFlows)();
}
