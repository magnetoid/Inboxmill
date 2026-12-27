import { bossFor, JOBS, stopBoss } from "@/lib/queue";
import { currentWorkspace, defaultWorkspace, runInWorkspace, type Workspace } from "@/lib/workspace/context";
import { checkPendingDomains, freshWorkspace, readyWorkspaces } from "@/lib/workspace/service";
import { recheckDue } from "@/lib/domains/service";
import { pruneImports, runImport } from "@/lib/contacts/import";
import { makePostDrafts } from "@/lib/email/new-posts";
import { recoverStuckSends, runCampaign } from "@/lib/campaigns/send";
import { setStopping } from "@/lib/stopping";
import { pruneActions } from "@/lib/mcp/activity";
import { pruneSiteEvents } from "@/lib/site/events";
import { deliverCodes, pruneCodes } from "@/lib/hub/codes";
import { deliverConfirms, prunePending } from "@/lib/site/subscribe";
import { getShop } from "@/lib/shop/connection";
import { syncShop } from "@/lib/shop/sync";
import { computeProductPairs } from "@/lib/shop/personal";
import { computeProductGaps, enterRefills } from "@/lib/shop/refill";
import { enqueue } from "@/lib/queue";
import { decideSplitTests } from "@/lib/flows/split-test";
import { advanceFlows, enterTimedFlows, enterWinback } from "@/lib/flows/engine";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { recoverApprovals } from "@/lib/social/posts";
import { followBoosts, recoverBoosts } from "@/lib/social/boosts";
import { recoverReviewReplies } from "@/lib/reviews/service";
import { pollInbox, recoverReplies } from "@/lib/social/inbox";
import { readMetrics } from "@/lib/social/metrics";
import { zernioConnection } from "@/lib/social/zernio";
import { publishRound, workWaiting } from "@/lib/social/publish";
import { pruneWebhookEvents } from "@/lib/connectors/store";
import { computePredictions } from "@/lib/predictions/compute";
import { recordMoves } from "@/lib/predictions/moves";
import { sendWeekly } from "@/lib/reports/weekly";
import { countEngagement, engagementCounted } from "@/lib/contacts/engagement";
import { recordSizes } from "@/lib/contacts/growth";
import { deliverRound, deliveriesDue, pruneDeliveries, recoverDeliveries } from "@/lib/events/deliver";
import { pruneCustomEvents } from "@/lib/events/custom";
import { pruneAutoOpens } from "@/lib/campaigns/events";
import { sweepQuiet, wakePeople } from "@/lib/contacts/quiet";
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
  [JOBS.hubCode]: async () => void (await deliverCodes()),
  [JOBS.recover]: async () => minuteRound(),
};

/** Starts processing one workspace's jobs, each inside that workspace. Returns a function that stops it. */
async function serve(ws: Workspace, pollSeconds: number): Promise<() => Promise<void>> {
  const boss = await bossFor(ws.database);
  for (const [name, fn] of Object.entries(handlers)) {
    if (!fn) continue;
    await boss.work<Record<string, string>>(name, { pollingIntervalSeconds: pollSeconds }, async (jobs) => {
      for (const job of jobs) {
        try {
          // Read again for each job: the workspace may have moved to its own domain since the worker started.
          const now = await freshWorkspace(ws);
          await runInWorkspace(now, () => fn(job.data));
        } catch (e) {
          // The queue tries again by itself, but says nothing; without this line the reason is lost.
          console.error(`[worker] ${ws.slug ?? "default"} ${name} failed`, e);
          throw e;
        }
      }
    });
  }
  await boss.schedule(JOBS.recover, "* * * * *");
  return async () => {
    for (const name of Object.keys(handlers)) await boss.offWork(name).catch(() => {});
  };
}

/**
 * Starts processing jobs for every workspace: the default one, every ready one, and each new one
 * within a minute of being made. Returns a function that stops cleanly.
 */
