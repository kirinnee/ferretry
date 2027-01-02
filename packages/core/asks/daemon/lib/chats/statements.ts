/**
 * IN WHOSE CHAT AN ASK ABOUT A TASK STANDS, in SQL. The program asks about a TASK (may its watch start, its loop stopped), and the ferret that leads the
 * task has it in its chat. It is not `from` that ferret, which would give the right to answer, and not about it either: it is about the task. No column and no
 * table of its own: an older program would call the store damaged. As for an act on an item (`hung/statements.ts`), the key ledger holds it under names no
 * caller can have, and an older program reads none of them.
 *
 *   #chat     `<ferret>/<ask>`   → the ask, for the list of one ferret.
 *   #chat-of  `<ask>/<ferret>`   → the ask, the other way round, for a read of the ask.
 *
 * The lines stay when the ask is over: its answer is still in that chat.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import type { Plan } from '../store/queries.ts';

const CHAT = '#chat';
const CHAT_OF = '#chat-of';
/** An ask's number at one width, so that a range by it holds no other. */
const digits = (ask: string): string => `printf('%012d', ${ask})`;
/** The keys that begin with `head` and a slash: a range of the primary key ('0' follows '/'). */
const under = (name: string, head: string): string =>
  `c.raiser = '${name}' AND c.raise_key > ${head} || '/' AND c.raise_key < ${head} || '0'`;

/** The asks that stand in the chat of one ferret. */
export const inChatSql = (ferret: string): string => `SELECT c.ask_id FROM raise_keys c WHERE ${under(CHAT, ferret)}`;
/** The same for a query that numbers no parameter; it takes the ferret twice. */
export const IN_CHAT_SQL = inChatSql('?');

/** The ferret in whose chat an ask stands, or NULL. One lookup of the primary key a row. */
export const chatOfSql = (ask: string): string =>
  `(SELECT substr(c.raise_key, 14) FROM raise_keys c WHERE ${under(CHAT_OF, digits(ask))} LIMIT 1)`;

/** The ferret in whose chat one ask stands. */
export const planChatOf = (ask: number): Plan => ({ sql: `SELECT ${chatOfSql('?1')} AS ferret`, params: [ask] });

/**
 * The open asks the program raised about a task, those in no chat first, then the newest, with the ferret whose chat has each. A notice only tells: it would
 * stand in the chat, and keep its ferret from the archive, for good. One that is with its ferret after words of the owner stays there: they went to that one.
 */
export const planTaskAsks: Plan = {
  sql: `SELECT id, about_ref AS task, ${chatOfSql('asks.id')} AS ferret FROM asks
          WHERE state = 'open' AND about_kind = 'task' AND raised_by = 'daemon' AND from_ferret IS NULL AND kind NOT IN ('notice', 'topic') AND waiting <> 'ferret'
          ORDER BY ferret IS NOT NULL, id DESC LIMIT 100`,
  params: [],
};

/** Puts an open ask in the chat of `ferret` and out of the one it was in. The first statement changes one row, or the ask is over. */
export const putInChat = (ask: number, ferret: string): readonly Statement[] => [
  {
    sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) SELECT '${CHAT}', ?2 || '/' || ${digits('id')}, id FROM asks WHERE id = ?1 AND state = 'open'
            ON CONFLICT (raiser, raise_key) DO UPDATE SET ask_id = excluded.ask_id`,
    params: [ask, ferret],
    expectChanges: 1,
  },
  {
    sql: `DELETE FROM raise_keys WHERE raiser = '${CHAT}' AND raise_key <> ?2 || '/' || ${digits('?1')}
            AND raise_key IN (SELECT substr(c.raise_key, 14) || '/' || ${digits('?1')} FROM raise_keys c WHERE ${under(CHAT_OF, digits('?1'))})`,
    params: [ask, ferret],
  },
  { sql: `DELETE FROM raise_keys AS c WHERE ${under(CHAT_OF, digits('?1'))}`, params: [ask] },
  {
    sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES ('${CHAT_OF}', ${digits('?1')} || '/' || ?2, ?1)`,
    params: [ask, ferret],
  },
];
