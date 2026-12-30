/**
 * THE PASS THAT OPENS WHAT IS JOINED ALREADY BETWEEN FERRETS. An item belongs to its own ferret: an older build joined questions of different ferrets into
 * one, and this pass gives each its own ferret back, once, by itself, at the start of the daemon until a whole look finds nothing more to do. It reads only
 * what is there (the `tidy` fact of a closed item, its mark `joined:<instant>`, the keys of an item that stayed open): no table and no column, and no door is
 * asked, for an item is closed by many.
 *
 *  - A JOINED ITEM OPENS when its ferret lives or is only stopped (it can be started again), the join is no other ferret's above or below it (a lead and its
 *    helpers keep what they joined) and it still asked the owner something. A plain notice, and an item that was answered or put away before, stay closed. A
 *    ferret that ended for good keeps it joined: only the owner's Undo opens it. A join the owner made stays. Its words, answers and files were never
 *    taken from it, so they are all there; the tab it gave the other item comes off while that is still as the join left it.
 *  - WHAT THE OWNER SAID ON THE END OF THE CHAIN counts, and the end is read, never the item in between. An answer, or Not needed, or Clear all (acts of the
 *    owner in `ask_acts`, by `host` or a device) keeps the item closed with the answer to be read; the clearing that comes with the stop window of the end's
 *    ferret does not count. Asking something back is no answer: it is handed on and the item opens. A question that STOOD with the other (`stands`) is told what
 *    it did not hear yet, once (`heard` is the number of the newest act it heard of, so nothing is told twice). The other put away by a ferret, a lead,
 *    the stop window or the program opens it.
 *  - A CHAIN opens from its end backwards: A into B into C opens B first, then A; each at its own ferret.
 *  - ITEMS ONLY TIED (an open item that names another of another ferret, and the topic it was moved to) are untied, each back on its own topic.
 *  - Twice is the same as once, a daemon that ended in the middle finds the rest, and each pass opens at most `most` items. The ferret is told in ONE quiet
 *    line, held (it starts nobody); nothing new sounds for the owner.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import {
  agendaAnswerId,
  type AnswerInput,
  answeredInChat,
  askReference,
  deliveryText,
  isOwner,
  requestAnswerId,
  withoutQuestionBackLine,
} from '../../../contract/v2/index.ts';
import type { Plan } from '../store/queries.ts';
import { type AskDb, idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import { closedOf } from './closing.ts';
import { endOf } from './joining.ts';
import { committed, holds, markJoined, sideOf, withoutTab } from './joining-items.ts';
import { type Beside, itemKeysOf, planItemKeys, writeItemKey } from './item-keys.ts';
import { asksTheOwner } from './new-need.ts';
import { planOpenActs } from '../hung/statements.ts';
import { numberOf, type StoredAgenda } from './service-parts.ts';
import { type ObjectDb, planObject, rewriteObject, wakeTopic } from './statements.ts';
import { type TidyFact, tidyFactOf } from './tidy.ts';

/** The most items one read of the pass gives. */
const PAGE = 100;
/** The longest chain that is followed, as for every join. */
const MAX_CHAIN = 16;
/** How many rounds a pass makes over a chain: one for each link that has to open before the one in front of it. */
const ROUNDS = 4;
/** How long a pass waits for what cannot be read yet, from the start of the daemon. */
const HOUR_MS = 3_600_000;
/** The most acts one look reads. */
const ACTS_MOST = 200;

