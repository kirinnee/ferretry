/**
 * THE PASS THAT OPENS WHAT IS JOINED ALREADY BETWEEN FERRETS (the owner, 2026-12-30: "agendas are ferret based, and dedup WITHIN the ferret"). An item belongs
 * to its ferret: an older build joined questions of different ferrets into one, and this pass gives each its own ferret back, once, by itself, at the start
 * and every half minute. It reads only what is there (the `tidy` fact of a closed item, its mark `joined:<instant>`, the keys of an item that stayed open),
 * no table and no column, and it asks no door: an item is closed by many.
 *
 *  - A JOINED ITEM OPENS when its ferret lives or is only stopped (it can be started again), the join is no other ferret's above or below it (a lead and its
 *    helpers keep what they joined) and it still asked the owner something. A plain notice, and an item that was answered or put away before, stay closed. A
 *    ferret that ended for good keeps it joined: only the owner's Undo opens it. A join the owner made stays. Its words, answers and files were never
 *    taken from it, so they are all there; the tab it gave the other item comes off while that is still as the join left it.
 *  - WHAT THE OWNER SAID ON THE END OF THE CHAIN counts, and the end is read, never the item in between: an answer, or "Not needed" by the owner (a person's
 *    act in \`ask_acts\`, by \`host\` or a device), keeps the item closed with the answer to be read. A question that STOOD with the other (\`stands\`) is told that
 *    answer by the pass if it did not hear it yet, once (\`heard\` is the number of the newest act it heard of, so it is never told twice). The other
 *    put away by a ferret, a lead, the window of a stopped ferret or the program opens it.
 *  - A CHAIN opens from its end backwards: A into B into C opens B first, then A; each at its own ferret.
 *  - ITEMS ONLY TIED (an open item that names another of another ferret, and the topic it was moved to) are untied, each back on its own topic.
 *  - Twice is the same as once, a daemon that ended in the middle finds the rest, and each pass opens at most \`most\` items. The ferret is told in ONE quiet
 *    line, held (it starts nobody); nothing new sounds for the owner.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import { type AnswerInput, askReference, isOwner } from '../../../contract/v2/index.ts';
import type { Plan } from '../store/queries.ts';
import { type AskDb, idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import { committed, holds, markJoined, sideOf, withoutTab } from './joining-items.ts';
import { type Beside, itemKeysOf, planItemKeys, writeItemKey } from './item-keys.ts';
import { asksTheOwner } from './new-need.ts';
import { numberOf } from './service-parts.ts';
import { rewriteObject } from './statements.ts';
import { type TidyFact, tidyFactOf } from './tidy.ts';

/** The most items one read of the pass gives. */
const PAGE = 100;
/** The longest chain that is followed, as for every join. */
const MAX_CHAIN = 16;
/** How many rounds a pass makes over a chain: one for each link that has to open before the one in front of it. */
const ROUNDS = 4;
/** The most acts one look reads. */
const ACTS_MOST = 200;

