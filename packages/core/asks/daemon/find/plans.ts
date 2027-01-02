import { DB_LIMITS } from '@ferretry/kernel/worker-db';
import {
  type AskFindParsed,
  type AskState,
  AskQueryError,
  decodeCursor,
  MAX_TITLE,
  MAX_WHY,
  queryHash,
  REQUEST_ROW_SQL,
} from '../../contract/v2/index.ts';
import { type Plan, searchedId } from '../lib/store/queries.ts';
import { GOT_IT_ROUNDS, ROW_COLUMNS, SAID_AT } from '../lib/store/rows.ts';
import { chatOfSql, IN_CHAT_SQL } from '../lib/chats/statements.ts';
import { HUNG_ROW_SQL, openActsSql } from '../lib/hung/statements.ts';
import { REPLY_COLUMNS, replyAtSql } from '../lib/replies.ts';

/**
 * How much of an ask's `why` a read takes (characters), so the reader can mask it and THEN cut the summary from it. The
 * stored `summary` is cut at write time: a secret the cut split would leave its prefix there, and the vault matches whole
 * values only. A read therefore never serves the stored summary; it masks this head and summarises the result.
 */
const WHY_HEAD = 2_048;

/**
 * The first `WHY_HEAD` characters of a text column, byte-exact: cut as BYTES (four a character at most, so a `why` the contract accepts is
 * whole) and read back as text, because a SQL text function stops at a NUL character a stored text may hold.
 */
const headOf = (expression: string): string => `CAST(substr(CAST(${expression} AS BLOB), 1, ${WHY_HEAD * 4}) AS TEXT)`;
// The head is the WHOLE `why` only while the input cap fits in it: raising `MAX_WHY` past it must not compile.
const WHY_HEAD_HOLDS_WHY: true = (WHY_HEAD >= MAX_WHY) as true;
void WHY_HEAD_HOLDS_WHY;

/** The most JSON bytes one character (UTF-16 unit) takes: `\u0001` is six, and no other character is more. */
const JSON_BYTES_PER_UNIT = 6;
/** The id-like columns a row carries (raiser, about ref, ferret): at most 128 characters each. */
const ID_UNITS = 128;
/** Everything in a row that is not text: the keys, numbers, state, kind and the timestamps. */
const ROW_FIXED_BYTES = 640;

/**
 * The worst JSON bytes of one list row: the head of `why`, the title, the stored 160-character summary and three ids, each
 * at six bytes a character, plus the fixed columns. The worker refuses a page over `DB_LIMITS.pageCapBytes` of JSON BYTES,
 * so a read takes {@link LIST_ROWS_PER_READ} rows, never a count picked in characters.
 */
export const LIST_ROW_WORST_BYTES = JSON_BYTES_PER_UNIT * (WHY_HEAD + MAX_TITLE + 160 + 3 * ID_UNITS) + ROW_FIXED_BYTES;
/** The worst JSON bytes of one message (`who` and `text`, 2,048 characters at most) and of one version (the head of `why`). */
const MESSAGE_ROW_WORST_BYTES = JSON_BYTES_PER_UNIT * (2_048 + ID_UNITS) + 256;
const VERSION_ROW_WORST_BYTES = JSON_BYTES_PER_UNIT * WHY_HEAD + 256;

const rowsWithinCap = (worst: number): number => Math.max(1, Math.floor(DB_LIMITS.pageCapBytes / worst));
/** Rows one statement may read, by the worst case of each kind. */
export const LIST_ROWS_PER_READ = rowsWithinCap(LIST_ROW_WORST_BYTES);
export const MESSAGES_PER_READ = rowsWithinCap(MESSAGE_ROW_WORST_BYTES);
export const VERSIONS_PER_READ = rowsWithinCap(VERSION_ROW_WORST_BYTES);

/** The list columns, whether it is a Got it, and the head of `why` that a masked summary is built from. */
export const FIND_COLUMNS = `${ROW_COLUMNS}, ${GOT_IT_ROUNDS}, ${SAID_AT}, ${REPLY_COLUMNS}, ${openActsSql('asks.id')} AS open_acts, ${HUNG_ROW_SQL} AS on_item, ${chatOfSql('asks.id')} AS chat, ${headOf('why')} AS why_head`;

