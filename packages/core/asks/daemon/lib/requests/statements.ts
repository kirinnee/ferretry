import type { Statement } from '@ferretry/kernel/worker-db';
import { NEVER_EXPIRES, REQUEST_ROW_SQL, type StoredRequest } from '../../../contract/v2/index.ts';
import type { Plan } from '../store/queries.ts';

/** An agenda that carries the request fields, as the join and the stack read it (columns of the object row and of its ask). */
export interface KeyedDb {
  readonly ask_id: number;
  readonly topic_id: number | null;
  readonly state: string;
  readonly version: number;
  readonly request_json: string | null;
  readonly expires_at: string | null;
  readonly expired_at: string | null;
  /** The ferret that raised the agenda (null when a daemon part or the owner did), and the answer it holds once answered. */
  readonly from_ferret: string | null;
  readonly answer_json: string | null;
}

/** The most agendas one key lists (the oldest first: the Request that was there before anyone shadowed its key). */
const KEYED_LIMIT = 20;

/** Which live rows of a key a caller sees: see {@link planKeyed}. */
export type KeyedScope = 'any' | 'part' | 'holder';

const SCOPE_SQL: Readonly<Record<KeyedScope, string>> = {
  any: '',
  part: ' AND a.from_ferret IS NULL',
  holder: " AND (a.from_ferret IS NULL OR json_extract(r.request_json, '$.promotedBy') IS NOT NULL)",
};

/**
 * The LIVE agendas that hold a problem key (open or answered, default not applied, not ended, not past its expiry), oldest first
 * (`ask_requests_problem`, joined to its ask and its object by primary key). `scope` says which rows the caller may see, IN THE QUERY, so
 * older rows it may not join cannot push the one it may past the limit:
 * - `any`: every live row (a ferret, which then asks its own party rules);
 * - `part`: only rows a daemon part raised (the SQL spelling of `daemonMayJoin`);
 * - `holder`: a part's rows and a lead's promotions, the rows that hold the key in the owner's Requests (a promotion's own check).
 */
export const planKeyed = (problemKey: string, now: string, scope: KeyedScope = 'any'): Plan => ({
  sql: `SELECT r.ask_id, o.topic_id, a.state, a.version, r.request_json, r.expires_at, r.expired_at, a.from_ferret, a.answer_json
        FROM ask_requests r INDEXED BY ask_requests_problem JOIN asks a ON a.id = r.ask_id JOIN ask_objects o ON o.ask_id = r.ask_id
        WHERE r.problem_key = ? AND a.state IN ('open', 'answered') AND r.expired_at IS NULL AND r.expires_at > ?
          AND json_extract(r.request_json, '$.ended') IS NULL${SCOPE_SQL[scope]}
        ORDER BY r.ask_id ASC LIMIT ${KEYED_LIMIT}`,
  params: [problemKey, now],
});

/** The Requests the owner is asked to answer, soonest expiry first (`ask_requests_stack`). */
export const planOpenRequests = (limit: number): Plan => ({
  sql: `SELECT r.ask_id, o.topic_id, a.state, a.version, r.request_json, r.expires_at, r.expired_at, a.from_ferret, a.answer_json, a.title, a.urgency
        FROM ask_requests r INDEXED BY ask_requests_stack JOIN asks a ON a.id = r.ask_id JOIN ask_objects o ON o.ask_id = r.ask_id
        WHERE r.place = 'request' AND a.state = 'open' ORDER BY r.expires_at, r.ask_id LIMIT ?`,
  params: [limit],
});

/**
 * The open agendas whose Request has run out of time and has not had its default applied (`ask_requests_expiry`). A round still ANSWERING
 * is not due: its owner's answer is with the raiser, and a row stuck there must never hold the head of this plan, so one dead raiser cannot
 * starve every later Request's expiry (see {@link planStuckRequests}, which frees such rows on their own, bounded).
 */
export const planDueRequests = (now: string, limit: number): Plan => ({
  sql: `SELECT r.ask_id FROM ask_requests r INDEXED BY ask_requests_expiry JOIN asks a ON a.id = r.ask_id JOIN ask_objects o ON o.ask_id = r.ask_id
        WHERE r.expires_at <= ? AND r.expired_at IS NULL AND a.state = 'open' AND o.answering IS NULL ORDER BY r.expires_at, r.ask_id LIMIT ?`,
  params: [now, limit],
});

/**
 * The OLDEST past-expiry Request of each raiser whose round is still answering: one try per raiser per sweep, so a raiser that never
 * answers costs one attempt (not one per stuck row), and the other raisers' rows are reached whatever its pile looks like.
 */
