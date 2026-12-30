/**
 * A QUESTION BACK DOES NOT END THE ITEM (the owner: "we can always say what we want to do instead"; "any feedback will be handed to the ferret, the
 * ferret decides"). Words that ask something (`question-words.ts`) are sent as the effect `needs-info`: the item stays OPEN and waits on its ferret
 * (`waiting: 'ferret'`, the state every sleeping result already has), the plan's button rests, and the ferret is told his words with the item.
 *
 * Nothing new is stored. His words are the act row of the answer (`ask_acts`, effect `needs-info`); the ferret's answer is a line of the item
 * (`ask_messages`) written by the door below, which also gives the turn back to him: first in what waits, once. A turn that never comes
 * is given back by the daemon with a line that says so (`giveBack`). The READ of all this is one key beside `agenda`, `asked`, read by the page.
 *
 * A stand is what happened since his last answer that was not a question back: the acts after it. His press at any time is the answer, and what the
 * ferret writes later brings nothing back, because the item is answered by then and the door refuses it.
 */
import {
  AskForbiddenError,
  AskNotFoundError,
  AskRefusedError,
  type AskRef,
  clipText,
  type PendingAsk,
  digestOf,
  etagOf,
  isOwner,
  RequestMetaSchema,
  type RequestMeta,
  requireOwnerOrRaiser,
} from '../../../contract/v2/index.ts';
import { storableText, UNSTORABLE_TEXT_MESSAGE } from '../../../contract/v2/text.ts';
import { wakeHung } from '../hung/statements.ts';
import type { Plan } from '../store/queries.ts';
import { unwrap } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { insertMessage, moveAsk } from '../store/statements.ts';
import type { TopicsContext } from './context.ts';
import { MAX_MESSAGE, mark, numberOf, reused } from './service-parts.ts';

/** What the daemon writes on an item whose ferret never answered: the item comes back to the owner with these words. `name` is how the ferret is called. */
export const NO_ANSWER_LINE = (name: string): string =>
  `No answer on the item; the last thing ${name} wrote is in the chat`;
const NO_ANSWER_LEAD = 'No answer on the item; the last thing ';
/** What the daemon writes when the ferret is stopped and never answered: it cannot, so the item comes back and says so. */
export const STOPPED_LINE = (name: string): string => `${name} is stopped and has not answered`;
const STOPPED_TAIL = ' is stopped and has not answered';

/** The most questions of one stand the read names; the rest are counted. */
const STAND_READ = 50;

interface ActDb {
  readonly seq: number;
  readonly by: string;
  readonly at: string;
  readonly answer_json: string;
}

interface MessageDb {
  readonly who: string;
  readonly text: string;
  readonly at: string;
  readonly seq: number;
}

/** The questions back of the stand an item is in: the acts after his last answer that was no question back, oldest first. */
const planStand = (id: number): Plan => ({
  sql: `SELECT seq, by, at, answer_json FROM ask_acts
        WHERE ask_id = ? AND effect = 'needs-info'
          AND seq > COALESCE((SELECT max(seq) FROM ask_acts WHERE ask_id = ? AND effect <> 'needs-info'), 0)
        ORDER BY seq LIMIT ${String(STAND_READ)}`,
  params: [id, id],
});

/** What the item's own lines say after the first question of the stand: the ferret's answers and the daemon's give-back, oldest first. */
const planLines = (id: number, since: string): Plan => ({
  sql: 'SELECT seq, who, text, at FROM ask_messages WHERE ask_id = ? AND at >= ? ORDER BY seq LIMIT 200',
  params: [id, since],
});

/** One question of the stand. */
export interface AskedWords {
  readonly words: string;
  readonly at: string;
}

/**
 * What a read of an item says of the questions back on it. Beside `agenda`, never inside it: a reader that knows no such key draws the item as it
 * always did. Absent: none stands.
 */
export interface AskedBack {
  /** The newest question, his words. */
  readonly words: string;
  readonly at: string;
  /** How many questions stand (the older ones, newest first, are `earlier`). */
  readonly count: number;
  readonly earlier?: readonly AskedWords[];
  /** The ferret's answer on the item, when it came after the newest question. */
  readonly answer?: {
    readonly by: string;
    readonly name?: string;
    readonly words: string;
    readonly at: string;
    /** The daemon gave the item back because no answer came: `words` says so, the last thing the ferret wrote is in the chat. */
    readonly lost?: true;
    /** …and the ferret is stopped: it could not answer, and he may press or start it. */
    readonly stopped?: true;
  };
}

