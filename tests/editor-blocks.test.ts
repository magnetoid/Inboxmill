// The advanced blocks of the email editor: saved blocks, codes of one's own, blog posts, which products.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, couponCodes, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { sameBlock } from "@/lib/email/tree";
import { changeSavedBlock, createSavedBlock, deleteSavedBlock, listSavedBlocks, renameSavedBlock } from "@/lib/email/saved-blocks";
import { listTemplates, saveTemplate } from "@/lib/email/templates";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { stopBoss } from "@/lib/queue";

const text = (id: string, words: string, more: object = {}): Block => parseBlocks([{ id, type: "text", text: words, ...more }])[0];
const wordsOf = (bs: Block[]) => bs.flatMap((b) => (b.type === "columns" ? b.columns.flat() : [b])).map((b) => (b.type === "text" ? b.text : b.type));
afterAll(stopBoss);

describe("saved blocks", () => {
  beforeEach(resetDb);
  const draft = async (blocks: Block[], patch: object = {}) => (await updateCampaign((await createCampaign("News")).id, { blocks, ...patch })).id;
  const blocksOf = async (id: string) => (await getCampaign(id))!.blocks;

  it("are the same whatever their ids, and different when anything else differs", () => {
    expect(sameBlock(text("a", "Hi"), { ...text("b", "Hi"), saved: crypto.randomUUID() })).toBe(true);
    expect(sameBlock(text("a", "Hi"), text("a", "Ho"))).toBe(false);
    expect(sameBlock(text("a", "Hi"), text("a", "Hi", { style: { align: "right" } }))).toBe(false);
    const col = (x: string, w: string): Block => ({ id: x, type: "columns", columns: [[text(`${x}1`, w) as never], []] });
    expect(sameBlock(col("a", "Hi"), col("b", "Hi"))).toBe(true);
    expect(sameBlock(col("a", "Hi"), col("b", "Ho"))).toBe(false);
  });

  it("change in every draft and template that uses them, also inside columns and in version B", async () => {
    const s = await createSavedBlock("Opening hours", text("x", "Open 9 to 5"));
    const copy = (id: string) => ({ ...text(id, "Open 9 to 5"), saved: s.id });
    const one = await draft([text("1", "Hello"), copy("2")]);
    const two = await draft([{ id: "c", type: "columns", columns: [[copy("3") as never], []] }], { subject: "S", abTest: { subjectB: "B", previewTextB: "", testPercent: 20, waitHours: 4, metric: "opens", blocksB: [copy("4")] } });
    await saveTemplate("Letter", [copy("5")], null);
    expect((await listSavedBlocks())[0]).toMatchObject({ name: "Opening hours", emails: 3 });

    const r = await changeSavedBlock(s.id, text("x", "Open 10 to 6"));
    expect(r).toEqual({ ok: true, changed: 3, kept: 0 });
    expect(wordsOf(await blocksOf(one))).toEqual(["Hello", "Open 10 to 6"]);
    expect((await blocksOf(one))[1]).toMatchObject({ id: "2", saved: s.id });
    expect(wordsOf(await blocksOf(two))).toEqual(["Open 10 to 6"]);
    expect(wordsOf((await getCampaign(two))!.abTest!.blocksB as Block[])).toEqual(["Open 10 to 6"]);
    expect(wordsOf((await listTemplates())[0].blocks)).toEqual(["Open 10 to 6"]);
  });

  it("leave alone what someone changed in one email, and every email that is no longer a draft", async () => {
    const s = await createSavedBlock("Hours", text("x", "Open 9 to 5"));
    const own = await draft([{ ...text("1", "Open 9 to 5, closed on Friday"), saved: s.id }]);
    const copy = { ...text("2", "Open 9 to 5"), saved: s.id };
    const frozen: string[] = [];
    for (const status of ["scheduled", "awaiting_approval", "sending", "paused", "sent", "cancelled"] as const) {
      const id = await draft([copy]);
      await db.update(campaigns).set({ status }).where(eq(campaigns.id, id));
      frozen.push(id);
    }
    expect(await changeSavedBlock(s.id, text("x", "Open 10 to 6"))).toEqual({ ok: true, changed: 0, kept: 1 });
    expect(wordsOf(await blocksOf(own))).toEqual(["Open 9 to 5, closed on Friday"]);
    for (const id of frozen) expect(wordsOf(await blocksOf(id))).toEqual(["Open 9 to 5"]);
  });

  it("can be columns, hold no marks of other saved blocks, and can be renamed and deleted", async () => {
    const inner = await createSavedBlock("Inner", text("x", "in"));
    const s = await createSavedBlock("  Two  ", { id: "c", type: "columns", saved: inner.id, columns: [[{ ...text("1", "in"), saved: inner.id } as never], []] });
    expect(s.name).toBe("Two");
    expect(JSON.stringify(s.block)).not.toContain(inner.id);
    await renameSavedBlock(s.id, "Both");
    expect((await listSavedBlocks()).map((x) => x.name)).toEqual(["Both", "Inner"]);
    const id = await draft([{ ...text("2", "in"), saved: inner.id }]);
    await deleteSavedBlock(inner.id);
    expect((await listSavedBlocks()).map((x) => x.name)).toEqual(["Both"]);
    // The email keeps its copy, as a block of its own.
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: "2", text: "in" })]);
    expect((await changeSavedBlock(inner.id, text("x", "y"))).ok).toBe(false);
    expect((await changeSavedBlock(s.id, text("x", "now a text"))).ok).toBe(false);
    await expect(createSavedBlock("Bad", { id: "1", type: "button", label: "x", href: "javascript:1" } as never)).rejects.toThrow();
  });
});
