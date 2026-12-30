/**
 * AN OPEN ITEM OF ANOTHER FERRET (2026-12-30). A lead that closes or deletes a topic puts away a question somebody else may be working on: an
 * open item on the topic whose ferret is neither the one who acts nor a ferret below it. Refused, by name, so the lead writes to that ferret or
 * joins the topic into another one (the item goes along). The owner is never refused, and an item no ferret made (the owner's or the program's
 * own) is no other ferret's. The check is read first for the sentence and written again INTO the commit as a guard (`guardStatement`), so a
 * question that comes in the same moment turns the act into "read it again" instead of putting it away.
 */
import { AskRefusedError } from '../../../contract/v2/index.ts';
import { askReference, topicReference } from '../../../contract/snapshot/ask-reference.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';

/** Looks at the open items of ferrets on the topic: the ferrets that may stand beside `by` (itself and those below it), and the first item of any other. */
async function lookAt(
  ctx: TopicsContext,
  topic: number,
  by: string,
): Promise<{ readonly mine: readonly string[]; readonly other?: { readonly item: number; readonly ferret: string } }> {
  const rows = await ctx.deps.store.rows<{ id: number; from_ferret: string }>({
    sql: `SELECT a.id AS id, a.from_ferret AS from_ferret
            FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id
           WHERE c.topic_id = ? AND a.kind = 'agenda' AND a.state = 'open' AND a.from_ferret IS NOT NULL AND a.from_ferret <> ?
           ORDER BY a.id LIMIT 200`,
    params: [topic, by],
  });
  const mine: string[] = [by];
  for (const row of rows) {
    if (!mine.includes(row.from_ferret) && (await ctx.deps.isLeadOf?.(by, row.from_ferret)) === true)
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
): Promise<readonly string[]> {
  const { mine, other } = await lookAt(ctx, topic, by);
  if (other !== undefined) {
    const name = (await ctx.deps.nameOf?.(other.ferret)) ?? 'another ferret';
    throw new AskRefusedError(
      `${topicReference(idText(topic))} holds an open question of ${name} (${askReference(idText(other.item))}): write to ${name}, or join the topic into another, the question goes along.`,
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
