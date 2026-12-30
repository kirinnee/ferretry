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
        WHERE ask_id = ? AND effect = 'needs-info' AND (by = 'host' OR by LIKE 'device:%')
          AND seq > COALESCE((SELECT max(seq) FROM ask_acts WHERE ask_id = ? AND effect <> 'needs-info'), 0)
        ORDER BY seq LIMIT ${String(STAND_READ)}`,
  params: [id, id],
});

/** What the item's own lines say after the first question of the stand: the ferret's answers and the daemon's give-back, oldest first. */
/** The writes of the item by its OWN ferret (put or done) since then: a join, a tab that comes off or an undo is written by another name. */
const planWrites = (id: number, since: string): Plan => ({
  sql: `SELECT v.at AS at FROM ask_versions v
        WHERE v.ask_id = ? AND v.at >= ? AND json_extract(v.content_json, '$.by') = (SELECT a.from_ferret FROM asks a WHERE a.id = ?)
          AND json_extract(v.content_json, '$.program') IS NULL
        ORDER BY v.v LIMIT 200`,
  params: [id, since, id],
});

/** The words a write of the item stands for among the ferret's lines: the ferret answered by writing the item anew. */
const WROTE_ANEW = 'wrote the item anew';

const planLines = (id: number, since: string): Plan => ({
  sql: 'SELECT seq, who, text, at FROM ask_messages WHERE ask_id = ? AND at >= ? ORDER BY seq LIMIT 200',
  params: [id, since],
});

/** One question of the stand. */
interface AskedWords {
  readonly words: string;
  readonly at: string;
}

/** What the ferret answered on the item. */
interface AnswerRead {
  readonly by: string;
  readonly name?: string;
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
  /** The older questions, newest first, each with the answer of its own place when the ferret gave it. */
  readonly earlier?: readonly (AskedWords & { readonly answer?: AnswerRead })[];
  /** The ferret's answer on the item, when it came after the newest question. */
  readonly answer?: {
    readonly by: string;
    readonly name?: string;
    readonly words: string;
    readonly at: string;
    /** The daemon gave the item back because no answer came: `words` says so, the last thing the ferret wrote is in the chat. */
    readonly lost?: true;
    /** The ferret answered by writing the item anew (put or done); `words` says so. */
    readonly wrote?: true;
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
  const since = (asked[0] as { at: string }).at;
  const lines = await ctx.deps.store.rows<MessageDb>(planLines(id, since));
  // The ferret that puts or finishes the item after a question has answered it in the only way it could: every question that stands then.
  const ferret = (await ctx.deps.store.ask(id))?.from_ferret;
  const writes =
    ferret === null || ferret === undefined
      ? []
      : (await ctx.deps.store.rows<{ at: string }>(planWrites(id, since))).map(
          write => ({ seq: 0, who: ferret, text: WROTE_ANEW, at: write.at }) as MessageDb,
        );
  return { asked, lines: [...lines, ...writes].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.seq - b.seq)) };
}

/** One line of the ferret that answers a question of the stand, or the daemon's give-back. */
interface Said {
  readonly by: string;
  readonly words: string;
  readonly at: string;
}

/**
 * How the stand is answered. His questions and the ferret's lines go in pairs in the order of time: each question takes the first line of the ferret
 * written at or after it that no earlier question took, so an answer written before a question is never read as the answer to it. A line of the program
 * that is not the give-back (a join) is no answer. A late answer after a give-back is still taken.
 */
interface Settled {
  /** For each question of the stand, oldest first: the answer it got, when it got one. */
  readonly pairs: readonly (Said | undefined)[];
  /** The daemon's give-back after the newest question, when no answer came for it. */
  readonly lost?: Said & { readonly stopped: boolean };
  /** Questions without an answer yet that a give-back has not ended. */
  readonly pending: number;
  /** The places of the questions a give-back ended before the next question was asked: nobody waits on them any more. */
  readonly ended: ReadonlySet<number>;
}

const settle = (stand: Stand, row: AskDb): Settled => {
  const ferret = row.from_ferret ?? row.raiser;
  const lines = stand.lines
    .filter(each => !isOwner(each.who) && each.who !== 'asks' && each.who !== 'daemon')
    .map(each => ({ by: each.who, words: each.text, at: each.at }));
  const gives = stand.lines.filter(
    each => each.who === 'daemon' && (each.text.startsWith(NO_ANSWER_LEAD) || each.text.endsWith(STOPPED_TAIL)),
  );
  let next = 0;
  const ended = new Set<number>();
  const pairs = stand.asked.map((question, place) => {
    // Lines older than the question are no answer to it, and none that stands before a taken one is taken after it.
    while (next < lines.length && (lines[next] as Said).at < question.at) next += 1;
    const line = lines[next];
    // A give-back that stands between this question and the next ends it: what the ferret writes after that is for the newer one.
    const following = stand.asked[place + 1];
    const closed =
      following === undefined
        ? undefined
        : gives.find(
            each => each.at >= question.at && each.at <= following.at && (line === undefined || each.at < line.at),
          );
    if (closed !== undefined) {
      ended.add(place);
      return undefined;
    }
    if (line === undefined) return undefined;
    next += 1;
    return line;
  });
  const newest = stand.asked.at(-1);
  const after = (end: string): MessageDb | undefined =>
    stand.lines.findLast(
      each => each.who === 'daemon' && newest !== undefined && each.at >= newest.at && each.text.endsWith(end),
    );
  const stopped = after(STOPPED_TAIL);
  const gone = stand.lines.findLast(
    each =>
      each.who === 'daemon' && newest !== undefined && each.at >= newest.at && each.text.startsWith(NO_ANSWER_LEAD),
  );
  const line = stopped ?? gone;
  const pending = pairs.filter((each, place) => each === undefined && !ended.has(place)).length;
  return {
    pairs,
    pending,
    ended,
    ...(line === undefined || pairs.at(-1) !== undefined
      ? {}
      : { lost: { by: ferret, words: line.text, at: line.at, stopped: stopped !== undefined } }),
  };
};

/**
 * Whether the owner's newest question on this item has no answer OF THE FERRET. A give-back is no answer (the item came back because nobody answered,
 * and the question is still unanswered), so it does not free what asks this; a ferret that never wrote after it does not either. Only the owner's own
 * acts make a question, so a request that ran out of time never makes this true. False for an item that is not open or that nothing was asked on.
 */
export async function askedBackStands(ctx: TopicsContext, row: AskDb): Promise<boolean> {
  if (row.kind !== 'agenda' || row.state !== 'open') return false;
  const stand = await standOf(ctx, row.id);
  if (stand === undefined) return false;
  return settle(stand, row).pairs.at(-1) === undefined;
}

/** The read key of an item: what he asked back, and what the ferret said. Nothing for an item no question back stands on. */
export async function askedOfRead(ctx: TopicsContext, row: AskDb): Promise<{ readonly asked?: AskedBack }> {
  if (row.kind !== 'agenda' || row.state !== 'open') return {};
  const stand = await standOf(ctx, row.id);
  if (stand === undefined) return {};
  const settled = settle(stand, row);
  const newest = stand.asked.at(-1) as AskedWords;
  const at = stand.asked.length - 1;
  // His newest question is answered by the answer of its own place; a give-back stands for the one nobody answered.
  const given = settled.pairs[at];
  const answer: Said | undefined = given ?? settled.lost;
  const nameOf = async (by: string): Promise<string | undefined> => await ctx.deps.nameOf?.(by);
  const named = async (
    said: Said,
  ): Promise<{ by: string; name?: string; words: string; at: string; wrote?: true }> => {
    const name = await nameOf(said.by);
    const wrote = said.words === WROTE_ANEW;
    return {
      by: said.by,
      ...(name === undefined ? {} : { name }),
      words: wrote ? `${name ?? 'The ferret'} wrote the item anew` : said.words,
      at: said.at,
      ...(wrote ? { wrote: true as const } : {}),
    };
  };
  const earlier = await Promise.all(
    stand.asked.slice(0, -1).map(async ({ words, at: askedAt }, place) => {
      const said = settled.pairs[place];
      return { words, at: askedAt, ...(said === undefined ? {} : { answer: await named(said) }) };
    }),
  );
  earlier.reverse();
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
              ...(await named(answer)),
              ...(given === undefined && settled.lost !== undefined
                ? { lost: true as const, ...(settled.lost.stopped ? { stopped: true as const } : {}) }
                : {}),
            },
          }),
    },
  };
}

/** The items (of one ferret, or of every one) with a question of the stand that nobody has answered yet: open, from a ferret, a question after his last answer. */
const planPending = (ferret: string | undefined): Plan => ({
  sql: `SELECT a.id AS id FROM asks a
        WHERE a.kind = 'agenda' AND a.state = 'open' AND a.raised_by = 'agent' AND a.from_ferret IS NOT NULL${ferret === undefined ? '' : ' AND a.from_ferret = ?'}
          AND EXISTS (SELECT 1 FROM ask_acts c WHERE c.ask_id = a.id AND c.effect = 'needs-info' AND (c.by = 'host' OR c.by LIKE 'device:%')
             AND c.seq > COALESCE((SELECT max(o.seq) FROM ask_acts o WHERE o.ask_id = a.id AND o.effect <> 'needs-info'), 0))
        ORDER BY a.id LIMIT 200`,
  params: ferret === undefined ? [] : [ferret],
});

/**
 * The questions the ferret still owes an answer, oldest first: also one that came after its first answer (the owner asks twice), when the item is back with
 * him. The newest question's time names it; one the daemon gave back is with the owner and is not listed.
 */
export async function pendingAsks(ctx: TopicsContext, ferret?: string): Promise<readonly PendingAsk[]> {
  const rows = await ctx.deps.store.rows<{ id: number }>(planPending(ferret));
  const found: PendingAsk[] = [];
  for (const { id } of rows) {
    const row = await ctx.deps.store.ask(id);
    const stand = row === undefined ? undefined : await standOf(ctx, id);
    if (row === undefined || stand === undefined || row.from_ferret === null) continue;
    const settled = settle(stand, row);
    if (settled.pending === 0 || settled.lost !== undefined) continue;
    found.push({
      id: idText(id),
      title: row.title,
      ferret: row.from_ferret,
      askedAt: (stand.asked.at(-1) as AskedWords).at,
    });
  }
  return found.sort((left, right) => left.askedAt.localeCompare(right.askedAt));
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
): Promise<{ readonly etag: string; readonly open?: string }> {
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
        return JSON.parse(seen.result) as { etag: string; open?: string };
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
      // One answer for each question: two questions that came before the ferret wrote are answered by two replies, in order.
      const stand = await standOf(ctx, row.id);
      if (stand === undefined || settle(stand, row).pending === 0) throw new AskRefusedError(NOT_ASKED(ref), 'invalid');
      const at = clock.now();
      // The ferret may have read two questions and written one answer: the next one that nobody answered is named in what it hears back.
      const settled = settle(stand, row);
      const stillOpen = stand.asked.filter(
        (_, place) => settled.pairs[place] === undefined && !settled.ended.has(place),
      )[1];
      const result = {
        etag: etagOf(idText(row.id), row.version + 1),
        ...(stillOpen === undefined ? {} : { open: stillOpen.words }),
      };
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
      return JSON.parse(answer.result) as { etag: string; open?: string };
    });
  })) as { etag: string; open?: string };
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
    if (row === undefined || row.kind !== 'agenda' || row.state !== 'open') return false;
    const stand = await standOf(ctx, row.id);
    if (stand === undefined) return false;
    const settled = settle(stand, row);
    // Nothing to answer, or already given back for the newest question: nothing to do (a question that came in this very moment is looked at next).
    if (settled.pending === 0 || settled.lost !== undefined || stand.asked.at(-1)?.at !== seen) return false;
    const ferret = row.from_ferret ?? row.raiser;
    const name = (await ctx.deps.nameOf?.(ferret)) ?? 'the ferret';
    const at = clock.now();
    const done = await store.commit({
      request: { caller: 'asks', requestId, digest, result: '{}' },
      statements: [
        // An item that waits on the ferret comes back to the owner; one that is with him already (the ferret answered his first question, not the second) stays.
        ...(row.waiting === 'ferret' ? [moveAsk(row.id, row.version, { waiting: 'owner' })] : []),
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
