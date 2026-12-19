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
}

/** The newest agenda that holds a problem key (`ask_objects_problem`, joined to its ask by primary key). */
export const planKeyed = (problemKey: string): Plan => ({
  sql: `SELECT o.ask_id, o.topic_id, a.state, a.version, o.request_json, o.expires_at, o.expired_at
        FROM ask_objects o INDEXED BY ask_objects_problem JOIN asks a ON a.id = o.ask_id
        WHERE o.problem_key = ? ORDER BY o.ask_id DESC LIMIT 1`,
  params: [problemKey],
});

/** The Requests the owner is asked to answer, soonest expiry first (`ask_objects_requests`). */
export const planOpenRequests = (limit: number): Plan => ({
  sql: `SELECT o.ask_id, o.topic_id, a.state, a.version, o.request_json, o.expires_at, o.expired_at, a.title, a.urgency
        FROM ask_objects o INDEXED BY ask_objects_requests JOIN asks a ON a.id = o.ask_id
        WHERE o.place = 'request' AND a.state = 'open' ORDER BY o.expires_at, o.ask_id LIMIT ?`,
  params: [limit],
});

/** The open agendas whose Request has run out of time and has not had its default applied (`ask_objects_expiry`). */
export const planDueRequests = (now: string, limit: number): Plan => ({
  sql: `SELECT o.ask_id FROM ask_objects o INDEXED BY ask_objects_expiry JOIN asks a ON a.id = o.ask_id
        WHERE o.expires_at <= ? AND o.expired_at IS NULL AND a.state = 'open' ORDER BY o.expires_at, o.ask_id LIMIT ?`,
  params: [now, limit],
});

/** The last urgent push about this problem, whichever Request it was for. */
export const planLastPush = (problemKey: string): Plan => ({
  sql: 'SELECT max(pushed_at) AS last FROM ask_objects INDEXED BY ask_objects_problem WHERE problem_key = ?',
  params: [problemKey],
});

/** Writes the request fields over the ones a reader saw (`previous`, null when there were none): a Request somebody moved first changes no row. */
export const setRequest = (id: number, previous: string | null, next: StoredRequest): Statement => ({
  sql: `UPDATE ask_objects SET request_json = ?, place = ?, expires_at = ?, problem_key = ?
        WHERE ask_id = ? AND request_json IS ?`,
  params: [JSON.stringify(next), next.place, next.expiresAt, next.problemKey, id, previous],
  expectChanges: 1,
});

/** The default was applied: the Request is in the Inbox and says so. Applies once: a row already marked changes nothing and refuses the transaction. */
export const stampExpired = (id: number, at: string, next: StoredRequest): Statement => ({
  sql: "UPDATE ask_objects SET request_json = ?, place = 'inbox', expired_at = ? WHERE ask_id = ? AND expired_at IS NULL",
  params: [JSON.stringify(next), at, id],
  expectChanges: 1,
});

export const stampPush = (id: number, at: string): Statement => ({
  sql: 'UPDATE ask_objects SET pushed_at = ? WHERE ask_id = ?',
  params: [at, id],
  expectChanges: 1,
});
