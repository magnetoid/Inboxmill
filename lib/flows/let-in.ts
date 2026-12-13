// Whether the rules of a flow let someone in.
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, flows } from "@/db/schema";
import { filterToSql } from "@/lib/contacts/filter";
import type { Filter } from "@/lib/contacts/filter-types";
import { m } from "@/lib/i18n/translate";
import { aboutMatches, startedBy } from "./about";
import type { Rules } from "./types";

const NOT_LET_IN = m("The rules of the flow did not let them in.");

export const contactMatches = async (contactId: string, filter: Filter) => (await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), await filterToSql(filter)))).length > 0;

/** Looks at someone who just came in. False when the rules keep them out: then the run is marked, and counts for nothing. */
export async function letIn(run: { id: string; contactId: string; entryKey: string }, rules: Rules, now: Date): Promise<boolean> {
  const ok = (!rules.only || (await contactMatches(run.contactId, rules.only))) && (!rules.about || aboutMatches(rules.about, await startedBy(run, now)));
  // Nothing is written over someone who left meanwhile.
  if (!ok) await db.update(flowRuns).set({ status: "skipped", reason: NOT_LET_IN, heldUntil: null }).where(and(eq(flowRuns.id, run.id), eq(flowRuns.status, "waiting")));
  return ok;
}

/**
 * Looks now at everything of this person the worker did not get to yet. Done before they come in again: an order that the rules
 * keep out must not stand in the way of the next one, which they may let in.
 */
export async function settleEntries(contactId: string, now: Date = new Date()): Promise<void> {
  const open = await db
    .select({ id: flowRuns.id, contactId: flowRuns.contactId, entryKey: flowRuns.entryKey, rules: flows.rules })
    .from(flowRuns)
    .innerJoin(flows, eq(flows.id, flowRuns.flowId))
    .where(and(eq(flowRuns.contactId, contactId), eq(flowRuns.status, "waiting"), eq(flowRuns.step, 0), isNull(flowRuns.stepId), eq(flows.status, "live"), sql`(${flows.rules} ? 'only' or ${flows.rules} ? 'about')`));
  for (const run of open) await letIn(run, run.rules as Rules, now);
}
