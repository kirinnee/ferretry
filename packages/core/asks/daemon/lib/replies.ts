/**
 * AN ITEM THE OWNER REPLIED TO IS WITH ITS FERRET (`AskRow.reply`): `awaiting` until the reply is proved to stand in a turn of that ferret, `working` from
 * then on, and gone with the ferret's next write on the item. The store holds all of it:
 *
 * - WHEN THEY REPLIED: the time of their answer; on an item that is still open and rests with its ferret, their newest words, if nothing was written on it since.
 * - WHETHER IT ARRIVED: an answer and a line wait in the outbox until their ferret's own record shows them (`drainer.ts`), and their row goes then.
 * - WHAT IS NO REPLY: one that was given up (the ferret is gone, or it was typed and never confirmed), one that waits because its ferret is stopped, and one
 *   whose ferret was stopped or archived since (`stopped.ts`). The item's own line says what became of it. An answered item is over then; an open one is the
 *   owner's again, which the line's own write does (`service.ts`). One that is open while its ferret stands stopped keeps its reply, and says `stopped`.
 *
 * A bare Got it on what only tells is no reply: it says that they read it, and nothing waits for a ferret.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import { canAskAnew } from '../../contract/v2/asked-anew.ts';
import type { AskRow } from '../../contract/v2/find.ts';
import { isHarnessPromptKey } from '../../contract/v2/harness-prompt.ts';
import { clipText } from '../../contract/v2/text.ts';
import { chatOfSql, inChatSql } from './chats/statements.ts';
import type { Plan } from './store/queries.ts';
import type { AskDb } from './store/rows.ts';
import { stoppedSinceSql } from './stopped.ts';

/** The fixed part of the lines an item says when its answer was given up, when it waits for a stopped ferret, and when that one has it. */
export const WAITS_FIXED = ' is stopped, so your answer waits.';
export const ARRIVED_FIXED = ' has your answer now.';
export const GONE_FIXED = ' is gone, so your answer did not arrive.';
export const LOST_FIXED = ' may not have your answer:';

const isTheirs = (column: string): string => `(${column} = 'host' OR ${column} LIKE 'device:%')`;

/** Since when a row says what it says: its newest version, else when it was raised. */
const WORDED_AT = (id: string, raised: string): string =>
  `coalesce((SELECT v.at FROM ask_versions v WHERE v.ask_id = ${id} ORDER BY v.v DESC LIMIT 1), ${raised})`;

/** Whether the item itself says, since that time, that its answer is not with its ferret (by one of these lines), and nothing later says that it is. */
const notWithItSql = (ask: string, at: string, lines: readonly string[] = [GONE_FIXED, LOST_FIXED, WAITS_FIXED]): string =>
  `EXISTS (SELECT 1 FROM ask_messages l WHERE l.ask_id = ${ask}.id AND l.who = 'asks' AND l.at >= ${at}
      AND (${lines.map(line => `l.text LIKE '%${line}%'`).join(' OR ')})
      AND NOT EXISTS (SELECT 1 FROM ask_messages n WHERE n.ask_id = l.ask_id AND n.seq > l.seq AND n.who = 'asks' AND n.text LIKE '%${ARRIVED_FIXED}%'))`;

/** When the owner replied, over a row of `asks` (`ask`: its name in the query); NULL where the item is not with a ferret after a reply. */
export const replyAtSql = (ask: string, stops = true): string => `(CASE
    WHEN ${ask}.state = 'answered' THEN CASE WHEN ${ask}.raised_by = 'agent' AND ${ask}.from_ferret IS NOT NULL AND ${ask}.close_reason IS NULL AND ${ask}.kind <> 'notice'
      AND ${isTheirs(`${ask}.answered_by`)} AND NOT (json_extract(${ask}.answer_json, '$.effect') = 'done' AND json_extract(${ask}.answer_json, '$.text') IS NULL
        AND EXISTS (SELECT 1 FROM ask_objects o WHERE o.ask_id = ${ask}.id AND o.action = 'got-it'))
      AND NOT ${notWithItSql(ask, `${ask}.closed_at`)}${stops ? ` AND NOT ${stoppedSinceSql(`${ask}.from_ferret`, `${ask}.closed_at`)}` : ''} THEN ${ask}.closed_at END
    WHEN ${ask}.state = 'open' AND ${ask}.waiting = 'ferret' AND ${ask}.kind <> 'topic' THEN (SELECT max(m.at) FROM ask_messages m WHERE m.ask_id = ${ask}.id AND ${isTheirs('m.who')}
      AND m.at > ${WORDED_AT(`${ask}.id`, `${ask}.raised_at`)})
  END)`;

/** The owner's newest words on an open question since it says what it says: what is shown beside it once its ferret asked anew. */
export const planWrote = (id: number): Plan => ({
  sql: `SELECT text, at FROM ask_messages m WHERE m.ask_id = ?1 AND ${isTheirs('m.who')} AND m.at > ${WORDED_AT('?1', '(SELECT raised_at FROM asks WHERE id = ?1)')} ORDER BY m.seq DESC LIMIT 1`,
  params: [id],
});

/** Its ferret asks anew: the question is the owner's again, if it is with that ferret after a reply. Its version stays, as when the words went on it. */
export const askedAnew = (id: number): Statement => ({
  sql: `UPDATE asks SET waiting = 'owner', snoozed_until = NULL WHERE id = ? AND state = 'open' AND ${replyAtSql('asks')} IS NOT NULL`,
  params: [id],
  expectChanges: 1,
});

