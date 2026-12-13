// Blocks the owner uses in many emails. An email holds a complete copy, marked with the saved block it came from: so an email that is
// approved, scheduled or sent never changes, and only drafts follow when the saved block does.
import { randomUUID } from "node:crypto";
import { asc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, savedBlocks, templates, type AbTest } from "@/db/schema";
import { m } from "@/lib/i18n/translate";
import { parseBlocks, type Block } from "./blocks";
import { copyBlock, mapBlocks, sameBlock, unmarked } from "./tree";

export type SavedBlock = { id: string; name: string; block: Block; updatedAt: Date };
export const BLOCK_GONE = m("That saved block no longer exists.");
const isId = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
const named = (name: string) => name.trim().slice(0, 200) || m("Untitled block");
const shown = (r: typeof savedBlocks.$inferSelect): SavedBlock => ({ id: r.id, name: r.name, block: r.block as Block, updatedAt: r.updatedAt });
/** The list of blocks holds a copy of this saved block, however deep. */
const holds = (column: SQL | unknown, id: string): SQL => sql`jsonb_path_exists(coalesce(${column}, 'null'::jsonb), '$.**.saved ? (@ == $id)', jsonb_build_object('id', ${id}::text))`;

/** `emails`: how many drafts and templates use it. */
export async function listSavedBlocks(): Promise<(SavedBlock & { emails: number })[]> {
  const rows = await db
    .select({
      row: savedBlocks,
      emails: sql<number>`((select count(*) from campaigns c where c.status = 'draft' and (jsonb_path_exists(c.blocks, '$.**.saved ? (@ == $id)', jsonb_build_object('id', saved_blocks.id::text)) or jsonb_path_exists(coalesce(c.ab_test, 'null'::jsonb), '$.**.saved ? (@ == $id)', jsonb_build_object('id', saved_blocks.id::text))))
        + (select count(*) from templates t where jsonb_path_exists(t.blocks, '$.**.saved ? (@ == $id)', jsonb_build_object('id', saved_blocks.id::text))))::int`,
    })
    .from(savedBlocks)
    .orderBy(asc(sql`lower(${savedBlocks.name})`), asc(savedBlocks.id))
    .limit(500);
  return rows.map((r) => ({ ...shown(r.row), emails: r.emails }));
}

export async function getSavedBlock(id: string): Promise<SavedBlock | null> {
  if (!isId(id)) return null;
  const [r] = await db.select().from(savedBlocks).where(eq(savedBlocks.id, id));
  return r ? shown(r) : null;
}

export async function createSavedBlock(name: string, block: unknown): Promise<SavedBlock> {
  const [r] = await db.insert(savedBlocks).values({ name: named(name), block: unmarked(parseBlocks([block])[0]) }).returning();
  return shown(r);
}

export async function renameSavedBlock(id: string, name: string): Promise<void> {
  if (isId(id)) await db.update(savedBlocks).set({ name: named(name) }).where(eq(savedBlocks.id, id));
}

/** The emails that use it keep their copy. */
export async function deleteSavedBlock(id: string): Promise<void> {
  if (isId(id)) await db.delete(savedBlocks).where(eq(savedBlocks.id, id));
}

/**
 * Gives the saved block new content, and every draft and template that shows the old. A copy someone changed in one email is left
 * alone. `changed` and `kept` count emails and templates.
 */
export async function changeSavedBlock(id: string, block: unknown): Promise<{ ok: true; changed: number; kept: number } | { ok: false; error: string }> {
  const next = unmarked(parseBlocks([block])[0]);
  if (!isId(id)) return { ok: false, error: BLOCK_GONE };
  return db.transaction(async (tx) => {
    const [was] = await tx.select().from(savedBlocks).where(eq(savedBlocks.id, id)).for("update");
    if (!was) return { ok: false as const, error: BLOCK_GONE };
    const old = was.block as Block;
    // Columns cannot stand inside columns, and some copies may.
    if (old.type !== next.type) return { ok: false as const, error: m("A saved block stays the same kind of block. Save this one as a new block.") };
    await tx.update(savedBlocks).set({ block: next, updatedAt: new Date() }).where(eq(savedBlocks.id, id));
    let changed = 0;
    let kept = 0;
    const swap = (blocks: Block[]) => {
      let hit = false;
      let own = false;
      const out = mapBlocks(blocks, (b) => {
        if (b.saved !== id) return b;
        if (sameBlock(b, next)) return b;
        if (!sameBlock(b, old)) return (own = true), b;
        hit = true;
        // New ids inside too: one email may hold two copies.
        return { ...copyBlock(next, () => randomUUID().slice(0, 8)), id: b.id, saved: id } as Block;
      });
      return { out, hit, own };
    };
    const count = (parts: { hit: boolean; own: boolean }[]) => {
      if (parts.some((p) => p.hit)) changed++;
      else if (parts.some((p) => p.own)) kept++;
    };
    const drafts = await tx
      .select({ id: campaigns.id, blocks: campaigns.blocks, abTest: campaigns.abTest })
      .from(campaigns)
      .where(sql`${campaigns.status} = 'draft' and (${holds(campaigns.blocks, id)} or ${holds(campaigns.abTest, id)})`)
      .for("update");
    for (const c of drafts) {
      const a = swap(c.blocks as Block[]);
      const b = swap((c.abTest?.blocksB ?? []) as Block[]);
      count([a, b]);
      if (a.hit || b.hit) await tx.update(campaigns).set({ blocks: a.out, ...(b.hit ? { abTest: { ...c.abTest, blocksB: b.out } as AbTest } : {}) }).where(eq(campaigns.id, c.id));
    }
    for (const x of await tx.select().from(templates).where(holds(templates.blocks, id)).for("update")) {
      const a = swap(x.blocks as Block[]);
      count([a]);
      if (a.hit) await tx.update(templates).set({ blocks: a.out }).where(eq(templates.id, x.id));
    }
    return { ok: true as const, changed, kept };
  });
}
