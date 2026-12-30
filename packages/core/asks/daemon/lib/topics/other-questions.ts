/**
 * AN OPEN ITEM OF ANOTHER FERRET (2026-12-30). A lead that closes or deletes a topic puts away a question somebody else may be working on: an
 * open item on the topic whose ferret is neither the one who acts nor a ferret below it. Refused, by name, so the lead writes to that ferret or
 * joins the topic into another one (the item goes along). The owner is never refused. An item no ferret made (the owner's own) is no other
 * ferret's; an item a ferret asked for counts, a plan the Board raised for another lead among them. The topic's own lead belongs to the one who
 * acts once `mayTidy` let it through (a lead above, or a lead of the project taking the topic of one that ended for good), and so does a ferret
 * that has ended for good with nobody living above it: it answers nobody, its item stays open with the owner. A ferret that is only STOPPED,
 * however long, can be started again and still wants its answer: its open question keeps the topic, its own topic too. The check is read first for the sentence and written again INTO the commit as a guard (`noOthersQuestionGuard`), so a question that
 * comes in the same moment turns the act into a refusal by name instead of putting it away.
 */
import { AskRefusedError } from '../../../contract/v2/index.ts';
import { askReference, topicReference } from '../../../contract/snapshot/ask-reference.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';

/** A ferret stopped for this long counts as gone FOR TIDYING: what it left may be closed and joined by another lead of its project. */
export const GONE_AFTER_MS = 72 * 3_600_000;
/** The longest chain of leads that is walked; a longer one is a loop. */
const MAX_CHAIN = 16;

/**
 * Where a ferret stands. `living`: it runs, sleeps, restarts or cannot be read. `stopped`: stopped, by its record, for less than 72 hours (or
 * since nobody can say when). `gone`: stopped for 72 hours or more since its LAST stop, one a person started too; it can be started again.
 * `ended`: ended for good (read from the archive).
 */
export interface Standing {
  readonly state: 'living' | 'stopped' | 'gone' | 'ended';
  /** The nearest ferret above it that lives: who is asked about what it left. */
  readonly above?: string;
  /** What it left is for any lead of its project: it is gone or ended, and so is every ferret above it. */
  readonly free: boolean;
}

/** How a sentence says it. A stopped ferret is never one to write to: a letter does not start it. */
export const howItStands = (stands: Pick<Standing, 'state'>): string =>
  stands.state === 'ended' ? 'has ended' : 'is stopped';

/** Where a ferret stands by its own record: THE ONE RULE for every act on what another ferret left. */
export async function standing(ctx: TopicsContext, ferret: string): Promise<Standing> {
  const now = Date.parse(ctx.deps.clock.now());
  const own = async (id: string) => {
    const facts = await ctx.deps.ferretFacts?.(id);
    const state: Standing['state'] =
      facts?.ended === true
        ? 'ended'
        : facts?.stoppedAt === undefined
          ? 'living'
          : now - Date.parse(facts.stoppedAt) >= GONE_AFTER_MS
            ? 'gone'
            : 'stopped';
    return { state, parent: facts?.parent };
  };
  const first = await own(ferret);
  if (first.state === 'living') return { state: 'living', free: false };
  let free = first.state !== 'stopped';
  let parent = first.parent;
  for (let depth = 0; parent !== undefined; depth += 1) {
    if (depth === MAX_CHAIN) return { state: first.state, free: false };
    const above = await own(parent);
    if (above.state === 'living') return { state: first.state, above: parent, free: false };
    if (above.state === 'stopped') free = false;
    parent = above.parent;
  }
  return { state: first.state, free };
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
  const mine: string[] = [by];
  /** Below `by`, or ended for good with no living ferret above it: that one answers nobody, its item stays open with the owner, and is no reason to refuse. */
  const mayStand = async (ferret: string): Promise<boolean> => {
    if ((await ctx.deps.isLeadOf?.(by, ferret)) === true) return true;
    const stands = await standing(ctx, ferret);
    return stands.state === 'ended' && stands.free;
  };
  if (lead !== undefined && lead !== by && (await mayStand(lead))) mine.push(lead);
  for (const row of rows) {
    if (mine.includes(row.from_ferret)) continue;
    if (await mayStand(row.from_ferret)) mine.push(row.from_ferret);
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
    // One that does not run is asked through the living one above it; with none, the question waits for the owner alone.
    const stands = await standing(ctx, other.ferret);
    const how = howItStands(stands);
    if (stands.above !== undefined) {
      const above = (await ctx.deps.nameOf?.(stands.above)) ?? 'the ferret above it';
      throw new AskRefusedError(`${where}, who ${how} (${item}): ask ${above}, who is above it.`, 'invalid');
    }
    if (stands.state !== 'living')
      throw new AskRefusedError(
        `${where}, who ${how} (${item}): the owner answers it first, or join the topic into another, the question goes along.`,
        'invalid',
      );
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