/** The closed items that carry a mark of a join, after `after`: the pass looks at them one after the other. */
const planJoinedMarks = (after: number, limit: number): Plan => ({
  sql: `SELECT m.ask_id AS id FROM ask_objects m INDEXED BY ask_objects_verify
         WHERE m.verify_pending LIKE 'joined:%' AND m.ask_id > ? ORDER BY m.ask_id LIMIT ?`,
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

/** Whether a ferret does not run: stopped, or ended. What the owner clears of a ferret they stopped is the stop window's, not a word of theirs. */
const notRunning = async (ctx: TopicsContext, ferret: string): Promise<boolean> => {
  const facts = await ctx.deps.ferretFacts?.(ferret);
  return facts?.ended === true || facts?.stoppedAt !== undefined;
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

/** The owner's act that settles the end of the chain, or `undefined`: nothing of theirs is there. */
async function ownersWord(ctx: TopicsContext, way: readonly Step[], after: number): Promise<ActDb | undefined> {
  const ids = way.map(step => step.id);
  if (ids.length === 0) return undefined;
  const acts = await ctx.deps.store.rows<ActDb>({
    sql: `SELECT seq, answer_id, ask_id, by, effect, answer_json, at FROM ask_acts
           WHERE ask_id IN (${ids.map(() => '?').join(', ')}) AND seq > ? ORDER BY seq LIMIT ${String(ACTS_MOST)}`,
    params: [...ids, after],
  });
  // What was said further along the chain before the question came there was not said to it.
  return acts.find(each => isOwner(each.by) && way.some(step => step.id === each.ask_id && each.at >= step.since));
}

/** Looks at one joined item and does what is due. Two that look at once: one commits, the other finds it done. */
async function settleJoined(ctx: TopicsContext, id: number, force: boolean): Promise<Done> {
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
    // A join inside one ferret stays. So does one between a lead and its helpers, unless the question STOOD with the other's: that code is gone.
    if (intoFerret === undefined || intoFerret === ferret) return nothing('stays');
    if (stands === undefined && (await related(ctx, ferret, intoFerret))) return nothing('stays');
    // The one that is later in a chain waits for the one it was joined into: that one opens first.
    const further = await tidyFactOf(ctx, direct.id);
    if (further?.kind === 'joined' && further.what === 'item' && further.by !== 'owner') {
      const furtherInto = further.into === undefined ? undefined : await store.ask(numberOf(further.into as never));
      const furtherFerret = furtherInto === undefined ? undefined : ferretOf(furtherInto);
      if (!force && furtherFerret !== undefined && furtherFerret !== intoFerret) return nothing('later');
    }
    const end = await store.ask(endStep.id);
    // What the owner said on the end: handed to the ferret whose question stood there, once, and the item stays closed with the answer to be read.
    // Answered or put away there and heard: it stays closed. (A stopped ferret's items cleared together with it are no word: `heard` moved past them, or, with no `stands`, the end's ferret does not run.)
    if (stands?.done === true) return nothing('stays');
    let word = await ownersWord(ctx, way, stands?.heard ?? 0);
    const endFerret = end === undefined ? undefined : ferretOf(end);
    if (
      word?.effect === 'dismiss' &&
      stands === undefined &&
      endFerret !== undefined &&
      (await notRunning(ctx, endFerret))
    )
      word = undefined;
    if (word !== undefined || end?.state === 'answered') {
      if (stands !== undefined && stands.done !== true && word !== undefined && end !== undefined) {
        const on = word.ask_id === end.id ? end : await store.ask(word.ask_id);
        if (on === undefined) return nothing('stays');
        const answer = JSON.parse(word.answer_json) as AnswerInput;
        const words = await asks.replyText(on, { answer }, word.by, on.title);
        const [text = words] = (await ctx.deps.mask?.([words])) ?? [];
        const what =
          word.effect === 'dismiss'
            ? 'put away'
            : word.effect === 'needs-info'
              ? 'asked something back on'
              : 'answered';
        const back = word.effect === 'needs-info';
        return {
          statements: heardUpTo(id, fact.v, stands.heard, word.seq, !back),
          touched: [id],
          outbox: [
            {
              effectId: `reopen-heard:${idText(id)}:${String(word.seq)}`,
              kind: 'deliver',
              payload: JSON.stringify({
                ferret,
                hold: true,
                from: intoFerret,
                text: `The owner ${what} ${askReference(idText(on.id))}, and your ${askReference(idText(id))} stood with it. This is told to you, and nothing is asked twice.\n\n${text}`,
              }),
            },
          ],
          result: 'handed',
        };
      }
      return nothing('stays');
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
    const there = into !== undefined && into.state === 'open' ? await sideOf(ctx, into.id) : undefined;
    // An answer is being applied: looked at again when it stands.
    if (typeof there?.object.answering === 'string') return nothing('waits');
    const keys = itemKeysOf(await store.one(planItemKeys(direct.id)));
    const off = there === undefined ? undefined : withoutTab(from, there, moved.tab).write;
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
async function untie(ctx: TopicsContext, id: number): Promise<Done> {
  const { store } = ctx.deps;
  return await committed<Done>(ctx, 'untie-item', async () => {
    const nothing = (result: Done) => ({ statements: [], touched: [], result });
    const keys = itemKeysOf(await store.one(planItemKeys(id)));
    const beside: Beside | undefined = keys.beside;
    if (beside === undefined) return nothing('stays');
    const from = await sideOf(ctx, id);
    const ferret = ferretOf(from.row);
    const into = await sideOf(ctx, beside.into);
    const intoFerret = ferretOf(into.row);
    if (ferret === undefined || intoFerret === undefined || ferret === intoFerret || beside.by === 'owner')
      return nothing('stays');
    if (await related(ctx, ferret, intoFerret)) return nothing('stays');
    const intoKeys = itemKeysOf(await store.one(planItemKeys(into.row.id)));
    const back = beside.topic !== undefined && from.object.topic_id === beside.topic.set;
    return {
      statements: [
        holds(from),
        holds(into),
        writeItemKey(id, 'beside', undefined),
        writeItemKey(
          into.row.id,
          'besideFrom',
          intoKeys.besideFrom.filter(each => each !== id),
        ),
        ...(back && beside.topic !== undefined
          ? [
              {
                sql: 'UPDATE ask_objects SET topic_id = ? WHERE ask_id = ? AND topic_id = ?',
                params: [beside.topic.was, id, beside.topic.set],
                expectChanges: 1,
              },
            ]
          : []),
      ],
      touched: [id, into.row.id],
      outbox: [
        {
          effectId: `untied:${idText(id)}:${beside.at}`,
          kind: 'deliver',
          payload: JSON.stringify({
            ferret,
            hold: true,
            text: UNTIED(askReference(idText(id)), askReference(idText(into.row.id))),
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
): Promise<number> {
  let changed = 0;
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
          const done = await settleJoined(ctx, id, force);
          if (done === 'opened' || done === 'handed') changed += 1;
          if (done === 'opened') opened = true;
          if (done === 'later') later = true;
        } catch (error) {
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
        if ((await untie(ctx, id)) === 'opened') changed += 1;
      } catch (error) {
        failed('the tied item', id, error);
      }
    }
    if (tied.length < PAGE) break;
    after = (tied.at(-1) as { id: number }).id;
  }
  return changed;
}