/** Whether a reply of theirs on the row of `asks` has not arrived: it waits in the outbox. `'0'` follows `'/'`. */
const NOT_ARRIVED_SQL = `(EXISTS (SELECT 1 FROM outbox w WHERE w.effect_id > 'more:A' || asks.id || '/' AND w.effect_id < 'more:A' || asks.id || '0')
    OR EXISTS (SELECT 1 FROM outbox w WHERE w.effect_id = 'deliver:' || (SELECT t.answer_id FROM ask_acts t WHERE t.ask_id = asks.id ORDER BY t.seq DESC LIMIT 1)))`;

/** The ferret that reads what is typed on a row of `asks` ({@link readerOf}). */
const READER_SQL = `coalesce(asks.from_ferret, CASE asks.about_kind WHEN 'ferret' THEN asks.about_ref END, ${chatOfSql('asks.id')})`;

/**
 * What a read needs to say it; each part is a lookup by key. An open item stands stopped when its ferret was stopped after the reply, and when that was stopped
 * already and could not be started for it: its line says then that the answer waits.
 */
export const REPLY_COLUMNS = `${replyAtSql('asks')} AS reply_at, ${NOT_ARRIVED_SQL} AS reply_waits,
  (state = 'open' AND (${stoppedSinceSql(READER_SQL, replyAtSql('asks'))} OR ${notWithItSql('asks', replyAtSql('asks'), [WAITS_FIXED])})) AS reply_stopped`;

/** The items they replied on that count as with it, whether it stands stopped or not, newest first: what a stop or a start of it changes on a list. */
export const planWithFerret = (ferret: string): Plan => ({
  sql: `SELECT id FROM asks WHERE id IN (SELECT id FROM asks WHERE from_ferret = ?1 UNION SELECT id FROM asks WHERE about_kind = 'ferret' AND about_ref = ?1 UNION ${inChatSql('?1')})
          AND +state IN ('open', 'answered') AND ${READER_SQL} = ?1 AND ${replyAtSql('asks', false)} IS NOT NULL ORDER BY raised_at DESC, id DESC LIMIT 200`,
  params: [ferret],
});

/** Every ferret that an item counts as with. */
export const planFerretsReplied: Plan = {
  sql: `SELECT DISTINCT ${READER_SQL} AS ferret FROM asks WHERE state IN ('open', 'answered') AND ${READER_SQL} IS NOT NULL AND ${replyAtSql('asks')} IS NOT NULL LIMIT 2000`,
  params: [],
};

/** A reply on an open item was given up: it is the owner's again, unless more words of theirs are still on their way (`effectId` is the one that ended). */
export const givenUp = (id: number, effectId: string): Statement => ({
  sql: `UPDATE asks SET waiting = 'owner' WHERE id = ?1 AND state = 'open' AND waiting = 'ferret' AND kind <> 'topic' AND NOT EXISTS
          (SELECT 1 FROM outbox w WHERE w.effect_id > 'more:A' || ?1 || '/' AND w.effect_id < 'more:A' || ?1 || '0' AND w.effect_id <> ?2)`,
  params: [id, effectId],
});

export interface ReplyFacts {
  readonly reply_at?: string | null;
  readonly reply_waits?: number | null;
  readonly reply_stopped?: number | null;
}

/** The ferret that reads what the owner types on an item: its own, else the one it is about, else the one in whose chat it stands. */
export const readerOf = (
  row: Pick<AskDb, 'from_ferret' | 'about_kind' | 'about_ref'> & { readonly chat?: string | null },
): string | undefined =>
  row.from_ferret ?? (row.about_kind === 'ferret' ? row.about_ref : undefined) ?? row.chat ?? undefined;

/** The field of a row, or nothing: no reply stands, or no ferret is there to read it. */
export function replyOf(row: ReplyFacts & Parameters<typeof readerOf>[0]): Pick<AskRow, 'reply'> {
  const ferret = readerOf(row);
  if (row.reply_at == null || ferret === undefined) return {};
  const waits = row.reply_waits === 1;
  if (row.reply_stopped === 1)
    return { reply: { ferret, state: 'stopped', at: row.reply_at, ...(waits ? { waits } : {}) } };
  return { reply: { ferret, state: waits ? 'awaiting' : 'working', at: row.reply_at } };
}

/** The most letters one message of an item holds. */
const MAX_KEPT = 2_048;
/** A long line of theirs as the item keeps it: the beginning, which ends in "…". All of it goes to the ferret, and stands in its chat. */
export const keptWords = (words: string): string =>
  words.length > MAX_KEPT ? `${clipText(words, MAX_KEPT - 1)}…` : words;

/**
 * Whether words typed on this item go with it to its ferret now. Not while that stands in a dialog of its harness, which takes keys and no message; not on a
 * question of the program's that the ferret cannot bring back (`asked-anew.ts`); a secret is no conversation, and a topic asks nothing.
 */
export const readsWords = (row: Pick<AskDb, 'kind' | 'raised_by' | 'raiser' | 'raise_key'>): boolean =>
  row.kind !== 'topic' &&
  row.kind !== 'input' &&
  (row.raised_by !== 'daemon' ||
    (canAskAnew({ raiser: row.raiser, raiseKey: row.raise_key }) && !isHarnessPromptKey(row.raise_key)));
