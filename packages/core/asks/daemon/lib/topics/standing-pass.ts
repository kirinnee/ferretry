/**
 * THE PASS OVER THE QUESTIONS THAT STAND WITH ANOTHER'S (`standing-items.ts`), at the start and every half minute. An item is closed by many doors and an
 * older build knows nothing of this, so no door is asked: the pass looks at what is there.
 *
 *  - What the owner said on the other and the standing ferret did not hear yet is told now, by the number of the act: never twice.
 *  - The other was closed without the owner's answer, by its ferret, a lead or the program, or it is something else now: a question that asks nothing any
 *    more, one that told and asks, a Request, one a yes hangs on: the standing question is OPEN AGAIN by itself, once, on its own topic, whatever the number of open items is.
 *    What the owner put away stays away. Its tab goes off the other while that is still open, so nobody reads the question twice; a Request, or one a yes hangs
 *    on, is not written again (its words are what the yes is given to) and keeps it.
 *  - With a chain it waits for the one it stands with directly: that one opens again, and the question goes on standing with it.
 */
import {
  agendaAnswerId,
  type AnswerInput,
  type AskRef,
  askReference,
  deliveryText,
  isOwner,
} from '../../../contract/v2/index.ts';
import { TOLD_SQL } from '../../find/plans.ts';
import { openActsSql } from '../hung/statements.ts';
import type { Plan } from '../store/queries.ts';
import { type AskDb, idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import { committed, holds, markJoined, sideOf, withoutTab } from './joining-items.ts';
import { itemKeysOf, planItemKeys, writeItemKey } from './item-keys.ts';
import { numberOf, type StoredAgenda } from './service-parts.ts';
import {
  givesNoRight,
  heardUpTo,
  plainKind,
  type SaidThere,
  STANDS_MARKS,
  type StandingItem,
  standsOf,
  standsWith,
  toldBeside,
} from './standing-items.ts';
import { type ObjectDb, planObject, rewriteObject } from './statements.ts';
import { type TidyFact, tidyFactOf } from './tidy.ts';

/** The most questions one read of a pass gives. */
const PASS_MOST = 100;
/** The most acts one look tells. */
const ACTS_MOST = 200;
const MAX_CHAIN = 16;

/**
 * The standing questions something is due for: the item they were joined into is closed or gone, asks nothing or more than a question now, or holds an act
 * of the owner they did not hear. One read; with nothing due it writes nothing and reads nothing more.
 */
export const planStandingDue = (after: number, limit: number): Plan => ({
  sql: `WITH mine AS MATERIALIZED (
          SELECT m.ask_id AS id, (SELECT json_extract(v.content_json, '$.tidy') FROM ask_versions v WHERE v.ask_id = m.ask_id ORDER BY v.v DESC LIMIT 1) AS tidy
            FROM ask_objects m INDEXED BY ask_objects_verify WHERE m.verify_pending IS NOT NULL AND m.verify_pending LIKE ? AND m.ask_id > ?)
        SELECT mine.id AS id FROM mine
          LEFT JOIN asks t ON t.id = CAST(substr(json_extract(mine.tidy, '$.into'), 2) AS INTEGER)
          LEFT JOIN ask_objects o ON o.ask_id = t.id
         WHERE t.id IS NULL OR t.state <> 'open' OR EXISTS (SELECT 1 FROM ask_requests r WHERE r.ask_id = t.id) OR ${openActsSql('t.id')} > 0 
            OR (${TOLD_SQL} AND json_extract(mine.tidy, '$.stands.tells') IS NULL)
            OR (SELECT coalesce(max(seq), 0) FROM ask_acts WHERE ask_id = t.id) > json_extract(mine.tidy, '$.stands.heard')
         ORDER BY mine.id LIMIT ?`,
  params: [STANDS_MARKS, after, limit],
});

/** One item on the way from a standing question to the end of its chain, and since when the question stands with it. */
interface Step {
  readonly id: number;
  readonly since: string;
}

/** The way to the end of the chain, and whether one in between stands itself (then that one comes back first). */
async function wayFrom(
  ctx: TopicsContext,
  fact: TidyFact,
): Promise<{ readonly way: readonly Step[]; readonly between: boolean }> {
  const way: Step[] = [];
  let between = false;
  let link: TidyFact | undefined = fact;
  while (link?.into !== undefined && way.length < MAX_CHAIN) {
    const id = numberOf(link.into as AskRef);
    if (way.some(step => step.id === id)) break;
    way.push({ id, since: link.at });
    const further = await tidyFactOf(ctx, id);
    link = further?.kind === 'joined' && further.what === 'item' ? further : undefined;
    if (standsOf(link) !== undefined) between = true;
  }
  return { way, between };
}

interface ActDb {
  readonly seq: number;
  readonly answer_id: string;
  readonly ask_id: number;
  readonly by: string;
  readonly effect: string;
  readonly answer_json: string;
  readonly at: string;
}

/** Looks at one standing question and does what is due. Two that look at once: one commits, the other finds it done. */
export async function settleStanding(ctx: TopicsContext, id: number): Promise<void> {
  const { store, asks } = ctx.deps;
  await committed(ctx, 'standing-item', async () => {
    const nothing = { statements: [], touched: [], result: undefined };
    const fact = await tidyFactOf(ctx, id);
    const stands = standsOf(fact);
    if (fact === undefined || stands === undefined) return nothing;
    const from = await sideOf(ctx, id);
    const ferret = from.row.from_ferret;
    if (ferret === null) return nothing;
    const { way, between } = await wayFrom(ctx, fact);
    const ids = way.map(step => step.id);
    const endId = ids.at(-1) as number;
    const end = await store.ask(endId);
    const object = end === undefined ? undefined : await store.one<ObjectDb>(planObject(end.id));
    const item: StandingItem = {
      id,
      ferret,
      heard: stands.heard,
      v: fact.v,
      done: false,
      tells: stands.tells === true,
    };
    // An answer that gives a right is told to nobody: the question opens again and is asked by itself.
    if (
      end !== undefined &&
      end.from_ferret !== null &&
      object !== undefined &&
      (await givesNoRight(store, end, object))
    ) {
      const acts = await store.rows<ActDb>({
        sql: `SELECT seq, answer_id, ask_id, by, effect, answer_json, at FROM ask_acts
               WHERE ask_id IN (${ids.map(() => '?').join(', ')}) AND seq > ? ORDER BY seq LIMIT ${String(ACTS_MOST)}`,
        params: [...ids, stands.heard],
      });
      // What was said further along the chain before this question came there was not said to it.
      const said = acts.filter(
        each =>
          isOwner(each.by) &&
          (each.ask_id === ids[0] || way.some(step => step.id === each.ask_id && each.at >= step.since)),
      );
      // The first answer is the one it stood for; later rounds of the other are not told. What they asked back before it is told first, one at a look.
      const act = said[0];
      if (act !== undefined) {
        const what: SaidThere = act.effect === 'dismiss' ? 'away' : act.effect === 'needs-info' ? 'back' : 'answered';
        const on = act.ask_id === end.id ? end : ((await store.ask(act.ask_id)) as AskDb);
        const answer = JSON.parse(act.answer_json) as AnswerInput;
        // An answer is told with the question it was given to. One of a round that is over by now stands alone: a wrong pair is worse than none.
        const body = on.id === end.id ? object : ((await store.one<ObjectDb>(planObject(on.id))) as ObjectDb);
        const { rounds } = JSON.parse(body.body_json) as StoredAgenda;
        const ref = idText(on.id);
        const over = rounds.slice(0, -1).some((_, round) => act.answer_id === agendaAnswerId(ref, round));
        const words = over
          ? deliveryText(`^${ref}`, `the question was written anew since, read ^${ref}`, answer, act.by)
          : await asks.replyText(on, { answer }, act.by, on.title);
        const [text = words] = (await ctx.deps.mask?.([words])) ?? [];
        const name = (await ctx.deps.nameOf?.(end.from_ferret).catch((): undefined => undefined)) ?? 'another ferret';
        return {
          statements: heardUpTo(item, act.seq, what !== 'back'),
          touched: [id],
          outbox: toldBeside(
            [item],
            { id: on.id, ferret: end.from_ferret, name, asks: (await plainKind(store, on, body)) === 'asks' },
            { what, text, sendId: `deliver:${act.answer_id}`, at: act.at },
          ),
          result: undefined,
        };
      }
    }
    if (between) return nothing;
    // Whoever has the turn: mine can still stand with it.
    const kind = end?.state === 'open' && object !== undefined ? await plainKind(store, end, object) : undefined;
    if (standsWith(item.tells ? 'tells' : 'asks', kind)) return nothing;
    const there = kind !== undefined && endId === ids[0] ? await sideOf(ctx, endId) : undefined;
    // An answer is being applied: looked at again when it stands.
    if (typeof there?.object.answering === 'string') return nothing;
    const direct = itemKeysOf(await store.one(planItemKeys(ids[0] as number)));
    const moved = fact.moved as {
      readonly tab?: Parameters<typeof withoutTab>[2];
      readonly was: string;
      readonly closedAt: string | null;
      readonly reason: string | null;
    };
    const other = askReference(idText(endId));
    const off = there === undefined ? undefined : withoutTab(from, there, moved.tab).write;
    return {
      statements: [
        holds(from),
        ...(end === undefined
          ? []
          : [
              {
                sql: 'UPDATE asks SET version = version WHERE id = ? AND version = ?',
                params: [end.id, end.version],
                expectChanges: 1,
              },
            ]),
        {
          sql: `UPDATE ask_versions SET content_json = json_remove(content_json, '$.tidy')
                WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
          params: [id, id],
          expectChanges: 1,
        },
        {
          sql: `UPDATE asks SET state = 'open', closed_at = ?, close_reason = ?, version = version + 1
                WHERE id = ? AND kind = 'agenda' AND version = ? AND state = 'archived'`,
          params: [moved.closedAt, moved.reason, id, from.row.version],
          expectChanges: 1,
        },
        markJoined(id, null),
        ...(there === undefined || off === undefined
          ? []
          : rewriteObject({
              id: endId,
              version: there.row.version,
              write: off,
              reopen: false,
              at: ctx.deps.clock.now(),
              by: ferret,
              rests: true,
            })),
        ...(end === undefined
          ? []
          : [
              writeItemKey(
                ids[0] as number,
                'joinedFrom',
                direct.joinedFrom.filter(each => each !== id),
              ),
            ]),
      ],
      touched: off === undefined ? [id] : [id, endId],
      outbox: [
        {
          effectId: `stands-back:${idText(id)}:${fact.at}`,
          kind: 'deliver',
          payload: JSON.stringify({
            ferret,
            hold: true,
            text: `${askReference(idText(id))} is open again and waits for the owner: ${other}, which it stood with, no longer asks the owner that question, and the owner did not answer it there.`,
          }),
        },
      ],
      result: undefined,
    };
  });
}

/** One pass: what is due, one after the other. An item that cannot be read never holds the others up. */
export async function standingPass(
  ctx: TopicsContext,
  warn: (message: string) => void = () => undefined,
  most = PASS_MOST,
): Promise<number> {
  let looked = 0;
  for (let after = 0; ; ) {
    const due = await ctx.deps.store.rows<{ id: number }>(planStandingDue(after, most));
    for (const { id } of due)
      try {
        await settleStanding(ctx, id);
      } catch (error) {
        warn(`asks: the question ${idText(id)} that stands with another could not be looked at: ${String(error)}`);
      }
    looked += due.length;
    if (due.length < most) return looked;
    after = (due.at(-1) as { id: number }).id;
  }
}