const wordsOf = (json: string): string => {
  try {
    const { text } = JSON.parse(json) as { text?: unknown };
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
};

interface Stand {
  readonly asked: readonly (AskedWords & { readonly seq: number })[];
  readonly lines: readonly MessageDb[];
}

async function standOf(ctx: TopicsContext, id: number): Promise<Stand | undefined> {
  const acts = await ctx.deps.store.rows<ActDb>(planStand(id));
  if (acts.length === 0) return undefined;
  const asked = acts.map(act => ({ seq: act.seq, at: act.at, words: wordsOf(act.answer_json) }));
  const lines = await ctx.deps.store.rows<MessageDb>(planLines(id, (asked[0] as { at: string }).at));
  return { asked, lines };
}

/** The ferret's lines after the newest question: its answer, or the daemon's give-back. */
const answerAfter = (
  stand: Stand,
  row: AskDb,
): { by: string; words: string; at: string; lost: boolean; stopped: boolean } | undefined => {
  const newest = stand.asked.at(-1);
  if (newest === undefined) return undefined;
  const line = stand.lines.findLast(each => each.at >= newest.at && !isOwner(each.who) && each.who !== 'asks');
  if (line === undefined) return undefined;
  const stopped = line.who === 'daemon' && line.text.endsWith(STOPPED_TAIL);
  const lost = stopped || (line.who === 'daemon' && line.text.startsWith(NO_ANSWER_LEAD));
  // A line of the program that is not the give-back (a join) is not the ferret's answer.
  if (line.who === 'daemon' && !lost) return undefined;
  return {
    by: line.who === 'daemon' ? (row.from_ferret ?? row.raiser) : line.who,
    words: line.text,
    at: line.at,
    lost,
    stopped,
  };
};

/** The read key of an item: what he asked back, and what the ferret said. Nothing for an item no question back stands on. */
export async function askedOfRead(ctx: TopicsContext, row: AskDb): Promise<{ readonly asked?: AskedBack }> {
  if (row.kind !== 'agenda' || row.state !== 'open') return {};
  const stand = await standOf(ctx, row.id);
  if (stand === undefined) return {};
  const newest = stand.asked.at(-1) as AskedWords;
  const answer = answerAfter(stand, row);
  const name = answer === undefined ? undefined : await ctx.deps.nameOf?.(answer.by);
  const earlier = stand.asked
    .slice(0, -1)
    .reverse()
    .map(({ words, at }) => ({ words, at }));
  return {
    asked: {
      words: newest.words,
      at: newest.at,
      count: stand.asked.length,
      ...(earlier.length === 0 ? {} : { earlier }),
      ...(answer === undefined
        ? {}
        : {
            answer: {
              by: answer.by,
              ...(name === undefined ? {} : { name }),
              words: answer.words,
              at: answer.at,
              ...(answer.lost ? { lost: true as const } : {}),
              ...(answer.stopped ? { stopped: true as const } : {}),
            },
          }),
    },
  };
}

/** The items (of one ferret, or of every one) that wait on an answer to a question back: open, waiting on it, a question of the stand after its last line. */
const planPending = (ferret: string | undefined): Plan => ({
  sql: `SELECT a.id AS id, a.title AS title, a.from_ferret AS ferret,
          (SELECT max(c.at) FROM ask_acts c WHERE c.ask_id = a.id AND c.effect = 'needs-info'
             AND c.seq > COALESCE((SELECT max(o.seq) FROM ask_acts o WHERE o.ask_id = a.id AND o.effect <> 'needs-info'), 0)) AS asked_at
        FROM asks a
        WHERE a.kind = 'agenda' AND a.state = 'open' AND a.waiting = 'ferret' AND a.raised_by = 'agent' AND a.from_ferret IS NOT NULL${ferret === undefined ? '' : ' AND a.from_ferret = ?'}
          AND asked_at IS NOT NULL
        ORDER BY asked_at LIMIT 200`,
  params: ferret === undefined ? [] : [ferret],
});

export async function pendingAsks(ctx: TopicsContext, ferret?: string): Promise<readonly PendingAsk[]> {
  const rows = await ctx.deps.store.rows<{ id: number; title: string; ferret: string; asked_at: string }>(
    planPending(ferret),
  );
  // The ferret's line after the question gives the turn to the owner (`waiting: owner`): such a row is not listed.
  return rows.map(row => ({ id: idText(row.id), title: row.title, ferret: row.ferret, askedAt: row.asked_at }));
}

/** The sentence a reply on an item that is not waiting for one is refused with. */
const NOT_ASKED = (ref: AskRef): string =>
  `nothing is asked of you on ${ref}: the owner has not written to you there, or it is back with them. Write it whole with \`fy agenda put\` when you have something new`;

/**
 * The ferret answers the question back ON the item: its words stand beside the item (the question and its options are NOT touched), the turn goes
 * to the owner, and the button of a plan that rested is back. The same request id is one reply.
 */
export async function replyToAsked(
  ctx: TopicsContext,
  caller: string,
  ref: AskRef,
  input: { readonly text: string },
  meta: RequestMeta,
): Promise<{ readonly etag: string }> {
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = meta.by ?? caller;
  const text = input.text.trim();
  if (text === '') throw new AskRefusedError('write your answer: the words are empty', 'invalid');
  if (!storableText(text)) throw new AskRefusedError(UNSTORABLE_TEXT_MESSAGE, 'invalid');
  if (text.length > MAX_MESSAGE)
    throw new AskRefusedError(
      `the answer is ${String(text.length)} characters; the most is ${String(MAX_MESSAGE)}`,
      'invalid',
    );
  const digest = digestOf('item.reply', [ref, text]);
  return (await ctx.receipts.once(by, requestId, digest, async () => {
    return await ctx.deps.asks.exclusive(ref, async () => {
      const { store, clock } = ctx.deps;
      const seen = await store.seen(by, requestId);
      if (seen !== undefined) {
        if (seen.digest !== digest) throw reused(requestId);
        return JSON.parse(seen.result) as { etag: string };
      }
      const row = await store.ask(numberOf(ref));
      if (row === undefined || row.kind !== 'agenda') throw new AskNotFoundError(ref);
      requireOwnerOrRaiser(by, row.raiser);
      if (isOwner(by))
        throw new AskForbiddenError('only the ferret that was asked answers on the item; the owner presses or writes');
      // He chose while the ferret was writing: his press is the answer, and nothing it says now brings the item back.
      if (row.state === 'answered')
        throw new AskRefusedError(
          `the owner already answered ${ref}: read what they chose with \`fy agenda show ${ref}\`; nothing you write now changes that`,
          'closed',
        );
      if (row.state !== 'open') throw new AskRefusedError(`${ref} is ${row.state}: it takes no reply`, 'closed');
      // Asked and not answered on the item yet, or given back by the daemon for want of an answer: the ferret's late answer is still taken, and the item comes to him again.
      const stand = await standOf(ctx, row.id);
      const settled = stand === undefined ? undefined : answerAfter(stand, row);
      if (stand === undefined || (settled !== undefined && !settled.lost))
        throw new AskRefusedError(NOT_ASKED(ref), 'invalid');
      const at = clock.now();
      const result = { etag: etagOf(idText(row.id), row.version + 1) };
      const done = await store.commit({
        request: { caller: by, requestId, digest, result: JSON.stringify(result) },
        statements: [
          moveAsk(row.id, row.version, { waiting: 'owner' }),
          insertMessage(row.id, by, clipText(text, MAX_MESSAGE), at),
          // "Changed" lists the last time anything was written on the item, and the owner reads the newest first.
          {
            sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id = ?',
            params: [at, row.id],
            expectChanges: 1,
          },
          wakeHung(row.id),
        ],
        changes: [mark(row.id)],
      });
      if (!done.ok && done.error.kind === 'stale')
        throw new AskRefusedError(`${ref} changed while you wrote: read it again, then reply`, 'stale');
      const answer = unwrap(done);
      if (!answer.replayed) ctx.deps.publish.changed({ ask: idText(row.id) });
      return JSON.parse(answer.result) as { etag: string };
    });
  })) as { etag: string };
}

/**
 * The ferret never answered: the item comes back to the owner by itself with the same options, and a line says so honestly. Only an item that still
 * waits on the ferret with a question of the stand and no line after it; a ferret that answered, or an owner who chose, leaves nothing to do.
 * `true`: it came back.
 */
export async function giveBack(ctx: TopicsContext, ref: AskRef, seen: string, why?: 'stopped'): Promise<boolean> {
  const digest = digestOf('item.give-back', [ref, seen]);
  const requestId = `give-back:${ref}:${seen}`;
  return (await ctx.deps.asks.exclusive(ref, async () => {
    const { store, clock } = ctx.deps;
    if ((await store.seen('asks', requestId)) !== undefined) return false;
    const row = await store.ask(numberOf(ref));
    if (row === undefined || row.kind !== 'agenda' || row.state !== 'open' || row.waiting !== 'ferret') return false;
    const stand = await standOf(ctx, row.id);
    if (stand === undefined || answerAfter(stand, row) !== undefined) return false;
    const ferret = row.from_ferret ?? row.raiser;
    const name = (await ctx.deps.nameOf?.(ferret)) ?? 'the ferret';
    const at = clock.now();
    const done = await store.commit({
      request: { caller: 'asks', requestId, digest, result: '{}' },
      statements: [
        moveAsk(row.id, row.version, { waiting: 'owner' }),
        insertMessage(row.id, 'daemon', why === 'stopped' ? STOPPED_LINE(name) : NO_ANSWER_LINE(name), at),
        { sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id = ?', params: [at, row.id], expectChanges: 1 },
        wakeHung(row.id),
      ],
      changes: [mark(row.id)],
    });
    // Answered or written in this very moment: the next look sees what it is now.
    if (!done.ok) return false;
    ctx.deps.publish.changed({ ask: idText(row.id) });
    return true;
  })) as boolean;
}