/** The closed items that carry a mark of a join, after `after`: the pass looks at them one after the other. */
const planJoinedMarks = (after: number, limit: number): Plan => ({
  sql: `WITH mine AS MATERIALIZED (
          SELECT m.ask_id AS id, (SELECT json_extract(v.content_json, '$.tidy') FROM ask_versions v WHERE v.ask_id = m.ask_id ORDER BY v.v DESC LIMIT 1) AS tidy
            FROM ask_objects m INDEXED BY ask_objects_verify WHERE m.verify_pending LIKE 'joined:%' AND m.ask_id > ?)
        SELECT mine.id AS id FROM mine
          JOIN asks a ON a.id = mine.id
          LEFT JOIN asks t ON t.id = CAST(substr(json_extract(mine.tidy, '$.into'), 2) AS INTEGER)
         WHERE json_extract(mine.tidy, '$.kind') = 'joined' AND json_extract(mine.tidy, '$.what') = 'item'
           AND json_extract(mine.tidy, '$.by') <> 'owner' AND json_extract(mine.tidy, '$.moved.was') = 'open'
           AND json_extract(mine.tidy, '$.stands.done') IS NULL
           AND a.from_ferret IS NOT NULL AND (t.id IS NULL OR t.from_ferret IS NOT a.from_ferret)
         ORDER BY mine.id LIMIT ?`,
  params: [after, limit],
});

/** The open items that name another item: tied to it, and kept open. */
const planTied = (after: number, limit: number): Plan => ({
  sql: `SELECT a.id AS id FROM asks a
         WHERE a.kind = 'agenda' AND a.state = 'open' AND a.id > ?
           AND json_extract((SELECT v.content_json FROM ask_versions v WHERE v.ask_id = a.id ORDER BY v.v DESC LIMIT 1), '$.beside') IS NOT NULL
         ORDER BY a.id LIMIT ?`,
  params: [after, limit],
});

interface ActDb {
  readonly seq: number;
  readonly answer_id: string;
  readonly ask_id: number;
  readonly by: string;
  readonly effect: string;
  readonly answer_json: string;
  readonly at: string;
}

/** What the fact of a joined item says of its ferret's question that stands with the other's. */
const standsOf = (fact: TidyFact): TidyFact['stands'] =>
  typeof fact.stands?.heard === 'number' ? fact.stands : undefined;

/** The ferret of an item: who owns it; none for an item of the owner or of the program. */
const ferretOf = (row: AskDb): string | undefined =>
  row.from_ferret === null || isOwner(row.from_ferret) ? undefined : row.from_ferret;

/** Whether a ferret ended for good, read from the record and never from a missing answer. */
const ended = async (ctx: TopicsContext, ferret: string): Promise<boolean> =>
  (await ctx.deps.ferretFacts?.(ferret))?.ended === true;

/** Whether the record of every one of these ferrets can be read just now: not a ferret that is starting, gone or deleted. */
const known = async (ctx: TopicsContext, ferrets: readonly string[]): Promise<boolean> => {
  if (ctx.deps.ferretFacts === undefined) return false;
  for (const each of ferrets) if ((await ctx.deps.ferretFacts(each)) === undefined) return false;
  return true;
};

/**
 * Where an item that opens again is seen: its own topic when that is open, one that was only put away by the machine (it wakes), the end of its chain when it was
 * joined into another and that is open, and an item on no topic where it is. A topic the owner closed, or anybody deleted, sees nothing: `undefined`; one its
 * ferret or a lead closed wakes with the question that comes back to it.
 */
async function topicInSight(
  ctx: TopicsContext,
  topic: number,
): Promise<{ readonly topic: number; readonly wake: boolean } | undefined> {
  const end = await endOf(ctx, topic);
  const row = await ctx.deps.store.ask(end);
  if (row === undefined) return undefined;
  // An item on no topic is stored as its own number, and an old item can stand as a topic: it opens where it is.
  if (row.kind !== 'topic') return { topic, wake: false };
  if (row.state === 'open') return { topic: end, wake: false };
  if (row.state !== 'archived') return undefined;
  // Only a topic the owner closed, or anybody deleted, stays shut; one its ferret or a lead closed wakes with the question that comes back to it.
  if ((await closedOf(ctx, row))?.by === 'owner') return undefined;
  const fact = await tidyFactOf(ctx, end);
  if (fact?.kind === 'deleted' || (fact?.kind === 'closed' && fact.by === 'owner')) return undefined;
  return { topic: end, wake: true };
}