/** The same facts of one item, for `show`. */
export const planItemFacts = (id: number): Plan => ({
  sql: `SELECT ${GOT_IT_ROUNDS}, ${REPLY_COLUMNS}, ${openActsSql('asks.id')} AS open_acts FROM asks WHERE id = ? LIMIT 1`,
  params: [id],
});

/** Where a walk stands inside one state's range: the last row served. */
export interface Keyset {
  readonly urgency: number;
  readonly at: string;
  readonly id: number;
}

/** The order the states are listed in: the open asks first, then the answered, dismissed, archived. */
export const STATE_ORDER: readonly AskState[] = ['open', 'answered', 'dismissed', 'archived'];

/** A cursor is the state the walk is in (by its place in {@link STATE_ORDER}) and the keyset inside it. */
export interface Position {
  readonly rank: number;
  readonly keyset: Keyset;
}

export const cursorKey = (rank: number, urgency: number, at: string): string => `${rank}|${urgency}|${at}`;

/** The position a cursor names, or a refusal: a cursor of another query, or of a state this query does not list. */
export function positionOf(query: AskFindParsed, states: readonly AskState[]): Position | undefined {
  if (query.cursor === undefined) return undefined;
  const cursor = decodeCursor(query.cursor, queryHash(query));
  const refuse = (): never => {
    throw new AskQueryError('that cursor is not from this query: re-read the first page');
  };
  if (cursor === undefined) return refuse();
  const [rank = '', urgency = '', ...at] = String(cursor.k).split('|');
  const state = STATE_ORDER[Number(rank)];
  if (state === undefined || !states.includes(state)) return refuse();
  return {
    rank: Number(rank),
    keyset: { urgency: Number(urgency), at: at.join('|'), id: Number(String(cursor.id).slice(1)) },
  };
}

const ORDER = {
  at: 'raised_at, id',
  '-at': 'raised_at DESC, id DESC',
  '-urgency': 'urgency DESC, raised_at DESC, id DESC',
} as const;

interface Conditions {
  readonly where: string[];
  readonly params: unknown[];
}

/**
 * The rows whose document names one of these tasks in its links (one parameter: the ids as a JSON list). An agenda's `about` is the
 * machine or a ferret, so its tasks stand in `ask_objects.body_json` alone. The database looks into the documents and hands out rows, never a document;
 * `json_each` throws on text that is not JSON, so a broken document counts as one with no links.
 */
const NAMES_A_TASK = `EXISTS (SELECT 1 FROM ask_objects o, json_each(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.links.tasks') linked
  WHERE o.ask_id = asks.id AND linked.value IN (SELECT value FROM json_each(?)))`;

/**
 * Whether an item only TELLS and asks nothing, over `ask_objects o`: the same rule as `asksTheOwner` (`topics/new-need.ts`): a to-do page asks
 * while one of its steps is open (a Got it with a to-do of one step is a job for the owner), any other item asks unless its one action is Got it.
 * A document that is not JSON has no page, so only its action says. ONE rule for the board's badge and the topic list. Its TypeScript twin is
 * `asksTheOwner` (`daemon/lib/topics/new-need.ts`): a row in open-task-links.test.ts runs a table of cases through both so they cannot drift apart.
 */
export const TOLD_SQL = `(NOT CASE WHEN json_valid(o.body_json) AND json_extract(o.body_json, '$.page.type') = 'todo'
    THEN EXISTS (SELECT 1 FROM json_each(o.body_json, '$.page.steps') s
      WHERE NOT EXISTS (SELECT 1 FROM json_each(o.body_json, '$.page.ticks.done') d WHERE d.key = json_extract(s.value, '$.id')))
    ELSE o.action IS NOT 'got-it' OR ${openActsSql('o.ask_id')} > 0 END)`;

/** The task whose spec, design or result a tab shows (`{ fromWork, task }`), over `json_each(…) linked`; any other tab names none. */
const TAB_TASK = "json_extract(CASE WHEN linked.type = 'object' THEN linked.value ELSE '{}' END, '$.task')";

/**
 * Every (open question, task) pair an agent or the program raised, after the pair (`id`, `task`) the caller has read, in that order, `limit` rows: the
 * agendas that name a task in their links (the same `json_each` and guard as {@link NAMES_A_TASK}: a broken document is one with no links)
 * , the agendas that show a task's document in a tab, and the asks about a task (`about`), each pair once. Each part takes its own page by the same keyset, so a page costs its size.
 * A question that is asked with another ferret's open one (`topics/standing-items.ts`) is not open itself and waits all the same: its tasks still have a
 * question, with whom that one waits on. Only ids and a state come out, never a word of the document. It takes fourteen values: the keyset and the limit for
 * each part, the marks of the standing ones before theirs, and the limit.
 */
