import { PgBoss } from "pg-boss";
import { databaseUrl } from "@/db/pools";
import { currentWorkspace } from "./workspace/context";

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
  hubCode: "hub.code",
} as const;
export type JobName = (typeof JOBS)[keyof typeof JOBS];

const g = globalThis as unknown as { __inboxmillBosses?: Map<string, Promise<PgBoss>> };
const bosses = () => (g.__inboxmillBosses ??= new Map());

/** Each workspace has its own queue, in its own database, so its jobs run against its own data. */
async function create(database: string | null): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: databaseUrl(database), schema: "pgboss", max: database ? 3 : 10 });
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
  await boss.createQueue(JOBS.hubCode, { policy: "stately" }).catch(() => {});
  await boss.createQueue(JOBS.recover, { policy: "singleton" }).catch(() => {});
  return boss;
}

/** The queue of a workspace's database (null: the control database, which is the default workspace), started once per process. */
export function bossFor(database: string | null): Promise<PgBoss> {
  const key = database ?? "";
  let b = bosses().get(key);
  if (!b) {
    b = create(database).catch((e) => {
      bosses().delete(key);
      throw e;
    });
    bosses().set(key, b);
  }
  return b;
}

/** The current workspace's queue. */
export async function getBoss(): Promise<PgBoss> {
  return bossFor((await currentWorkspace()).database);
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
  const all = [...bosses().values()];
  bosses().clear();
  await Promise.all(all.map(async (b) => (await b.catch(() => null))?.stop({ graceful: true, timeout: 10_000 }).catch(() => {})));
}
