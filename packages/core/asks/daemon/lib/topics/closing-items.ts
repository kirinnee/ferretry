/**
 * A LEAD CLOSES AN ITEM OF A FERRET BELOW IT (the owner, 2026-12-29: "close agendas"), and takes the close back. It is written the way the join of
 * items is: the item goes to `archived` (the word every build reads) with `closed_at`, `withdrawn` and the version one higher, and ONE fact of the key
 * `tidy` (kind `closed`, what `item`) beside it, in ONE commit. A close with nobody named is what must never happen, so neither write stands alone.
 *
 *  - WHO: the one rule of the join (`mayJoin`): the ferret itself, a lead above it, and, when it is gone (ended, or stopped for 72 hours), any lead of
 *    the same project. A helper never.
 *  - WHAT STAYS: a Request, a question of the program, anything a question of the owner stands on or that waits on it. Of a gone ferret an open question
 *    of its own stays too (`OPEN_QUESTION_SQL`, guarded in the commit); a lead ABOVE may close it, with its why. An answer its living ferret still has to
 *    act on stays.
 *  - THE LINE: the lead's name and why stand on the item as the line the owner's page shows beside "withdrawn"; the ferret is told once, quietly.
 *  - UNDO: the same address as the join's. It opens the item as it was, unless something was written on it since.
 */
import {
  AskForbiddenError,
  AskRefusedError,
  type AskRef,
  type ItemUnjoinResult,
  topicReference,
} from '../../../contract/v2/index.ts';
import { planOpenActs } from '../hung/statements.ts';
import { idText } from '../store/rows.ts';
import { insertMessage } from '../store/statements.ts';
import type { TopicsContext } from './context.ts';
import {
  committed,
  holds,
  leadOf,
  markJoined,
  type Moved,
  mayJoin,
  refOf,
  isRequest,
  settled,
  sideOf,
  tellLeads,
  unjoinItem,
} from './joining-items.ts';
import { standingOn } from './standing-items.ts';
import { OPEN_QUESTION_SQL, standing } from './other-questions.ts';
import { numberOf } from './service-parts.ts';
import { tidyFact, tidyFactOf, writeTidy } from './tidy.ts';

/** What a close answers: whether this call closed it, what to tell the one who did, and until when Undo is there. */
interface ItemClosed {
  readonly closed: boolean;
  readonly item: string;
  readonly notes: readonly string[];
  readonly undoUntil: string;
}

/** What a commit hands on: the quiet line to the ferret, said after it landed. */
interface Told {
  readonly tell?: () => Promise<void>;
}

/** What the close keeps for its Undo: the join's own record of how it stood, and how many lines it held once the close's own was written. */
type Kept = Moved & { readonly lines: number; readonly stood?: readonly number[] };

const refused = (text: string): AskRefusedError => new AskRefusedError(text, 'invalid');

/** Whether the owner said something back (a question, a line) after the last real answer, and its ferret has not answered since. */
async function askedBack(ctx: TopicsContext, id: number): Promise<boolean> {
  const found = await ctx.deps.store.one<{ n: number }>({
    sql: `SELECT count(*) AS n FROM ask_acts
           WHERE ask_id = ?1 AND effect IN ('needs-info', 'clarify') AND (by = 'host' OR by LIKE 'device:%')
             AND seq > coalesce((SELECT max(seq) FROM ask_acts WHERE ask_id = ?1 AND effect NOT IN ('needs-info', 'clarify')), 0)`,
    params: [id],
  });
  return (found?.n ?? 0) > 0;
}

/**
 * Whether the owner wrote a line on the item after ITS FERRET last wrote it: words nobody has read back to them. The time is the newest version the
 * ferret itself wrote, or its own line to them (`fy agenda reply`): a join writes the item it goes into anew too (by the one who joined), and
 * that is no answer.
 */
async function wroteLine(ctx: TopicsContext, id: number): Promise<boolean> {
  const found = await ctx.deps.store.one<{ n: number }>({
    sql: `SELECT count(*) AS n FROM ask_messages m
           WHERE m.ask_id = ?1 AND (m.who = 'host' OR m.who LIKE 'device:%')
             AND m.at > max(
               coalesce((SELECT max(v.at) FROM ask_versions v
                          WHERE v.ask_id = ?1 AND json_extract(v.content_json, '$.by') = (SELECT a.from_ferret FROM asks a WHERE a.id = ?1)), ''),
               coalesce((SELECT max(f.at) FROM ask_messages f
                          WHERE f.ask_id = ?1 AND f.who = (SELECT a.from_ferret FROM asks a WHERE a.id = ?1)), ''))`,
    params: [id],
  });
  return (found?.n ?? 0) > 0;
}