export const OPEN_TASK_LINKS_SQL = `SELECT * FROM (
  SELECT DISTINCT asks.id AS id, asks.from_ferret AS from_ferret, asks.waiting AS waiting, asks.snoozed_until AS snoozed_until, asks.raised_by AS raised_by, (asks.raised_by = 'agent' AND NOT EXISTS (SELECT 1 FROM ask_requests r WHERE r.ask_id = asks.id)) AS may_rest, linked.value AS task, ${TOLD_SQL} AS told
    FROM asks JOIN ask_objects o ON o.ask_id = asks.id, json_each(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.links.tasks') linked
    WHERE asks.state = 'open' AND asks.kind = 'agenda' AND asks.raised_by IN ('agent', 'daemon') AND linked.type = 'text' AND (asks.id, linked.value) > (?, ?)
    ORDER BY asks.id, linked.value LIMIT ?)
  UNION
  SELECT * FROM (
  SELECT asks.id AS id, asks.from_ferret AS from_ferret, asks.waiting AS waiting, asks.snoozed_until AS snoozed_until, asks.raised_by AS raised_by, (asks.raised_by = 'agent' AND NOT EXISTS (SELECT 1 FROM ask_requests r WHERE r.ask_id = asks.id)) AS may_rest, asks.about_ref AS task, ${TOLD_SQL} AS told
    FROM asks LEFT JOIN ask_objects o ON o.ask_id = asks.id
    WHERE asks.state = 'open' AND asks.about_kind = 'task' AND asks.kind <> 'notice' AND asks.raised_by IN ('agent', 'daemon') AND (asks.id, asks.about_ref) > (?, ?)
    ORDER BY asks.id, asks.about_ref LIMIT ?)
  UNION
  SELECT * FROM (
  SELECT DISTINCT asks.id AS id, asks.from_ferret AS from_ferret, asks.waiting AS waiting, asks.snoozed_until AS snoozed_until, asks.raised_by AS raised_by, (asks.raised_by = 'agent' AND NOT EXISTS (SELECT 1 FROM ask_requests r WHERE r.ask_id = asks.id)) AS may_rest, ${TAB_TASK} AS task, ${TOLD_SQL} AS told
    FROM asks JOIN ask_objects o ON o.ask_id = asks.id, json_each(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.page.tabs') linked
    WHERE asks.state = 'open' AND asks.kind = 'agenda' AND asks.raised_by IN ('agent', 'daemon') AND typeof(${TAB_TASK}) = 'text' AND (asks.id, ${TAB_TASK}) > (?, ?)
    ORDER BY asks.id, task LIMIT ?)
  UNION
  SELECT * FROM (
  SELECT DISTINCT asks.id AS id, asks.from_ferret AS from_ferret, CASE t.state WHEN 'open' THEN t.waiting ELSE 'owner' END AS waiting, CASE t.state WHEN 'open' THEN t.snoozed_until END AS snoozed_until, asks.raised_by AS raised_by, 1 AS may_rest, linked.value AS task, ${TOLD_SQL} AS told
    FROM ask_objects o INDEXED BY ask_objects_verify JOIN asks ON asks.id = o.ask_id
      JOIN asks t ON t.id = CAST(substr((SELECT json_extract(v.content_json, '$.tidy.into') FROM ask_versions v WHERE v.ask_id = o.ask_id ORDER BY v.v DESC LIMIT 1), 2) AS INTEGER),
      json_each(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.links.tasks') linked
    WHERE o.verify_pending IS NOT NULL AND o.verify_pending LIKE ? AND asks.state = 'archived' AND linked.type = 'text' AND (asks.id, linked.value) > (?, ?)
    ORDER BY asks.id, linked.value LIMIT ?)
  ORDER BY id, task LIMIT ?`;

/** The questions of one ferret that are asked with another ferret's open one, the newest first: the marks, the ferret, the limit. */
export const STANDING_OF_SQL = `SELECT asks.id AS id FROM ask_objects o INDEXED BY ask_objects_verify JOIN asks ON asks.id = o.ask_id
  WHERE o.verify_pending IS NOT NULL AND o.verify_pending LIKE ? AND asks.state = 'archived' AND asks.from_ferret = ? ORDER BY asks.id DESC LIMIT ?`;