/** Moves an item to another topic, only while it still stands on the one it was read on. */
const moveTopic = (id: number, was: number, set: number): Statement => ({
  sql: 'UPDATE ask_objects SET topic_id = ? WHERE ask_id = ? AND topic_id = ?',
  params: [set, id, was],
  expectChanges: 1,
});

/** Whether its own ferret asked the same again: an open item of the same ferret under the same key, or with the same title word for word. */
const askedAgain = async (ctx: TopicsContext, row: AskDb, ferret: string): Promise<boolean> =>
  (
    await ctx.deps.store.rows<{ id: number }>({
      sql: `SELECT id FROM asks WHERE kind = 'agenda' AND state = 'open' AND from_ferret = ? AND id <> ?
              AND ((? IS NOT NULL AND raise_key = ?) OR title = ?) LIMIT 1`,
      params: [ferret, row.id, row.raise_key, row.raise_key, row.title],
    })
  ).length > 0;

/**
 * Whether the join was made by a lead that may: the lead of both items' ferrets, or one of the two and the lead of the other. What it joined stays, however many
 * times the pass looks.
 */
const madeByLead = async (ctx: TopicsContext, by: string, one: string, other: string): Promise<boolean> => {
  if (isOwner(by) || ctx.deps.isLeadOf === undefined) return false;
  const leads = async (ferret: string): Promise<boolean> =>
    by === ferret || (await ctx.deps.isLeadOf?.(by, ferret)) === true;
  return (await leads(one)) && (await leads(other));
};

/** Whether one is the lead of the other, either way: what they joined is theirs, as before. */
const related = async (ctx: TopicsContext, one: string, other: string): Promise<boolean> =>
  (await ctx.deps.isLeadOf?.(one, other)) === true || (await ctx.deps.isLeadOf?.(other, one)) === true;

/** The way from a join to the end of its chain: the number and when the item came to stand there. */
interface Step {
  readonly id: number;
  readonly since: string;
}

async function wayFrom(ctx: TopicsContext, fact: TidyFact): Promise<readonly Step[]> {
  const way: Step[] = [];
  let link: TidyFact | undefined = fact;
  while (link?.into !== undefined && way.length < MAX_CHAIN) {
    const id = numberOf(link.into as never);
    if (way.some(step => step.id === id)) break;
    way.push({ id, since: link.at });
    const further = await tidyFactOf(ctx, id);
    link = further?.kind === 'joined' && further.what === 'item' ? further : undefined;
  }
  return way;
}

/** The quiet line a ferret reads when its item opened again. */
const OPENED = (item: string, other: string): string =>
  `${item} is open again, on your own agenda: it was joined into ${other} of another ferret, and every ferret keeps its own questions. Everything written on it is still there, and it asks the owner as before.`;
const UNTIED = (item: string, other: string): string =>
  `${item} is no longer tied to ${other} of another ferret: it stands on its own again, on the topic it came from.`;

/** What the pass does with one item. */
type Done = 'opened' | 'handed' | 'stays' | 'later' | 'waits';

/**
 * Whether an act is the owner's stop window of a ferret clearing what it had open (`agenda.stopped:<id>`, the request id the Agenda plugin gives it): nobody judged the
 * question, so it is no answer. Clear all (`agenda.clear:<id>`) and the owner's own Not needed carry other request ids and count.
 */
const withStopWindow = (act: ActDb): boolean =>
  act.answer_id === requestAnswerId(act.by, `agenda.stopped:${idText(act.ask_id)}`);

/** What the owner asked back or added to: it settles nothing. Any other act of theirs (an answer, Not needed, Clear all) does. */
const asksBack = (act: ActDb): boolean => act.effect === 'needs-info';

