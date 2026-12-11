import { PgBoss } from "pg-boss";
import { getEnv } from "./env";

export const JOBS = {
  siteConfirm: "site.confirm",
  shopSync: "shop.sync",
  importContacts: "import.contacts",
  sendCampaign: "campaign.send",
  recover: "campaign.recover",
  socialPublish: "social.publish",
  socialRead: "social.read",
  webhookDeliver: "webhook.deliver",
  adsSync: "ads.sync",
} as const;
export type JobName = (typeof JOBS)[keyof typeof JOBS];

const g = globalThis as unknown as { __inboxmillBoss?: Promise<PgBoss> };

async function create(): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: getEnv().DATABASE_URL, schema: "pgboss" });
  boss.on("error", (e) => console.error("[queue]", e));
  await boss.start();
  await boss.createQueue(JOBS.importContacts).catch(() => {});
  // one queued and one running job per campaign at most
  await boss.createQueue(JOBS.sendCampaign, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.siteConfirm, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.shopSync, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.socialPublish, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.socialRead, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.webhookDeliver, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.adsSync, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.recover, { policy: "singleton" }).catch(() => {});
  return boss;
}

/** Shared pg-boss instance, started once per process. */
export function getBoss(): Promise<PgBoss> {
  g.__inboxmillBoss ??= create().catch((e) => {
    g.__inboxmillBoss = undefined;
    throw e;
  });
  return g.__inboxmillBoss;
}

/** How long a job may run before the queue calls it lost and starts it again. A big import takes a while. */
const EXPIRE_SECONDS: Partial<Record<JobName, number>> = { [JOBS.importContacts]: 2 * 3600, [JOBS.adsSync]: 2 * 3600 };

export async function enqueue(name: JobName, data: object, opts: { startAfter?: Date | number; singletonKey?: string } = {}) {
  const boss = await getBoss();
  const expireInSeconds = EXPIRE_SECONDS[name];
  return boss.send(name, data, { ...opts, ...(expireInSeconds ? { expireInSeconds } : {}), retryLimit: 3, retryDelay: 30, retryBackoff: true });
}

/** Removes jobs that are waiting (not running) under this key, for example a schedule that was cancelled. */
export async function dropWaiting(name: JobName, singletonKey: string) {
  const boss = await getBoss();
  const waiting = await boss.findJobs(name, { key: singletonKey, queued: true });
  if (waiting.length) await boss.deleteJob(name, waiting.map((j) => j.id));
}

export async function stopBoss() {
  const b = g.__inboxmillBoss;
  g.__inboxmillBoss = undefined;
  if (b) await (await b).stop({ graceful: true, timeout: 10_000 }).catch(() => {});
}