/**
 * The filters of a query that name an index range: kind, scope and key. A page adds its state; a delta adds none and
 * leaves out `me` (whether an ask waits on the owner is a state of the ask: the caller must hear that it stopped).
 */
function scopeConditions(query: AskFindParsed, caller: string, now: string, forDelta: boolean): Conditions {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.type !== undefined) {
    where.push(`kind IN (${query.type.map(() => '?').join(', ')})`);
    params.push(...query.type);
  }
  const scope = query.in;
  if (scope === 'machine-own') where.push("about_kind = 'machine' AND from_ferret IS NULL");
  else if (scope === 'me') {
    if (!forDelta) {
      // A topic asks for nothing, so it never waits on the owner, whatever its row says.
      where.push("kind <> 'topic' AND waiting = 'owner' AND (snoozed_until IS NULL OR snoozed_until <= ?)");
      params.push(now);
    }
  } else if (scope !== undefined && scope !== 'machine') {
    const colon = scope.indexOf(':');
    const kind = scope.slice(0, colon);
    const ref = scope.slice(colon + 1);
    if (kind === 'ferret') {
      // The ferret's own asks, the asks ABOUT it and those about a task that stand in its chat: three index ranges, never one OR.
      where.push(
        `id IN (SELECT id FROM asks WHERE from_ferret = ? UNION SELECT id FROM asks WHERE about_kind = 'ferret' AND about_ref = ? UNION ${IN_CHAT_SQL})`,
      );
      params.push(ref, ref, ref, ref);
    } else {
      where.push('about_kind = ? AND about_ref = ?');
      params.push(kind, ref);
    }
  }
  if (query.key !== undefined) {
    where.push('id = (SELECT ask_id FROM raise_keys WHERE raiser = ? AND raise_key = ?)');
    params.push(caller, query.key);
  }
  if (query.keyPrefix !== undefined) {
    // A raise key is printable ASCII, so DEL sorts after every key that starts with the prefix.
    where.push('id IN (SELECT ask_id FROM raise_keys WHERE raiser = ? AND raise_key >= ? AND raise_key < ?)');
    params.push(caller, query.keyPrefix, `${query.keyPrefix}\u007f`);
  }
  // An act on an item is no row of its own: the item is. Its raiser finds it by its key; a delta reads it too and says that it left the list.
  if (!forDelta && !findsByKey(query)) where.push(`NOT ${HUNG_ROW_SQL}`);
  if (query.requests !== undefined) where.push(query.requests === 'only' ? REQUEST_ROW_SQL : `NOT ${REQUEST_ROW_SQL}`);
  if (query.reply !== undefined && !forDelta) where.push(`${replyAtSql('asks')} IS NOT NULL`);
  return { where, params };
}

/** A read by a raise key: only the raiser itself can ask it, and it finds its question wherever it stands. */
export const findsByKey = (query: Pick<AskFindParsed, 'key' | 'keyPrefix'>): boolean =>
  query.key !== undefined || query.keyPrefix !== undefined;

const isFerretScope = (query: AskFindParsed): boolean => query.in?.startsWith('ferret:') === true;

/** The filters of one state's range of a page. */
function rangeConditions(query: AskFindParsed, state: AskState, caller: string, now: string): Conditions {
  const scoped = scopeConditions(query, caller, now, false);
  // `+state` hides the column from the planner when a ferret's id lists drive the read: it must look the rows up by id, not walk every ask in the state.
  const first = isFerretScope(query) ? '+state = ?' : 'state = ?';
  return { where: [first, ...scoped.where], params: [state, ...scoped.params] };
}

/**
 * One state's range of a page: `limit` rows after `after`, in the asked order. Every shape names one index of
 * `daemon/lib/store/schema.ts` (a state range by time or urgency; a ferret, task or loop; the machine's own; one key;
 * one id), so the cost of a page is its size, not the size of the state or of the history behind it. With `tasks` only the rows
 * whose document names one of them: that walks the state's range and looks into one document per row.
 */
