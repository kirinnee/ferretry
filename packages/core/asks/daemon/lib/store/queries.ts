import { chatOfSql } from '../chats/statements.ts';
import type { AskFindParsed } from '../../../contract/v2/index.ts';

/** A read: its SQL and parameters. The shape is chosen by the query, never by the caller's words. */
export interface Plan {
  readonly sql: string;
  readonly params: readonly unknown[];
  /** A read that must answer sooner than the worker's own deadline (a search): late, it fails like any unavailable read. */
  readonly deadlineMs?: number;
}

/** A word search looks at most this many rows of the (already indexed, ordered) candidate set; A2 replaces it with FTS. */
export const SEARCH_WINDOW = 2_000;

const REFERENCE = /^\^?(A[1-9][0-9]*)$/u;

/** The ref a search names (`^A12`, `A12`), as its row number; `undefined` for words. */
export const searchedId = (search: string | undefined): number | undefined => {
  const id = search === undefined ? undefined : REFERENCE.exec(search.trim())?.[1];
  return id === undefined ? undefined : Number(id.slice(1));
};

/** A word search is the one query whose scan is bounded by {@link SEARCH_WINDOW} instead of by an index range alone. */
export const isWordSearch = (query: AskFindParsed): boolean =>
  query.search !== undefined && searchedId(query.search) === undefined;