/** Closes the item `ref` for `by`; a ferret says why. Nothing is changed when it is closed already (by the owner too): that is no error. */
export async function closeItem(
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  input: { readonly why?: string },
): Promise<ItemClosed> {
  const id = numberOf(ref);
  await settled(ctx, id);
  const { tell, ...result } = await committed<ItemClosed & Told>(ctx, 'close-item', async () => {
    const side = await sideOf(ctx, id);
    const { row } = side;
    const item = refOf(id);
    const ferret = await mayJoin(ctx, by, row);
    if (row.state !== 'open' && row.state !== 'answered')
      return {
        statements: [],
        touched: [],
        result: { closed: false, item: idText(id), notes: [`${item} is closed already`], undoUntil: '' },
      };
    const why = input.why === undefined || input.why.trim() === '' ? undefined : input.why.trim();
    if (ferret !== undefined && why === undefined)
      throw refused(`say why: closing ${item} takes --note "<why>", the ferret and the owner read it`);
    if (isRequest(side) || row.raised_by === 'daemon')
      throw refused(
        `${item} is ${isRequest(side) ? 'a Request' : 'a question of the program'}: only the owner closes it`,
      );
    if (((await ctx.deps.store.one<{ n: number }>(planOpenActs(id)))?.n ?? 0) > 0)
      throw refused(`a question that waits for the owner stands on ${item}: only the owner closes it`);
    const lead = leadOf(row);
    const above = ferret !== undefined && lead !== undefined && (await ctx.deps.isLeadOf?.(ferret, lead)) === true;
    const stranger = ferret !== undefined && lead !== ferret && !above;
    // What its ferret can still act on stays: an answer it has not finished, and what the owner asked back (it is the ferret's turn, and the owner's
    // words are on no list of theirs once the item is closed).
    const canAct = lead !== undefined && ['living', 'stopped'].includes((await standing(ctx, lead)).state);
    if (row.state === 'answered' && canAct)
      throw refused(`${item} is answered and its ferret still has to act on it: it stays until the ferret is done`);
    if (
      row.state === 'open' &&
      canAct &&
      ((row.waiting === 'ferret' && (await askedBack(ctx, id))) || (await wroteLine(ctx, id)))
    )
      throw refused(`the owner said something on ${item}: it stays until its ferret has answered`);
    const asking =
      row.state === 'open' &&
      (await ctx.deps.store.one({
        sql: `SELECT 1 AS n FROM asks a JOIN ask_objects o ON o.ask_id = a.id WHERE a.id = ? AND ${OPEN_QUESTION_SQL}`,
        params: [id],
      })) !== undefined;
    if (stranger && asking)
      throw new AskForbiddenError(
        `${item} still asks the owner something: only the lead above it or the owner closes it. Join it into another item to put it away`,
      );
    const at = ctx.deps.clock.now();
    const byName = ferret === undefined ? 'the owner' : ((await ctx.deps.nameOf?.(ferret)) ?? 'a ferret');
    // The questions of other ferrets that stand with it: the pass opens them again, and the Undo says so.
    const stood = (await standingOn(ctx.deps.store, id)).map(each => each.id);
    const kept: Kept = {
      ...(stood.length === 0 ? {} : { stood }),
      was: row.state as Moved['was'],
      closedAt: row.closed_at,
      reason: row.close_reason,
      lines: side.lines + (why === undefined ? 0 : 1),
    };
    const fact = tidyFact({
      kind: 'closed',
      what: 'item',
      by: ferret ?? 'owner',
      byName,
      ...(why === undefined ? {} : { why }),
      at,
      v: row.version + 1,
      moved: kept,
    });
    return {
      statements: [
        holds(side, true),
        // The guard of a stranger, in the same commit: an open question of the ferret that was put on it since stands.
        ...(stranger
          ? [
              {
                sql: `UPDATE asks SET version = version WHERE id = ? AND NOT EXISTS (SELECT 1 FROM asks a JOIN ask_objects o ON o.ask_id = a.id WHERE a.id = asks.id AND ${OPEN_QUESTION_SQL})`,
                params: [id],
                expectChanges: 1,
              },
            ]
          : []),
        writeTidy(id, fact),
        ...(why === undefined ? [] : [insertMessage(id, by, `${byName} closed it: ${why}`, at)]),
        {
          // An answered item ended when the owner answered: that time and word stay.
          sql: `UPDATE asks SET state = 'archived'${row.state === 'open' ? ", closed_at = ?, close_reason = 'withdrawn'" : ''}, version = version + 1
                WHERE id = ? AND kind = 'agenda' AND version = ?`,
          params: [...(row.state === 'open' ? [at] : []), id, row.version],
          expectChanges: 1,
        },
        markJoined(id, `joined:${at}`),
      ],
      touched: [id],
      result: {
        closed: true,
        item: idText(id),
        notes: [`take it back with: fy agenda merge --undo ${idText(id)} (until ${fact.until.slice(0, 10)})`],
        undoUntil: fact.until,
        tell: async () =>
          await tellLeads(
            ctx,
            ferret,
            [row],
            `item-closed:${String(id)}:${at}`,
            () =>
              `${item} was closed by ${byName}${why === undefined ? '' : `: ${why}`}. The owner did not dismiss it.`,
          ),
      },
    };
  });
  await tell?.();
  return result;
}

