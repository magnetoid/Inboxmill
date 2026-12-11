// Where the keys and passwords of outside services are kept. One active connection for each use
// (mail, shop, text messages, social). A secret is encrypted here and only comes out through `secretOf`.
import { and, eq, sql } from "drizzle-orm";
import { db, type Db, type Tx } from "@/db";
import { connections, webhookEvents } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { m } from "@/lib/i18n/translate";

export type Connection = typeof connections.$inferSelect;

export async function getConnection(kind: string, on: Db | Tx = db): Promise<Connection | null> {
  const [row] = await on.select().from(connections).where(and(eq(connections.kind, kind), eq(connections.active, true)));
  return row ?? null;
}

/** What is connected, without any secret. */
export async function listConnections(): Promise<Omit<Connection, "secret">[]> {
  return (await db.select().from(connections).where(eq(connections.active, true))).map(({ secret: _, ...rest }) => rest);
}

/** For talking to the service only. Never send this to a screen. */
export const secretOf = (c: Connection): string => decryptSecret(c.secret);

type Save = {
  kind: string;
  connector: string;
  config: Record<string, unknown>;
  /** Null keeps the saved one, if it belongs to the same connector. */
  secret: string | null;
  state?: Record<string, unknown>;
  /** Said when there is no secret and none to keep. */
  missing?: string;
};

/** Saves the connection in place of the one used for the same thing. What the app remembers about it (`state`) survives while the connector stays the same. */
export async function saveConnection(input: Save, outer?: Tx): Promise<Connection> {
  const run = async (tx: Tx) => {
    // Two saves at once take turns, so neither trips over the other's row.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`connection:${input.kind}`}))`);
    const before = await getConnection(input.kind, tx);
    const same = before?.connector === input.connector ? before : null;
    if (input.secret === null && !same) throw new Error(input.missing ?? m("Enter the key."));
    const values = {
      connector: input.connector,
      kind: input.kind,
      config: input.config,
      secret: input.secret === null ? same!.secret : encryptSecret(input.secret),
      state: input.state ?? same?.state ?? {},
      lastError: null,
    };
    if (same) return (await tx.update(connections).set(values).where(eq(connections.id, same.id)).returning())[0];
    if (before) await tx.delete(connections).where(eq(connections.id, before.id));
    return (await tx.insert(connections).values(values).returning())[0];
  };
  return outer ? run(outer) : db.transaction(run);
}

export async function removeConnection(kind: string, on: Db | Tx = db): Promise<void> {
  await on.delete(connections).where(eq(connections.kind, kind));
}

/** Adds to what the app remembers about a connection. */
export async function noteState(id: string, patch: Record<string, unknown>): Promise<void> {
  await db.update(connections).set({ state: sql`${connections.state} || ${JSON.stringify(patch)}::jsonb` }).where(eq(connections.id, id));
}

export async function noteError(id: string, error: string | null): Promise<void> {
  await db.update(connections).set({ lastError: error?.slice(0, 500) ?? null }).where(eq(connections.id, id));
}

/** True the first time a webhook delivery is seen, false when the service sends it again. */
export async function firstDelivery(connector: string, externalId: string): Promise<boolean> {
  const rows = await db.insert(webhookEvents).values({ connector, externalId }).onConflictDoNothing().returning({ id: webhookEvents.externalId });
  return rows.length > 0;
}

/** Forgets a delivery, so the service's next attempt is handled again. */
export async function forgetDelivery(connector: string, externalId: string): Promise<void> {
  await db.delete(webhookEvents).where(and(eq(webhookEvents.connector, connector), eq(webhookEvents.externalId, externalId)));
}

/** Services stop repeating a delivery after a few days at most. */
export async function pruneWebhookEvents(): Promise<void> {
  await db.delete(webhookEvents).where(sql`${webhookEvents.createdAt} < now() - interval '30 days'`);
}
