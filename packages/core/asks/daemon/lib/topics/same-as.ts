/**
 * A NEW ITEM THAT ASKS WHAT ANOTHER FERRET'S OPEN ONE ASKS (`fy agenda add --file f --same-as A17 --reason "…"`): it is made standing with that one, in
 * the ONE commit that makes it, or it is not made at all. The owner never has two of them, not for a moment. Every check is the join's own
 * (`joining-items.ts`), asked of the item as it will be written: first without a number, so a refusal takes none, then again against what is committed.
 */
import {
  type AskId,
  AskRefusedError,
  askReference,
} from '../../../contract/v2/index.ts';
import { nearItems } from '../near.ts';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import {
  allowed,
  itemEnd,
  joinedNow,
  leadOf,
  settled,
  type Side,
  sideOf,
  UNBORN,
  waits,
} from './joining-items.ts';
import { type JoinedAtOnce, orNothingMade } from './nothing-made.ts';
import { numberOf, type StoredAgenda, type Who } from './service-parts.ts';
import type { ObjectWrite } from './statements.ts';
import { standingOn } from './standing-items.ts';
import { nearOpen } from './topic-writes.ts';

/** The new item as it will be written. */
export interface BornItem {
  readonly id: number;
  readonly write: ObjectWrite;
  readonly at: string;
}

export interface SameAs {
  readonly id: AskId;
  readonly why: string;
}

/** The item the new one is to stand with: the end of its chain, when it was joined on since. */
export async function theirsOf(ctx: TopicsContext, by: string, id: AskId): Promise<Side> {
  const end = await itemEnd(ctx, numberOf(id));
  // An answer on its way comes first.
  await settled(ctx, end);
  const theirs = await sideOf(ctx, end);
  const name = idText(end);
  if (theirs.row.raised_by !== 'daemon' && leadOf(theirs.row) === by)
    throw new AskRefusedError(
      `${askReference(name)} is your own. Write it there: fy agenda show ${name} --yaml > f; edit f; fy agenda put ${name} --file f`,
      'invalid',
    );
  return theirs;
}

/** The new item as the join reads one: what its rows will say once they are written. */
function sideOfNew(id: number, write: ObjectWrite, who: Who, by: string, at: string): Side {
  const stored = write.document as StoredAgenda;
  return {
    row: {
      id,
      kind: 'agenda',
      state: 'open',
      title: write.title,
      why: write.premise,
      recommendation: null,
      how_to_resolve: null,
      context: write.context === '' ? null : write.context,
      options_json: null,
      fields_json: null,
      urgency: write.urgency,
      waiting: 'owner',
      snoozed_until: null,
      about_kind: 'machine',
      about_ref: null,
      from_ferret: who.from ?? null,
      raised_by: who.raisedBy,
      raiser: by,
      raise_key: null,
      raised_at: at,
      closed_at: null,
      close_reason: null,
      answer_json: null,
      answered_by: null,
      version: 1,
      summary: '',
      wording: '',
    },
    object: {
      ask_id: id,
      topic_id: write.topicId,
      body_json: JSON.stringify(stored),
      updated_at: at,
      answering: null,
      request_json: null,
      expired_at: null,
      pushed_at: null,
    },
    stored,
    lines: 0,
  };
}

/** One question of a ferret is asked once: not again beside its own open one, and not a second time on the same item. */
async function refuseTwice(ctx: TopicsContext, by: string, mine: Side, theirs: Side): Promise<void> {
  const other = askReference(idText(theirs.row.id));
  for (const { id, ferret } of await standingOn(ctx.deps.store, theirs.row.id))
    if (ferret === by && (await ctx.deps.store.ask(id))?.title === mine.row.title)
      throw new AskRefusedError(
        `${askReference(idText(id))} of yours says the same and stands with ${other} already: the answer reaches you`,
        'invalid',
      );
  const own = (await nearOpen(ctx, by, undefined)).filter(item => item.from === by && item.answered !== true);
  const open = nearItems({ title: mine.row.title, ask: mine.row.why, from: by, card: undefined }, own).find(
    verdict => verdict.alike !== true,
  );
  if (open !== undefined)
    throw new AskRefusedError(
      `${askReference(open.item.id)} «${open.item.title}» of yours is open and asks much the same. Join that one: fy agenda merge ${open.item.id} --into ${idText(theirs.row.id)} --same --why "<reason>"`,
      'invalid',
    );
}

/** What is committed beside the new item, or the refusal. `id`: {@link UNBORN} while it has no number, so that a refusal takes none. */
export async function standsAtBirth(
  ctx: TopicsContext,
  by: string,
  who: Who,
  made: BornItem,
  sameAs: SameAs,
) {
  return await orNothingMade(async () => {
    const theirs = await theirsOf(ctx, by, sameAs.id);
    const mine = sideOfNew(made.id, made.write, who, by, made.at);
    const nameless: Side = { ...mine, row: { ...mine.row, id: UNBORN } };
    const other = idText(theirs.row.id);
    const { ferret, stands } = await allowed(ctx, by, nameless, theirs, {
      from: [idText(UNBORN)],
      why: sameAs.why,
      same: true,
    }).catch((error: unknown) => {
      if (error instanceof AskRefusedError && error.code === 'invalid' && !waits(theirs.row))
        throw new AskRefusedError(
          `${askReference(other)} does not wait for the owner now. What came of it: fy topic agenda show ${other}`,
          'invalid',
        );
      throw error;
    });
    if (!stands || ferret === undefined)
      throw new AskRefusedError(
        `${askReference(other)} is of a ferret that works for you, and the answer there goes to that ferret alone`,
        'invalid',
      );
    if (mine.stored.page?.tabs.some(tab => 'fromWork' in tab || 'fromRequest' in tab) === true)
      throw new AskRefusedError('yours shows a plan or a question that the owner says yes to', 'invalid');
    await refuseTwice(ctx, by, nameless, theirs);
    if (theirs.object.answering !== null)
      throw new AskRefusedError('an answer is being applied on it', 'busy');
    const step = await joinedNow(ctx, {
      ferret,
      byName: (await ctx.deps.nameOf?.(ferret)) ?? 'a ferret',
      why: sameAs.why.trim(),
      from: mine,
      into: theirs,
      at: made.at,
      same: true,
      stands,
      unborn: true,
    });
    const asked = idText(numberOf(sameAs.id));
    return {
      statements: step.statements,
      touched: step.touched,
      tell: step.result.tell,
      joined: {
        into: other,
        undoUntil: step.result.until,
        notes: [
          ...(asked === other ? [] : [`${askReference(asked)} was joined into ${askReference(other)}: everything went there`]),
          ...step.result.notes,
        ],
      } satisfies JoinedAtOnce,
    };
  });
}