export async function startWorker(opts: { pollSeconds?: number; findEverySeconds?: number } = {}) {
  setStopping(false);
  const pollSeconds = opts.pollSeconds ?? 2;
  const served = new Map<string, () => Promise<void>>();
  const find = async () => {
    for (const ws of [defaultWorkspace(), ...(await readyWorkspaces())]) {
      const key = ws.database ?? "";
      if (served.has(key)) continue;
      try {
        served.set(key, await serve(ws, pollSeconds));
      } catch (e) {
        console.error(`[worker] could not start the queue of ${ws.slug ?? "the default workspace"}`, e);
      }
    }
  };
  await find();
  const timer = setInterval(() => void find().catch((e) => console.error("[worker] looking for new workspaces failed", e)), (opts.findEverySeconds ?? 60) * 1000);
  return async () => {
    clearInterval(timer);
    // First, because the queue waits for the jobs in hand, and a campaign or an import can take minutes.
    setStopping();
    for (const stop of served.values()) await stop();
    await stopBoss();
    setStopping(false);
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
  await recoverReviewReplies();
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
  await deliverCodes();
  // Whatever a webhook missed is picked up every 15 minutes.
  if (now.getUTCMinutes() % 15 === 0 && (await getShop())) await enqueue(JOBS.shopSync, {}).catch(() => {});
  // Workspace domains waiting for their DNS record, every ten minutes. Kept in the control database, so only the main workspace's round looks.
  if (now.getUTCMinutes() % 10 === 7 && !(await currentWorkspace()).id) await checkPendingDomains().catch((e) => console.error("[workspaces] domain checks failed", e instanceof Error ? e.message : e));
  // Sending domains are checked again once a day, a few each hour.
  if (now.getUTCMinutes() === 30) await recheckDue().catch((e) => console.error("[domains] check failed", e instanceof Error ? e.message : e));
  // Abandoned carts and browsing, and dates, every 15 minutes: a few minutes after each shop check, so a fresh order counts.
  if (now.getUTCMinutes() % 15 === 3) await enterTimedFlows(now).catch((e) => console.error("[flows] timed entries failed", e instanceof Error ? e.message : e));
  // New posts on the owner's blog become drafts, once an hour.
  if (now.getUTCMinutes() === 22) await makePostDrafts().catch((e) => console.error("[posts] looking at the blog failed", e instanceof Error ? e.message : e));
  // Tests of two ways in a flow that have enough people by now.
  if (now.getUTCMinutes() % 15 === 8) await decideSplitTests(now).catch((e) => console.error("[flows] calling a test failed", e instanceof Error ? e.message : e));
  if (now.getUTCMinutes() % 15 === 4) await wakePeople().catch((e) => console.error("[contacts] waking quiet people failed", e instanceof Error ? e.message : e));
  // Predictions follow the orders: a few minutes after each regular shop check.
  if (now.getUTCMinutes() % 15 === 5) await computePredictions().catch((e) => console.error("[predictions] failed", e instanceof Error ? e.message : e));
  // Scores are counted each night. The first time they do not wait for it: until then no filter on them finds anyone.
  if (now.getUTCMinutes() % 15 === 6 && !(await engagementCounted())) await countEngagement().catch((e) => console.error("[contacts] counting engagement failed", e instanceof Error ? e.message : e));
  // Last week's numbers, on Monday morning, to whoever the owner chose.
  if (now.getUTCMinutes() % 15 === 11) await sendWeekly(now).catch((e) => console.error("[reports] the weekly email failed", e instanceof Error ? e.message : e));
  // Once a night is plenty for tidying: the first round after 03:00 UTC, so a busy or restarted worker does not skip a night.
  const today = now.toISOString().slice(0, 10);
  if (now.getUTCHours() >= 3 && (await readSetting<{ day: string }>("nightly"))?.day !== today) {
    await writeSetting("nightly", { day: today });
    // Ad audiences first, so a failed tidy-up below cannot skip a night of them.
    await queueNightlySyncs().catch((e) => console.error("[ads] nightly syncs failed", e instanceof Error ? e.message : e));
    await sweepQuiet().catch((e) => console.error("[contacts] looking for people who stopped reading failed", e instanceof Error ? e.message : e));
    // Scores and moves first: the sizes of segments depend on them.
    await countEngagement().catch((e) => console.error("[contacts] counting engagement failed", e instanceof Error ? e.message : e));
    await recordMoves(now).catch((e) => console.error("[predictions] looking who moved failed", e instanceof Error ? e.message : e));
    await recordSizes(now).catch((e) => console.error("[segments] counting sizes failed", e instanceof Error ? e.message : e));
    await pruneActions();
    await pruneSiteEvents();
    await prunePending();
    await pruneCodes();
    await pruneWebhookEvents();
    await pruneDeliveries();
    await pruneCustomEvents();
    await pruneImports().catch((e) => console.error("[import] deleting files of failed imports failed", e instanceof Error ? e.message : e));
    await pruneAutoOpens().catch((e) => console.error("[events] clearing automatic opens failed", e instanceof Error ? e.message : e));
    await enterWinback();
    await computeProductPairs().catch((e) => console.error("[products] counting what is bought together failed", e instanceof Error ? e.message : e));
    await computeProductGaps().then(enterRefills).catch((e) => console.error("[products] looking for what runs out failed", e instanceof Error ? e.message : e));
  }
  // Everyone in a live flow whose wait is over takes their next step.
  await (deps.advance ?? advanceFlows)();
}