export const planStuckRequests = (now: string, limit: number): Plan => ({
  sql: `SELECT min(r.ask_id) AS ask_id FROM ask_requests r INDEXED BY ask_requests_expiry JOIN asks a ON a.id = r.ask_id JOIN ask_objects o ON o.ask_id = r.ask_id
        WHERE r.expires_at <= ? AND r.expired_at IS NULL AND a.state = 'open' AND o.answering IS NOT NULL
        GROUP BY a.raiser ORDER BY min(r.ask_id) LIMIT ?`,
  params: [now, limit],
});

/**
 * The same recovery for a Request that NEVER expires: its default is never applied (neither this plan nor {@link planDueRequests} lists it
 * for that), but a round of it left ANSWERING must still be settled with its raiser, or the owner's yes covers it for ever. EVERY such round
 * (oldest answer first, one chunk per sweep) is tried on its own, never one per raiser: one silent application must not hide the answers
 * behind it. `settleOverdue` itself leaves a young one alone.
 */
export const planStuckNeverRequests = (now: string, limit: number): Plan => ({
  sql: `SELECT r.ask_id AS ask_id FROM ask_requests r INDEXED BY ask_requests_expiry JOIN asks a ON a.id = r.ask_id JOIN ask_objects o ON o.ask_id = r.ask_id
        WHERE r.expires_at = ? AND r.expired_at IS NULL AND a.state = 'open' AND o.answering IS NOT NULL AND json_extract(o.answering, '$.at') <= ?
        ORDER BY json_extract(o.answering, '$.at'), r.ask_id LIMIT ?`,
  params: [NEVER_EXPIRES, now, limit],
});

/** The last urgent push about this problem, whichever Request it was for. */
export const planLastPush = (problemKey: string): Plan => ({
  sql: 'SELECT max(pushed_at) AS last FROM ask_requests INDEXED BY ask_requests_problem WHERE problem_key = ?',
  params: [problemKey],
});

const columns = (next: StoredRequest) => [JSON.stringify(next), next.place, next.expiresAt, next.problemKey];

/** A new agenda's Request fields: the one row of `ask_requests`, written in the transaction that writes the agenda. */
export const insertRequest = (id: number, next: StoredRequest): Statement => ({
  sql: 'INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, ?, ?, ?)',
  params: [id, ...columns(next)],
  expectChanges: 1,
});

/**
 * Writes the request fields over the ones a reader saw (`previous`, null when the agenda had none): a Request somebody moved first changes no
 * row. An agenda with none gets its row now (a lead's promotion of a ferret's raise), once.
 */
export const setRequest = (id: number, previous: string | null, next: StoredRequest): Statement =>
  previous === null
    ? {
        sql: `INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key)
              SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM ask_requests WHERE ask_id = ?)`,
        params: [id, ...columns(next), id],
        expectChanges: 1,
      }
    : {
        sql: `UPDATE ask_requests SET request_json = ?, place = ?, expires_at = ?, problem_key = ?
              WHERE ask_id = ? AND request_json = ?`,
        params: [...columns(next), id, previous],
        expectChanges: 1,
      };

/**
 * The Requests an older build ended and left OPEN in the Inbox, found from the open rows (read once per process, so it needs no index of its
 * own). Only what the program raised: a ferret's row with a request block is an item and stays. A round still ANSWERING comes last and is not
 * closed: its owner's answer is with the raiser.
 */
export const planEndedOpenRequests = (limit: number): Plan => ({
  sql: `SELECT a.id AS ask_id, o.answering IS NOT NULL AS answering
        FROM asks a CROSS JOIN ask_requests r ON r.ask_id = a.id JOIN ask_objects o ON o.ask_id = a.id
        WHERE a.state = 'open' AND r.expired_at IS NOT NULL AND ${REQUEST_ROW_SQL} ORDER BY answering, a.id LIMIT ?`,
  params: [limit],
});

/** The default was applied, and the row says so (`next.place`: where it stands from now on). Applies once: a row already marked changes nothing and refuses the transaction. */
export const stampExpired = (id: number, at: string, next: StoredRequest): Statement => ({
  sql: 'UPDATE ask_requests SET request_json = ?, place = ?, expired_at = ? WHERE ask_id = ? AND expired_at IS NULL',
  params: [JSON.stringify(next), next.place, at, id],
  expectChanges: 1,
});

export const stampPush = (id: number, at: string): Statement => ({
  sql: 'UPDATE ask_requests SET pushed_at = ? WHERE ask_id = ?',
  params: [at, id],
  expectChanges: 1,
});