/**
 * The first act of the owner on the chain that counts, or `undefined`. `settling`: only an act that answers or puts away; else an asking back counts too (it is told,
 * and the question goes on).
 */
async function ownersWord(
  ctx: TopicsContext,
  way: readonly Step[],
  after: number,
  settling: boolean,
): Promise<ActDb | undefined> {
  const ids = way.map(step => step.id);
  if (ids.length === 0) return undefined;
  const acts = await ctx.deps.store.rows<ActDb>({
    sql: `SELECT seq, answer_id, ask_id, by, effect, answer_json, at FROM ask_acts
           WHERE ask_id IN (${ids.map(() => '?').join(', ')}) AND seq > ? ORDER BY seq LIMIT ${String(ACTS_MOST)}`,
    params: [...ids, after],
  });
  // What was said further along the chain before the question came there was not said to it.
  return acts.find(
    each =>
      isOwner(each.by) &&
      !withStopWindow(each) &&
      (!settling || !asksBack(each)) &&
      way.some(step => step.id === each.ask_id && each.at >= step.since),
  );
}

/** Looks at one joined item and does what is due. Two that look at once: one commits, the other finds it done. */
async function settleJoined(ctx: TopicsContext, id: number, force: boolean, late: boolean): Promise<Done> {
  const { store, asks } = ctx.deps;
  return await committed<Done>(ctx, 'reopen-joined', async () => {
    const nothing = (result: Done) => ({ statements: [], touched: [], result });
    const fact = await tidyFactOf(ctx, id);
    if (fact?.kind !== 'joined' || fact.what !== 'item' || fact.into === undefined || fact.moved === undefined)
      return nothing('stays');
    const from = await sideOf(ctx, id);
    const ferret = ferretOf(from.row);
    // The owner's own join, an item of nobody's and one that is not closed by a join stay as they are.
    if (ferret === undefined || fact.by === 'owner' || from.row.state !== 'archived') return nothing('stays');
    const stands = standsOf(fact);
    const way = await wayFrom(ctx, fact);
    const direct = way[0];
    const endStep = way.at(-1);
    if (direct === undefined || endStep === undefined) return nothing('stays');
    const into = await store.ask(direct.id);
    const intoFerret = into === undefined ? undefined : ferretOf(into);
    // A join inside one ferret stays; so does one into the owner's item, and one between a lead and its helpers unless the question STOOD with the other's.
    // The other item is gone (deleted): nothing keeps the question there, it opens.
    // What cannot be read now (a record of a ferret that is not there yet, or deleted) is no answer: nothing is written, and it is looked at again.
    if (into !== undefined) {
      if (intoFerret === undefined || intoFerret === ferret) return nothing('stays');
      // The ferret of the other item that is still unknown after the first hour of the daemon is gone for good: the question does not wait for it.
      if (!(await known(ctx, [ferret])) || (!late && !(await known(ctx, [intoFerret])))) return nothing('waits');
      // What a lead joined of its helpers' stays; a question of the lead's own that STOOD with a helper's is looked at as any that stood (it is told, and it opens).
      if (stands === undefined && (await madeByLead(ctx, fact.by, ferret, intoFerret))) return nothing('stays');
      if (stands === undefined && (await related(ctx, ferret, intoFerret))) return nothing('stays');
      // The one that is later in a chain waits for the one it was joined into: that one opens first.
      const further = await tidyFactOf(ctx, direct.id);
      if (further?.kind === 'joined' && further.what === 'item' && further.by !== 'owner') {
        const furtherInto = further.into === undefined ? undefined : await store.ask(numberOf(further.into as never));
        const furtherFerret = furtherInto === undefined ? undefined : ferretOf(furtherInto);
        if (!force && furtherFerret !== undefined && furtherFerret !== intoFerret) return nothing('later');
      }
    }
    if (into === undefined && !(await known(ctx, [ferret]))) return nothing('waits');
    const end = await store.ask(endStep.id);
    const endObject = end === undefined ? undefined : await store.one<ObjectDb>(planObject(end.id));
    // An answer is being applied on the end of the chain: looked at again when it stands.
    if (typeof endObject?.answering === 'string') return nothing('waits');
    // Answered or put away there by the owner: it stays closed. What the owner's stop window of the end's ferret cleared with it is no word (`withStopWindow`).
    if (stands?.done === true) return nothing('stays');
    const word = await ownersWord(ctx, way, stands?.heard ?? 0, stands === undefined);
    if (word !== undefined) {
      const endFerret = end === undefined ? undefined : ferretOf(end);
      // An answer that gives a right (the end became a Request, or a yes hangs on it) is told to nobody else, and it does not count, whether the question stood
      // with it or only joined: it opens and is asked by itself.
      if (
        end !== undefined &&
        endObject !== undefined &&
        endFerret !== undefined &&
        (await givesNoRight(store, end, endObject))
      ) {
        const on = word.ask_id === end.id ? end : await store.ask(word.ask_id);
        const body =
          on === undefined ? undefined : on.id === end.id ? endObject : await store.one<ObjectDb>(planObject(on.id));
        if (on === undefined || body === undefined) return nothing('stays');
        const answer = JSON.parse(word.answer_json) as AnswerInput;
        // An answer is told with the question it was given to. One of a round that is over by now stands alone: a wrong pair is worse than none.
        const { rounds } = JSON.parse(body.body_json) as StoredAgenda;
        const over = rounds.slice(0, -1).some((_, round) => word.answer_id === agendaAnswerId(idText(on.id), round));
        const words = over
          ? deliveryText(
              `^${idText(on.id)}`,
              `the question was written anew since, read ^${idText(on.id)}`,
              answer,
              word.by,
            )
          : await asks.replyText(on, { answer }, word.by, on.title);
        const [masked = words] = (await ctx.deps.mask?.([words])) ?? [];
        // The line that tells the item's own ferret how to answer a question back is not for this one.
        const text = asksBack(word) ? withoutQuestionBackLine(masked) : masked;
        const what = word.effect === 'dismiss' ? 'put away' : asksBack(word) ? 'asked something back on' : 'answered';
        const name = (await ctx.deps.nameOf?.(endFerret).catch((): undefined => undefined)) ?? 'another ferret';
        const startsIt = stands !== undefined && stands.tells !== true && word.effect !== 'dismiss' && !asksBack(word);
        const how = stands === undefined ? 'was joined into it' : 'stood with it';
        return {
          statements:
            stands === undefined
              ? handedOnce(id, fact.v, word.seq)
              : heardUpTo(id, fact.v, stands.heard, word.seq, !asksBack(word)),
          touched: [id],
          outbox: [
            {
              effectId: `reopen-heard:${idText(id)}:${String(word.seq)}`,
              kind: 'deliver',
              payload: JSON.stringify({
                ferret,
                hold: true,
                from: endFerret,
                // Only a real answer to a question that stood, and that asks something, starts a stopped ferret, as before; all else waits until it runs again.
                ...(startsIt
                  ? {
                      at: word.at,
                      wake: `${askReference(idText(id))} was answered with ${askReference(idText(on.id))}, which it stood with. What was said comes as a message of ${name}; to read it now: fy topic agenda show ${idText(on.id)}`,
                    }
                  : {}),
                text: `The owner ${what} ${askReference(idText(on.id))}, and your ${askReference(idText(id))} ${how}. This is told to you, and nothing is asked twice.\n\n${text}`,
              }),
            },
          ],
          result: 'handed',
        };
      }
    }
    // It must still ask something of a ferret that can answer: one that ended for good keeps it joined, a notice stays closed.
    const moved = fact.moved as {
      readonly tab?: Parameters<typeof withoutTab>[2];
      readonly was: 'open' | 'answered' | 'dismissed' | 'archived';
      readonly closedAt: string | null;
      readonly reason: string | null;
    };
    if (moved.was !== 'open' || stands?.tells === true) return nothing('stays');
    const last = from.stored.rounds.at(-1);
    if (last === undefined || !asksTheOwner(last.action, from.stored.page)) return nothing('stays');
    if (await ended(ctx, ferret)) return nothing('stays');
    // Its ferret asked the same again meanwhile: the owner has it once.
    if (await askedAgain(ctx, from.row, ferret)) return nothing('stays');
    // It must be in sight: an open item on a topic nobody sees is read by nobody.
    const own = from.object.topic_id;
    const sight = own === null ? undefined : await topicInSight(ctx, own);
    if (own !== null && sight === undefined) return nothing('stays');
    const there = into !== undefined && into.state === 'open' ? await sideOf(ctx, into.id) : undefined;
    // An answer is being applied: looked at again when it stands.
    if (typeof there?.object.answering === 'string') return nothing('waits');
    const keys = itemKeysOf(await store.one(planItemKeys(direct.id)));
    // A Request, or an item a yes hangs on, is not written again (its words are what the yes is given to): it keeps its tab and its version.
    const off =
      there === undefined || !(await givesNoRight(store, there.row, there.object))
        ? undefined
        : withoutTab(from, there, moved.tab).write;
    return {
      statements: [
        holds(from),
        ...(into === undefined
          ? []
          : [
              {
                sql: 'UPDATE asks SET version = version WHERE id = ? AND version = ?',
                params: [into.id, into.version],
                expectChanges: 1,
              },
            ]),
        // The fact ends with the version; the key goes too, so the row reads as it did before the join, and an Undo that comes after is refused.
        {
          sql: `UPDATE ask_versions SET content_json = json_remove(content_json, '$.tidy')
                WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
          params: [id, id],
          expectChanges: 1,
        },
        {
          sql: `UPDATE asks SET state = ?, closed_at = ?, close_reason = ?, version = version + 1
                WHERE id = ? AND kind = 'agenda' AND version = ? AND state = 'archived'`,
          params: [moved.was, moved.closedAt, moved.reason, id, from.row.version],
          expectChanges: 1,
        },
        markJoined(id, null),
        // Its topic was put away while its only question stood with the other's: the question opens it again (never one the owner closed).
        ...(own === null || sight === undefined || sight.topic === own ? [] : [moveTopic(id, own, sight.topic)]),
        ...(sight?.wake === true ? [wakeOf(sight.topic, ctx.deps.clock.now())] : []),
        ...(there === undefined || off === undefined
          ? []
          : rewriteObject({
              id: there.row.id,
              version: there.row.version,
              write: off,
              reopen: false,
              at: ctx.deps.clock.now(),
              by: 'asks',
              rests: true,
            })),
        ...(into === undefined
          ? []
          : [
              writeItemKey(
                direct.id,
                'joinedFrom',
                keys.joinedFrom.filter(each => each !== id),
              ),
            ]),
      ],
      touched: off === undefined || there === undefined ? [id] : [id, there.row.id],
      outbox: [
        {
          effectId: `reopened:${idText(id)}:${fact.at}`,
          kind: 'deliver',
          payload: JSON.stringify({
            ferret,
            hold: true,
            text: OPENED(askReference(idText(id)), askReference(idText(direct.id))),
          }),
        },
      ],
      result: 'opened',
    };
  });
}

/** A join that did not stand and was answered at its end: handed over once, and its fact says so, so it is never handed again and no pass reads it again. */
const handedOnce = (id: number, v: number, seq: number): Statement[] => [
  {
    sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands', json(?))
          WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?) AND json_extract(content_json, '$.tidy.stands') IS NULL
            AND EXISTS (SELECT 1 FROM asks WHERE id = ? AND version = ? AND state = 'archived')`,
    params: [JSON.stringify({ heard: seq, done: true }), id, id, id, v],
    expectChanges: 1,
  },
];

/** Opens a topic again that was put away, and changes nothing when it is open or the owner closed it. */
const wakeOf = (topic: number, at: string): Statement => {
  const { expectChanges: _every, ...wake } = wakeTopic(topic, at);
  return wake;
};

/**
 * Whether an answer on an item gives no right, by the one rule for what may be answered in a chat: no Request, no question of the program, none a yes
 * hangs on.
 */
const givesNoRight = async (store: TopicsContext['deps']['store'], row: AskDb, object: ObjectDb): Promise<boolean> =>
  row.kind === 'agenda' &&
  answeredInChat({
    raisedBy: row.raised_by,
    raiser: row.raiser,
    raiseKey: row.raise_key,
    request: object.request_json ?? undefined,
    acts: (await store.one<{ n: number }>(planOpenActs(row.id)))?.n ?? 0,
  });

/** Moves the number of a standing question on to this act, once: it names the number it read, so of two that write it one is decided anew. */
const heardUpTo = (id: number, v: number, heard: number, seq: number, done: boolean): Statement[] => [
  {
    sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands.heard', max(?, ?)${
      done ? ", '$.tidy.stands.done', json('true')" : ''
    })
          WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?) AND json_extract(content_json, '$.tidy.stands.heard') = ?
            AND json_extract(content_json, '$.tidy.stands.done') IS NULL
            AND EXISTS (SELECT 1 FROM asks WHERE id = ? AND version = ? AND state = 'archived')`,
    params: [heard, seq, id, id, heard, id, v],
    expectChanges: 1,
  },
  ...(done
    ? [
        {
          sql: "UPDATE ask_objects SET verify_pending = replace(verify_pending, '+stands', '') WHERE ask_id = ?",
          params: [id],
          expectChanges: 1,
        },
      ]
    : []),
];

/** Unties one item that is only tied to another ferret's: the keys come off both, and it goes back to the topic it came from. */
async function untie(ctx: TopicsContext, id: number, late: boolean): Promise<Done> {
  const { store } = ctx.deps;
  return await committed<Done>(ctx, 'untie-item', async () => {
    const nothing = (result: Done) => ({ statements: [], touched: [], result });
    const keys = itemKeysOf(await store.one(planItemKeys(id)));
    const beside: Beside | undefined = keys.beside;
    if (beside === undefined) return nothing('stays');
    const from = await sideOf(ctx, id);
    const ferret = ferretOf(from.row);
    if (ferret === undefined || beside.by === 'owner') return nothing('stays');
    // The item it was tied to was deleted: nothing is tied to it any more.
    const intoRow = await store.ask(beside.into);
    const into = intoRow === undefined ? undefined : await sideOf(ctx, beside.into);
    const intoFerret = into === undefined ? undefined : ferretOf(into.row);
    if (into !== undefined) {
      if (intoFerret === undefined || ferret === intoFerret) return nothing('stays');
      if (!(await known(ctx, [ferret])) || (!late && !(await known(ctx, [intoFerret])))) return nothing('waits');
      if (await madeByLead(ctx, beside.by, ferret, intoFerret)) return nothing('stays');
      if (await related(ctx, ferret, intoFerret)) return nothing('stays');
    } else if (!(await known(ctx, [ferret]))) return nothing('waits');
    const intoKeys = into === undefined ? undefined : itemKeysOf(await store.one(planItemKeys(into.row.id)));
    const sight = beside.topic === undefined ? undefined : await topicInSight(ctx, beside.topic.was);
    const back = beside.topic !== undefined && from.object.topic_id === beside.topic.set && sight !== undefined;
    return {
      statements: [
        holds(from),
        ...(into === undefined ? [] : [holds(into)]),
        writeItemKey(id, 'beside', undefined),
        ...(into === undefined || intoKeys === undefined
          ? []
          : [
              writeItemKey(
                into.row.id,
                'besideFrom',
                intoKeys.besideFrom.filter(each => each !== id),
              ),
            ]),
        ...(back && beside.topic !== undefined && sight !== undefined
          ? [moveTopic(id, beside.topic.set, sight.topic)]
          : []),
        ...(back && sight?.wake === true ? [wakeOf(sight.topic, ctx.deps.clock.now())] : []),
      ],
      touched: into === undefined ? [id] : [id, into.row.id],
      outbox: [
        {
          effectId: `untied:${idText(id)}:${beside.at}`,
          kind: 'deliver',
          payload: JSON.stringify({
            ferret,
            hold: true,
            text: UNTIED(askReference(idText(id)), askReference(idText(beside.into))),
          }),
        },
      ],
      result: 'opened',
    };
  });
}

/**
 * One pass: what is due, one after the other, oldest first; it answers how many items it opened or settled. An item that cannot be read never holds the
 * others up. A chain opens from its end: what had to wait for the one in front of it is looked at again in the next round.
 */
export async function reopenPass(
  ctx: TopicsContext,
  warn: (message: string) => void = () => undefined,
  most = PAGE,
  /** The daemon's: once a whole look finds nothing opened, handed, later or waiting, it is `quiet` and the pass rests until the daemon starts again. */
  rest?: { quiet: boolean; startedAt?: number },
): Promise<number> {
  if (rest?.quiet === true) return 0;
  const now = Date.parse(ctx.deps.clock.now());
  if (rest !== undefined) rest.startedAt ??= now;
  const late = rest !== undefined && now - (rest.startedAt ?? now) >= HOUR_MS;
  let changed = 0;
  let unsettled = false;
  const failed = (what: string, id: number, error: unknown): void =>
    warn(`asks: ${what} ${idText(id)} could not be looked at: ${String(error)}`);
  /** One look over the marked items; the ones that had to wait for the one in front of them are answered back. */
  const look = async (force: boolean): Promise<{ readonly opened: boolean; readonly later: boolean }> => {
    let opened = false;
    let later = false;
    for (let after = 0; changed < most; ) {
      const due = await ctx.deps.store.rows<{ id: number }>(planJoinedMarks(after, PAGE));
      for (const { id } of due) {
        if (changed >= most) break;
        try {
          const done = await settleJoined(ctx, id, force, late);
          if (done === 'opened' || done === 'handed') changed += 1;
          if (done === 'opened' || done === 'handed') opened = true;
          if (done === 'later') later = true;
          if (done === 'waits') unsettled = true;
        } catch (error) {
          unsettled = true;
          failed('the joined item', id, error);
        }
      }
      if (due.length < PAGE) break;
      after = (due.at(-1) as { id: number }).id;
    }
    return { opened, later };
  };
  // A chain opens from its end: what waited for the one in front of it is looked at again; what still waits after that is not held up by it.
  for (let round = 0; round < ROUNDS && changed < most; round += 1) {
    const { opened, later } = await look(false);
    if (!opened) {
      if (later) await look(true);
      break;
    }
  }
  for (let after = 0; changed < most; ) {
    const tied = await ctx.deps.store.rows<{ id: number }>(planTied(after, PAGE));
    for (const { id } of tied) {
      if (changed >= most) break;
      try {
        const done = await untie(ctx, id, late);
        if (done === 'opened') changed += 1;
        if (done === 'waits') unsettled = true;
      } catch (error) {
        unsettled = true;
        failed('the tied item', id, error);
      }
    }
    if (tied.length < PAGE) break;
    after = (tied.at(-1) as { id: number }).id;
  }
  // A look that opened nothing, waited for nothing and failed on nothing has seen it all: there is nothing more to do until the next start.
  // What cannot be read (a ferret that is deleted never answers) is waited for the first hour of the daemon, and no longer.
  if (rest !== undefined && changed === 0 && (!unsettled || late)) rest.quiet = true;
  return changed;
}
