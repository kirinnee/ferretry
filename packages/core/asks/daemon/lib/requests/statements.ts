import type { Statement } from '@ferretry/kernel/worker-db';
import type { StoredRequest } from '../../../contract/v2/index.ts';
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

/**
 * The LIVE agendas that hold a problem key (open or answered, default not applied, not ended, not past its expiry), oldest first
 * (`ask_requests_problem`, joined to its ask and its object by primary key). `daemonOnly` keeps only the rows a daemon part may join (see
 * `daemonMayJoin`: raised by a part or promoted by a lead) IN THE QUERY, so ferret rows older than a part's own Request cannot push it past the limit.
 */
export const planKeyed = (problemKey: string, now: string, daemonOnly = false): Plan => ({
  sql: `SELECT r.ask_id, o.topic_id, a.state, a.version, r.request_json, r.expires_at, r.expired_at, a.from_ferret, a.answer_json
        FROM ask_requests r INDEXED BY ask_requests_problem JOIN asks a ON a.id = r.ask_id JOIN ask_objects o ON o.ask_id = r.ask_id
        WHERE r.problem_key = ? AND a.state IN ('open', 'answered') AND r.expired_at IS NULL AND r.expires_at > ?
          AND json_extract(r.request_json, '$.ended') IS NULL${
            daemonOnly ? " AND (a.from_ferret IS NULL OR json_extract(r.request_json, '$.promotedBy') IS NOT NULL)" : ''
          }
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

/** The open agendas whose Request has run out of time and has not had its default applied (`ask_requests_expiry`). */
export const planDueRequests = (now: string, limit: number): Plan => ({
  sql: `SELECT r.ask_id FROM ask_requests r INDEXED BY ask_requests_expiry JOIN asks a ON a.id = r.ask_id
        WHERE r.expires_at <= ? AND r.expired_at IS NULL AND a.state = 'open' ORDER BY r.expires_at, r.ask_id LIMIT ?`,
  params: [now, limit],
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

/** The default was applied: the Request is in the Inbox and says so. Applies once: a row already marked changes nothing and refuses the transaction. */
export const stampExpired = (id: number, at: string, next: StoredRequest): Statement => ({
  sql: "UPDATE ask_requests SET request_json = ?, place = 'inbox', expired_at = ? WHERE ask_id = ? AND expired_at IS NULL",
  params: [JSON.stringify(next), at, id],
  expectChanges: 1,
});

export const stampPush = (id: number, at: string): Statement => ({
  sql: 'UPDATE ask_requests SET pushed_at = ? WHERE ask_id = ?',
  params: [at, id],
  expectChanges: 1,
});