export function planRange(
  query: AskFindParsed,
  state: AskState,
  caller: string,
  now: string,
  after?: Keyset,
  limit: number = query.limit + 1,
  tasks?: readonly string[],
): Plan {
  const { where, params } = rangeConditions(query, state, caller, now);
  const wanted = searchedId(query.search);
  if (wanted !== undefined) {
    where.push('id = ?');
    params.push(wanted);
  }
  if (after !== undefined) {
    if (query.sort === 'at') {
      where.push('(raised_at, id) > (?, ?)');
      params.push(after.at, after.id);
    } else if (query.sort === '-at') {
      where.push('(raised_at, id) < (?, ?)');
      params.push(after.at, after.id);
    } else {
      where.push('(urgency, raised_at, id) < (?, ?, ?)');
      params.push(after.urgency, after.at, after.id);
    }
  }
  if (tasks !== undefined) {
    where.push(NAMES_A_TASK);
    params.push(JSON.stringify(tasks));
  }
  const order = ORDER[query.sort];
  // Words are never matched here: that would search the RAW text (a prefix of a secret would find its ask). The reader
  // masks each row of this range and matches the masked text itself.
  return {
    sql: `SELECT ${FIND_COLUMNS} FROM asks WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`,
    params: [...params, limit],
  };
}

/**
 * The rows of a `since` delta: the changed ids (at most `LIST_ROWS_PER_READ` a read: a row carries the head of its `why`) inside the query's
 * scope (kind, `in` but not `me`, key, a reference search), in ANY state. `me` and word search are decided by the reader
 * on the masked row.
 */
export function planDelta(ids: readonly number[], query: AskFindParsed, caller: string): Plan {
  const { where, params } = scopeConditions(query, caller, '', true);
  const wanted = searchedId(query.search);
  if (wanted !== undefined) {
    where.push('id = ?');
    params.push(wanted);
  }
  return {
    sql: `SELECT ${FIND_COLUMNS} FROM asks WHERE id IN (${ids.map(() => '?').join(', ')})${where.map(clause => ` AND ${clause}`).join('')} ORDER BY id LIMIT ${Math.max(1, ids.length)}`,
    params: [...ids, ...params],
  };
}

/** Whether an ask exists, by its primary key: a child page of nothing is a 404, not an empty page. */
export const planAskExists = (id: number): Plan => ({ sql: 'SELECT id FROM asks WHERE id = ? LIMIT 1', params: [id] });

/** The first tab at or after `ord`, WITHOUT its body: its name and its length in BYTES (a body is read in chunks, see {@link planTabChunk}). */
export const planTabFrom = (id: number, ord: number): Plan => ({
  sql: 'SELECT tab, ord, length(CAST(body AS BLOB)) AS len FROM ask_tabs WHERE ask_id = ? AND ord >= ? ORDER BY ord LIMIT 1',
  params: [id, ord],
});

/** The most BYTES of a tab body one statement reads: each travels as two hex characters, so a chunk stays inside the worker's point cap, whatever the text. */
export const TAB_CHUNK_BYTES = Math.floor((DB_LIMITS.pointCapBytes - 1_024) / 2);

/**
 * `size` bytes of one tab's body from the 1-based byte `from`, as hex. Read as bytes and decoded after the chunks are joined: no SQL text
 * function is used on a stored body, because one stops at a NUL character and a chunk may end inside a multi-byte character.
 */
export const planTabChunk = (id: number, ord: number, from: number, size: number): Plan => ({
  sql: 'SELECT hex(substr(CAST(body AS BLOB), ?, ?)) AS part FROM ask_tabs WHERE ask_id = ? AND ord = ?',
  params: [from, size, id, ord],
});

/** A tab body's chunks (hex, as {@link planTabChunk} reads them) joined as bytes and decoded ONCE, so a chunk may end inside a character. */
export const decodeTabParts = (parts: readonly string[]): string =>
  Buffer.concat(parts.map(part => Buffer.from(part, 'hex'))).toString('utf8');

/** Messages after `afterSeq` by the primary key `(ask_id, seq)`: a range, never an OFFSET. */
export const planMessages = (id: number, afterSeq: number, limit: number): Plan => ({
  sql: 'SELECT seq, who, text, at FROM ask_messages WHERE ask_id = ? AND seq > ? ORDER BY seq LIMIT ?',
  params: [id, afterSeq, limit],
});

/** Versions after `afterV` by the primary key `(ask_id, v)`. */
export const planVersions = (id: number, afterV: number, limit: number): Plan => ({
  sql: `SELECT v, at, ${headOf("coalesce(json_extract(content_json, '$.why'), '')")} AS why_head FROM ask_versions WHERE ask_id = ? AND v > ? ORDER BY v LIMIT ?`,
  params: [id, afterV, limit],
});
