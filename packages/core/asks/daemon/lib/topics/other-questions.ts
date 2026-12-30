/**
 * AN OPEN ITEM OF ANOTHER FERRET (2026-12-30). A lead that closes or deletes a topic puts away a question somebody else may be working on: an
 * open item on the topic whose ferret is neither the one who acts nor a ferret below it. Refused, by name, so the lead writes to that ferret or
 * joins the topic into another one (the item goes along). The owner is never refused. An item no ferret made (the owner's own) is no other
 * ferret's; an item a ferret asked for counts, a plan the Board raised for another lead among them. The topic's own lead belongs to the one who
 * acts once `mayTidy` let it through (a lead above, or a lead of the project taking the topic of one that ended), and so does a ferret that
 * has ended for good with nobody living above it: it answers nobody, its item stays open with the owner. A ferret only asleep or unreadable is
 * living. The check is read first for the sentence and written again INTO the commit as a guard (`noOthersQuestionGuard`), so a question that
 * comes in the same moment turns the act into a refusal by name instead of putting it away.
 */
import { AskRefusedError } from '../../../contract/v2/index.ts';
import { askReference, topicReference } from '../../../contract/snapshot/ask-reference.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';

/**
 * Where a ferret stands by its record (the one rule `mayTidyEnded` and the questions share): living (asleep, restarting or unreadable is
 * living), ended with nobody living above it, or ended with a living ferret above it (named).
 */
export async function standing(
  ctx: TopicsContext,
  ferret: string,
): Promise<{ readonly state: 'living' | 'ended' } | { readonly state: 'ended-led'; readonly above: string }> {
  const facts = await ctx.deps.ferretFacts?.(ferret);
  if (facts?.ended !== true) return { state: 'living' };
  const above = facts.parent === undefined ? undefined : await ctx.deps.ferretFacts?.(facts.parent);
  return facts.parent !== undefined && above?.ended !== true
    ? { state: 'ended-led', above: facts.parent }
    : { state: 'ended' };
}

/** Looks at the open items of ferrets on the topic: the ferrets that may stand beside `by` (itself, the topic's lead and those below it), and the first item of any other. */
async function lookAt(
  ctx: TopicsContext,
  topic: number,
  by: string,
  lead: string | undefined,
): Promise<{ readonly mine: readonly string[]; readonly other?: { readonly item: number; readonly ferret: string } }> {
  const rows = await ctx.deps.store.rows<{ id: number; from_ferret: string }>({
    // One row per ferret (its first open item): the ferrets on a topic are few, however many items it holds.
    sql: `SELECT min(a.id) AS id, a.from_ferret AS from_ferret
            FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id
           WHERE c.topic_id = ? AND a.kind = 'agenda' AND a.state = 'open' AND a.from_ferret IS NOT NULL AND a.from_ferret <> ?
           GROUP BY a.from_ferret ORDER BY min(a.id) LIMIT 200`,
    params: [topic, by],
  });
  const mine: string[] = lead === undefined || lead === by ? [by] : [by, lead];
  for (const row of rows) {
    if (mine.includes(row.from_ferret)) continue;
    // A ferret that has ended for good with no living ferret above it answers nobody: its item stays open with the owner, and is no reason to refuse.
    if (
      (await ctx.deps.isLeadOf?.(by, row.from_ferret)) === true ||
      (await standing(ctx, row.from_ferret)).state === 'ended'
    )
      mine.push(row.from_ferret);
  }
  const other = rows.find(row => !mine.includes(row.from_ferret));
  return other === undefined ? { mine } : { mine, other: { item: other.id, ferret: other.from_ferret } };
}

/** Refuses the act of a ferret while another ferret's question is open on the topic; answers the ferrets whose questions may stand (for the guard). */
export async function refuseIfOthersQuestion(
  ctx: TopicsContext,
  topic: number,
  by: string,
  lead: string | undefined,
): Promise<readonly string[]> {
  const { mine, other } = await lookAt(ctx, topic, by, lead);
  if (other !== undefined) {
    const name = (await ctx.deps.nameOf?.(other.ferret)) ?? 'another ferret';
    const where = `${topicReference(idText(topic))} holds an open question of ${name}`;
    const item = askReference(idText(other.item));
    // One that has ended, with a ferret above it that lives, is asked through that one.
    const stands = await standing(ctx, other.ferret);
    if (stands.state === 'ended-led') {
      const above = (await ctx.deps.nameOf?.(stands.above)) ?? 'the ferret above it';
      throw new AskRefusedError(`${where}, who has ended (${item}): ask ${above}, who is above it.`, 'invalid');
    }
    throw new AskRefusedError(
      `${where} (${item}): write to ${name}, or join the topic into another, the question goes along.`,
      'invalid',
    );
  }
  return mine;
}

/** The guard that goes INTO the commit: no open item of a ferret outside `mine` stands on the topic when the topic is put away. */
export const noOthersQuestionGuard = (topic: number, mine: readonly string[]): Statement => ({
  sql: `UPDATE asks SET version = version
         WHERE id = ? AND kind = 'topic'
           AND NOT EXISTS (
             SELECT 1 FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id
              WHERE c.topic_id = ? AND a.kind = 'agenda' AND a.state = 'open' AND a.from_ferret IS NOT NULL
                AND a.from_ferret NOT IN (${mine.map(() => '?').join(', ')}))`,
  params: [topic, topic, ...mine],
  expectChanges: 1,
});