/** One ask's whole row by its number (the read `AsksStorePort.ask` makes, as a plan a transaction of reads can carry). */
export const planAskRow = (id: number): Plan => ({
  sql: `SELECT asks.*, ${chatOfSql('asks.id')} AS chat FROM asks WHERE id = ? LIMIT 1`,
  params: [id],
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

/**
 * One ferret's board, whole rows (the agenda route needs the words a list never carries): its own asks and the asks ABOUT it, one state,
 * newest first, at most `limit`. The state and the limit sit INSIDE each arm, so each walks only its own `(…, state, raised_at, id)`
 * index range for at most `limit` rows: a long-lived ferret's closed history is never read past the page (`asks_ferret`, `asks_about`).
 * A row in both arms (a ferret's own ask about itself) is one row: `UNION` removes the repeat.
 */
export const planBoard = (ferret: string, state: 'open' | 'answered' | 'dismissed', limit: number): Plan => ({
  sql: `SELECT * FROM (SELECT * FROM asks WHERE from_ferret = ? AND state = ? AND kind NOT IN ('topic', 'agenda') ORDER BY raised_at DESC, id DESC LIMIT ?)
        UNION SELECT * FROM (SELECT * FROM asks WHERE about_kind = 'ferret' AND about_ref = ? AND state = ? AND kind NOT IN ('topic', 'agenda') ORDER BY raised_at DESC, id DESC LIMIT ?)
        ORDER BY raised_at DESC, id DESC LIMIT ?`,
  params: [ferret, state, limit, ferret, state, limit, limit],
});

/** Who dismissed each of these asks: the `dismiss` act each one has, by its primary key and `ask_acts_ask` (at most one per ask). */
export const planDismissers = (ids: readonly number[]): Plan => ({
  sql: `SELECT ask_id, by FROM ask_acts WHERE ask_id IN (${ids.map(() => '?').join(', ')}) AND effect = 'dismiss' LIMIT ?`,
  params: [...ids, ids.length],
});

/**
 * Who closed each of these items by the line of their close (`tidy`, kind `closed`: a lead that put away an item of a ferret below it, which ends
 * as `withdrawn`): the fact counts only while the item is still at the version the close made. By primary key; at most one row per ask.
 */
export const planClosers = (ids: readonly number[]): Plan => ({
  sql: `SELECT a.id AS ask_id, json_extract(v.content_json, '$.tidy.by') AS by
          FROM asks a JOIN ask_versions v ON v.ask_id = a.id AND v.v = (SELECT max(w.v) FROM ask_versions w WHERE w.ask_id = a.id)
         WHERE a.id IN (${ids.map(() => '?').join(', ')}) AND a.state = 'archived' AND a.close_reason = 'withdrawn'
           AND json_extract(v.content_json, '$.tidy.kind') = 'closed' AND json_extract(v.content_json, '$.tidy.v') = a.version LIMIT ?`,
  params: [...ids, ids.length],
});

/** The words one version of an ask kept (`ask_versions`, by primary key). */
export const planVersion = (id: number, version: number): Plan => ({
  sql: 'SELECT v, at, summary, content_json FROM ask_versions WHERE ask_id = ? AND v = ?',
  params: [id, version],
});

/**
 * The reason a closer gave, per closed ask: the LAST message of the ask when it is stamped with the close (`close` writes it in
 * the closing commit, after any other, for whoever closed: the raiser, the owner or a lead dismissing). By `asks` primary key,
 * `ask_messages` primary key (`ask_id`, `seq`): no scan.
 */
export const planCloseNotes = (ids: readonly number[]): Plan => ({
  sql: `SELECT a.id AS ask_id, m.text AS text FROM asks a
        JOIN ask_messages m ON m.ask_id = a.id AND m.seq = (SELECT MAX(seq) FROM ask_messages WHERE ask_id = a.id)
        WHERE a.id IN (${ids.map(() => '?').join(', ')}) AND a.close_reason IS NOT NULL AND m.at = a.closed_at LIMIT ?`,
  params: [...ids, ids.length],
});

/**
 * The tabs of one ask, in order, WITHOUT their bodies (name and length in BYTES): a body is read in parts, see {@link planTabPart}.
 * The length is of the stored bytes, never of the text: a text function stops at a NUL character a stored body may hold.
 */
export const planTabHeads = (id: number, limit: number): Plan => ({
  sql: 'SELECT tab, ord, length(CAST(body AS BLOB)) AS len FROM ask_tabs WHERE ask_id = ? ORDER BY ord LIMIT ?',
  params: [id, limit],
});

/**
 * `size` BYTES from the 1-based byte `from` of the body of the tab at position `at` (0 is the first) of one ask, as hex (two characters
 * a byte, so the JSON of a part is its own size doubled and a NUL in the body travels as `00`). Parts are joined as bytes and decoded
 * once (see `decodeTabParts`), so a part may end inside a character.
 */
export const planTabPart = (id: number, at: number, from: number, size: number): Plan => ({
  sql: 'SELECT hex(substr(CAST(body AS BLOB), ?, ?)) AS part FROM ask_tabs WHERE ask_id = ? ORDER BY ord LIMIT 1 OFFSET ?',
  params: [from, size, id, at],
});

/** The kinds a near check compares: a ferret's question or update. A notice, an approval, an input, a task and a review are never compared. */
const NEAR_KINDS = "('choice', 'yesno', 'form', 'reply')";
const NEAR_COLUMNS = 'SELECT id, kind, title, why, from_ferret, about_kind, about_ref FROM asks';

/** The open items a ferret raised (index `asks_ferret`), newest first, at most `limit`. */
export const planNearOwn = (ferret: string, limit: number): Plan => ({
  sql: `${NEAR_COLUMNS} WHERE from_ferret = ? AND raised_by = 'agent' AND raise_key IS NULL AND state = 'open' AND kind IN ${NEAR_KINDS} ORDER BY raised_at DESC LIMIT ?`,
  params: [ferret, limit],
});

/** One row when the owner wrote on this ask or answered it: what they said there was said to its ferret. A bare press on a Got it says nothing; a form they filled in does, also after its ferret made a Got it of the item. */
export const planOwnerSpoke = (id: number): Plan => ({
  sql: `SELECT 1 AS n WHERE EXISTS (SELECT 1 FROM ask_messages WHERE ask_id = ?1 AND (who = 'host' OR who LIKE 'device:%'))
          OR EXISTS (SELECT 1 FROM ask_acts WHERE ask_id = ?1 AND (by = 'host' OR by LIKE 'device:%')
            AND NOT (effect = 'done' AND json_extract(answer_json, '$.values') IS NULL AND EXISTS (SELECT 1 FROM ask_objects WHERE ask_id = ?1 AND action = 'got-it')))`,
  params: [id],
});
/** What a lead reads that would close or join such an item of a ferret below it. */
export const OWNER_SPOKE = 'holds words of the owner to its ferret: only that ferret or the owner closes or joins it';

/** The newest version row of an ask (primary key `(ask_id, v)`, read from its end): where a finished item's fact lives. An answer or an archive moves `asks.version` with no row, so the version column is not asked. */
export const planLastVersion = (id: number): Plan => ({
  sql: 'SELECT content_json FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1',
  params: [id],
});