/** What `unmerge` takes back: the close of an item, or the join of one. */
export async function takeBack(ctx: TopicsContext, by: string, ref: AskRef): Promise<ItemUnjoinResult> {
  const id = numberOf(ref);
  const fact = await tidyFactOf(ctx, id);
  if (fact?.kind !== 'closed' || fact.what !== 'item') return await unjoinItem(ctx, by, ref);
  await settled(ctx, id);
  const { tell, ...result } = await committed<ItemUnjoinResult & Told>(ctx, 'reopen-item', async () => {
    const side = await sideOf(ctx, id);
    const { row } = side;
    const item = refOf(id);
    const ferret = await mayJoin(ctx, by, row);
    const now = ctx.deps.clock.now();
    const closed = await tidyFactOf(ctx, id);
    if (closed?.kind !== 'closed' || closed.until <= now)
      throw refused(`there is no close of ${item} to take back: it was not closed so, or the 30 days have passed`);
    if (ferret !== undefined && closed.by === 'owner')
      throw new AskForbiddenError(`the close of ${item} was made by the owner: only the owner takes it back`);
    // The ferret whose item it is does not take its lead's close back by itself: the two would go to and fro.
    if (ferret !== undefined && ferret === row.from_ferret && closed.by !== ferret)
      throw new AskForbiddenError(
        `${item} was closed by ${closed.byName}: only ${closed.byName}, a lead above or the owner takes it back`,
      );
    // An open item on a closed topic is seen by nobody.
    const topic = side.object.topic_id === null ? undefined : await ctx.deps.store.ask(side.object.topic_id);
    if (topic !== undefined && topic.kind === 'topic' && topic.state !== 'open')
      throw refused(
        `the topic ${topicReference(idText(topic.id))} of ${item} is closed: open it again first, then take the close back`,
      );
    const kept = closed.moved as Kept;
    if (side.lines !== kept.lines)
      throw refused(`something was written on ${item} after it was closed: read it again, it stays closed`);
    if (
      row.raise_key !== null &&
      (await ctx.deps.store.one({
        sql: "SELECT 1 AS n FROM asks WHERE id <> ? AND from_ferret IS ? AND raise_key = ? AND state = 'open' LIMIT 1",
        params: [id, row.from_ferret, row.raise_key],
      })) !== undefined
    )
      throw refused(`its ferret asked the same again: ${item} stays closed`);
    const open: string[] = [];
    for (const other of kept.stood ?? []) {
      const found = await ctx.deps.store.ask(other);
      if (found?.state === 'open')
        open.push(
          `${refOf(other)} is open too: join it again with fy agenda merge ${idText(other)} --into ${idText(id)} --same`,
        );
    }
    return {
      statements: [
        holds(side),
        {
          sql: `UPDATE ask_versions SET content_json = json_remove(content_json, '$.tidy')
                WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
          params: [id, id],
          expectChanges: 1,
        },
        {
          sql: `UPDATE asks SET state = ?, closed_at = ?, close_reason = ?, version = version + 1
                WHERE id = ? AND kind = 'agenda' AND version = ? AND state = 'archived'`,
          params: [kept.was, kept.closedAt, kept.reason, id, row.version],
          expectChanges: 1,
        },
        markJoined(id, null),
      ],
      touched: [id],
      result: {
        undone: true,
        item: idText(id),
        from: idText(id),
        notes: open,
        tell: async () =>
          await tellLeads(
            ctx,
            ferret,
            [row],
            `item-reopened:${String(id)}:${now}`,
            () => `${item} is open again: the close by ${closed.byName} was taken back.`,
          ),
      },
    };
  });
  await tell?.();
  return result;
}
