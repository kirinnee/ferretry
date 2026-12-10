import { type AskFindParsed, AskQueryError, decodeCursor, queryHash } from '../../../contract/v2/index.ts';
import { ROW_COLUMNS } from './rows.ts';

/** A read: its SQL and parameters. The shape is chosen by the query, never by the caller's words. */
export interface Plan {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** A word search looks at most this many rows of the (already indexed, ordered) candidate set; A2 replaces it with FTS. */
export const SEARCH_WINDOW = 2_000;

const REFERENCE = /^[\^!]?(A[1-9][0-9]*)$/u;
const escapeLike = (text: string): string => text.replace(/[\\%_]/gu, '\\$&');

/** The ref a search names (`^A12`, `!A12`, `A12`), as its row number; `undefined` for words. */
export const searchedId = (search: string | undefined): number | undefined => {
  const id = search === undefined ? undefined : REFERENCE.exec(search.trim())?.[1];
  return id === undefined ? undefined : Number(id.slice(1));
};

/** A word search is the one query whose scan is bounded by {@link SEARCH_WINDOW} instead of by an index range alone. */
export const isWordSearch = (query: AskFindParsed): boolean =>
  query.search !== undefined && searchedId(query.search) === undefined;

interface Keyset {
  readonly urgency: number;
  readonly at: string;
  readonly id: number;
}

const keysetOf = (query: AskFindParsed): Keyset | undefined => {
  if (query.cursor === undefined) return undefined;
  const cursor = decodeCursor(query.cursor, queryHash(query));
  if (cursor === undefined) throw new AskQueryError('that cursor is not from this query: re-read the first page');
  const [urgency = '0', ...at] = String(cursor.k).split('|');
  return { urgency: Number(urgency), at: at.join('|'), id: Number(String(cursor.id).slice(1)) };
};

const ORDER = {
  at: 'raised_at, id',
  '-at': 'raised_at DESC, id DESC',
  '-urgency': 'urgency DESC, raised_at DESC, id DESC',
} as const;

interface Conditions {
  readonly where: string[];
  readonly params: unknown[];
}

/** The filters of a query that name an index range: states, kinds, scope and key (never the keyset, never the words). */
function conditionsOf(query: AskFindParsed, caller: string, now: string): Conditions {
  const where: string[] = [];
  const params: unknown[] = [];
  const states = query.state ?? ['open'];
  where.push(states.length === 1 ? 'state = ?' : `state IN (${states.map(() => '?').join(', ')})`);
  params.push(...states);
  if (query.type !== undefined) {
    where.push(`kind IN (${query.type.map(() => '?').join(', ')})`);
    params.push(...query.type);
  }
  const scope = query.in;
  if (scope === 'machine-own') where.push("about_kind = 'machine' AND from_ferret IS NULL");
  else if (scope === 'me') {
    where.push("waiting = 'owner' AND (snoozed_until IS NULL OR snoozed_until <= ?)");
    params.push(now);
  } else if (scope !== undefined && scope !== 'machine') {
    const colon = scope.indexOf(':');
    const kind = scope.slice(0, colon);
    const ref = scope.slice(colon + 1);
    if (kind === 'ferret') {
      // The ferret's own asks, and the asks ABOUT it: two index ranges (asks_ferret, asks_about), never one OR the planner cannot use.
      where.push(
        "id IN (SELECT id FROM asks WHERE from_ferret = ? UNION SELECT id FROM asks WHERE about_kind = 'ferret' AND about_ref = ?)",
      );
      params.push(ref, ref);
      // `+state` hides the column from the planner: it must drive from the two id lists (row lookups), not from a walk of every ask in the state.
      where[0] = `+${where[0] as string}`;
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

/**
 * One page of rows (`limit + 1`, so the caller sees whether more follow). Every shape names one of the indexes of
 * `schema.ts`: a state range ordered by time or urgency; a ferret, task or loop; the machine's own; one raise key; one id.
 * `caller` is whose raise keys `key` reads (they are the raiser's own).
 */
export function planFind(query: AskFindParsed, caller: string, now: string): Plan {
  const { where, params } = conditionsOf(query, caller, now);
  const wanted = searchedId(query.search);
  if (wanted !== undefined) {
    where.push('id = ?');
    params.push(wanted);
  }
  const after = keysetOf(query);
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
  const base = `SELECT ${ROW_COLUMNS} FROM asks WHERE ${where.join(' AND ')} ORDER BY ${order}`;
  if (!isWordSearch(query)) return { sql: `${base} LIMIT ?`, params: [...params, query.limit + 1] };
  const like = `%${escapeLike((query.search ?? '').toLowerCase())}%`;
  return {
    sql: `SELECT * FROM (${base} LIMIT ${SEARCH_WINDOW}) WHERE (lower(title) LIKE ? ESCAPE '\\' OR lower(summary) LIKE ? ESCAPE '\\') ORDER BY ${order} LIMIT ?`,
    params: [...params, like, like, query.limit + 1],
  };
}

/** The candidate set of a word search, counted up to one past its window: more than {@link SEARCH_WINDOW} means truncated. */
export function planSearchWindow(query: AskFindParsed, caller: string, now: string): Plan {
  const { where, params } = conditionsOf(query, caller, now);
  return {
    sql: `SELECT count(*) AS n FROM (SELECT 1 FROM asks WHERE ${where.join(' AND ')} LIMIT ${SEARCH_WINDOW + 1})`,
    params,
  };
}

/** Rows of `asks` by id, for a `since` delta (the ids come from `changes`, at most 200). */
export const planByIds = (ids: readonly number[]): Plan => ({
  sql: `SELECT ${ROW_COLUMNS} FROM asks WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY id LIMIT ${Math.max(1, ids.length)}`,
  params: ids,
});

export interface FeedScope {
  readonly ask?: number;
  readonly raiseKey?: string;
  readonly about?: { readonly kind: string; readonly ref: string | null };
}

/** The raiser's own answers after `afterSeq`, oldest first: `ask_acts_feed (raiser, seq)`, joined to `asks` by primary key only for `about`. */
export function planFeed(raiser: string, afterSeq: number, scope: FeedScope, limit: number): Plan {
  const where = ['a.raiser = ?', 'a.seq > ?'];
  const params: unknown[] = [raiser, afterSeq];
  if (scope.ask !== undefined) {
    where.push('a.ask_id = ?');
    params.push(scope.ask);
  }
  if (scope.raiseKey !== undefined) {
    where.push('a.raise_key = ?');
    params.push(scope.raiseKey);
  }
  const join = scope.about === undefined ? '' : ' JOIN asks k ON k.id = a.ask_id';
  if (scope.about !== undefined) {
    where.push('k.about_kind = ? AND k.about_ref IS ?');
    params.push(scope.about.kind, scope.about.ref);
  }
  return {
    sql: `SELECT a.answer_id, a.seq, a.ask_id, a.by, a.answer_json, a.at, a.raise_key FROM ask_acts a${join} WHERE ${where.join(' AND ')} ORDER BY a.seq LIMIT ?`,
    params: [...params, limit],
  };
}

export const CHILD_SQL = {
  tabs: 'SELECT tab, body FROM ask_tabs WHERE ask_id = ? ORDER BY ord LIMIT ? OFFSET ?',
  messages: 'SELECT seq, who, text, at FROM ask_messages WHERE ask_id = ? ORDER BY seq LIMIT ? OFFSET ?',
  versions: 'SELECT v, at, summary FROM ask_versions WHERE ask_id = ? ORDER BY v LIMIT ? OFFSET ?',
} as const;

/**
 * One ferret's board, whole rows (the agenda route needs the words a list never carries): its own asks and the asks ABOUT it, one state,
 * newest first, at most `limit`. The state and the limit sit INSIDE each arm, so each walks only its own `(…, state, raised_at, id)`
 * index range for at most `limit` rows: a long-lived ferret's closed history is never read past the page (`asks_ferret`, `asks_about`).
 * A row in both arms (a ferret's own ask about itself) is one row: `UNION` removes the repeat.
 */
export const planBoard = (ferret: string, state: 'open' | 'answered' | 'dismissed', limit: number): Plan => ({
  sql: `SELECT * FROM (SELECT * FROM asks WHERE from_ferret = ? AND state = ? ORDER BY raised_at DESC, id DESC LIMIT ?)
        UNION SELECT * FROM (SELECT * FROM asks WHERE about_kind = 'ferret' AND about_ref = ? AND state = ? ORDER BY raised_at DESC, id DESC LIMIT ?)
        ORDER BY raised_at DESC, id DESC LIMIT ?`,
  params: [ferret, state, limit, ferret, state, limit, limit],
});

/** Who dismissed each of these asks: the `dismiss` act each one has, by its primary key and `ask_acts_ask` (at most one per ask). */
export const planDismissers = (ids: readonly number[]): Plan => ({
  sql: `SELECT ask_id, by FROM ask_acts WHERE ask_id IN (${ids.map(() => '?').join(', ')}) AND effect = 'dismiss' LIMIT ?`,
  params: [...ids, ids.length],
});

/** The words one version of an ask kept (`ask_versions`, by primary key). */
export const planVersion = (id: number, version: number): Plan => ({
  sql: 'SELECT v, at, summary, content_json FROM ask_versions WHERE ask_id = ? AND v = ?',
  params: [id, version],
});
