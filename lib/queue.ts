import { PgBoss } from "pg-boss";
import { getEnv } from "./env";

export const JOBS = {
  importContacts: "import.contacts",
  sendCampaign: "campaign.send",
  recover: "campaign.recover",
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

export async function enqueue(name: JobName, data: object, opts: { startAfter?: Date | number; singletonKey?: string } = {}) {
  const boss = await getBoss();
  return boss.send(name, data, { ...opts, retryLimit: 3, retryDelay: 30, retryBackoff: true });
}

export async function stopBoss() {
  const b = g.__inboxmillBoss;
  g.__inboxmillBoss = undefined;
  if (b) await (await b).stop({ graceful: true, timeout: 10_000 }).catch(() => {});
}
