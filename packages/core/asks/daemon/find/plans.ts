import { type AskFindParsed, type AskState, AskQueryError, decodeCursor, queryHash } from '../../contract/v2/index.ts';
import { type Plan, searchedId } from '../lib/store/queries.ts';
import { ROW_COLUMNS } from '../lib/store/rows.ts';

/**
 * How much of an ask's `why` a read takes (characters), so the reader can mask it and THEN cut the summary from it. The
 * stored `summary` is cut at write time: a secret the cut split would leave its prefix there, and the vault matches whole
 * values only. A read therefore never serves the stored summary; it masks this head and summarises the result.
 */
const WHY_HEAD = 2_048;

/** The list columns plus the head of `why` that a masked summary is built from. */
const FIND_COLUMNS = `${ROW_COLUMNS}, substr(why, 1, ${WHY_HEAD}) AS why_head`;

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
      where.push("waiting = 'owner' AND (snoozed_until IS NULL OR snoozed_until <= ?)");
      params.push(now);
    }
  } else if (scope !== undefined && scope !== 'machine') {
    const colon = scope.indexOf(':');
    const kind = scope.slice(0, colon);
    const ref = scope.slice(colon + 1);
    if (kind === 'ferret') {
      // The ferret's own asks and the asks ABOUT it: two index ranges (asks_ferret, asks_about), never one OR.
      where.push(
        "id IN (SELECT id FROM asks WHERE from_ferret = ? UNION SELECT id FROM asks WHERE about_kind = 'ferret' AND about_ref = ?)",
      );
      params.push(ref, ref);
    } else {
      where.push('about_kind = ? AND about_ref = ?');
      params.push(kind, ref);
    }
  }
  if (query.key !== undefined) {
    where.push('id = (SELECT ask_id FROM raise_keys WHERE raiser = ? AND raise_key = ?)');
    params.push(caller, query.key);
  }
  return { where, params };
}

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
 * one id), so the cost of a page is its size, not the size of the state or of the history behind it.
 */
export function planRange(
  query: AskFindParsed,
  state: AskState,
  caller: string,
  now: string,
  after?: Keyset,
  limit: number = query.limit + 1,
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
  const order = ORDER[query.sort];
  // Words are never matched here: that would search the RAW text (a prefix of a secret would find its ask). The reader
  // masks each row of this range and matches the masked text itself.
  return {
    sql: `SELECT ${FIND_COLUMNS} FROM asks WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`,
    params: [...params, limit],
  };
}

/**
 * The rows of a `since` delta: the changed ids (at most 50 a read: a row carries the head of its `why`) inside the query's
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

/** The next tab after `afterOrd`, ONE row (a tab body can be 64 KiB, so a page is built a row at a time). */
export const planTab = (id: number, afterOrd: number): Plan => ({
  sql: 'SELECT tab, ord, body FROM ask_tabs WHERE ask_id = ? AND ord > ? ORDER BY ord LIMIT 1',
  params: [id, afterOrd],
});

/** Whether a tab follows `ord`, without its body. */
export const planTabAfter = (id: number, ord: number): Plan => ({
  sql: 'SELECT ord FROM ask_tabs WHERE ask_id = ? AND ord > ? LIMIT 1',
  params: [id, ord],
});

/** Messages after `afterSeq` by the primary key `(ask_id, seq)`: a range, never an OFFSET. */
export const planMessages = (id: number, afterSeq: number, limit: number): Plan => ({
  sql: 'SELECT seq, who, text, at FROM ask_messages WHERE ask_id = ? AND seq > ? ORDER BY seq LIMIT ?',
  params: [id, afterSeq, limit],
});

/** Versions after `afterV` by the primary key `(ask_id, v)`. */
export const planVersions = (id: number, afterV: number, limit: number): Plan => ({
  sql: `SELECT v, at, substr(coalesce(json_extract(content_json, '$.why'), ''), 1, ${WHY_HEAD}) AS why_head FROM ask_versions WHERE ask_id = ? AND v > ? ORDER BY v LIMIT ?`,
  params: [id, afterV, limit],
});
