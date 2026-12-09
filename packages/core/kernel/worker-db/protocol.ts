/**
 * The wire between a plugin's daemon half (main thread) and its database worker, and the limits both ends keep.
 *
 * A call is one message out and one answer back; the main thread only encodes and decodes. Every failure is a typed
 * `DbFailure`, never a throw and never a wait without a bound.
 */
import type { Result } from '@ferretry/std';
import type { StateDamage } from '../contract/index.ts';

export const DB_LIMITS = {
  /** A call that is not answered by then answers `timeout` (the worker is NOT freed: bun:sqlite is synchronous). */
  deadlineMs: 2_000,
  /** Opening a file (format check, WAL) may take longer than a call. */
  openDeadlineMs: 10_000,
  /** A point read's answer, in JSON bytes. */
  pointCapBytes: 1024 * 1024,
  /** A page read's answer, in JSON bytes. */
  pageCapBytes: 256 * 1024,
  /** Calls posted and not yet answered, per database; the next one answers `busy` at once. */
  queueMax: 64,
  /** Rows one sweep transaction removes. */
  sweepChunk: 500,
  /** How long `requests` and `changes` rows are kept. */
  retentionMs: 7 * 24 * 60 * 60 * 1000,
} as const;

export type DbFailure =
  | { readonly kind: 'timeout' }
  | { readonly kind: 'too-large'; readonly bytes: number; readonly cap: number }
  | { readonly kind: 'busy' }
  /** The same caller and request id arrived with another digest: answer 409. */
  | { readonly kind: 'conflict'; readonly caller: string; readonly requestId: string }
  /** The file is in another format or unreadable: the kernel's damage path, never a silent wipe. */
  | { readonly kind: 'damaged'; readonly damage: StateDamage }
  | { readonly kind: 'failed'; readonly message: string };

export type DbResult<T> = Result<T, DbFailure>;

export interface Statement {
  readonly sql: string;
  readonly params?: readonly unknown[];
}

export interface RequestStamp {
  /** Who is asking: a request id is only meaningful per caller. */
  readonly caller: string;
  readonly requestId: string;
  /** A digest of the payload; the same id with another digest is a conflict. */
  readonly digest: string;
  /** What a replay of this request answers (JSON text). */
  readonly result: string;
}

export interface ChangeMark {
  readonly entity: string;
  readonly id: string;
  readonly tombstone: boolean;
}

export interface OutboxEffect {
  /** The downstream idempotency key. */
  readonly effectId: string;
  readonly kind: string;
  readonly payload: string;
}

export interface Mutation {
  readonly request?: RequestStamp;
  readonly statements: readonly Statement[];
  readonly changes?: readonly ChangeMark[];
  readonly outbox?: readonly OutboxEffect[];
}

export interface MutationAnswer {
  /** True when an earlier call with the same caller, id and digest had already run: nothing was written now. */
  readonly replayed: boolean;
  /** The stored result of that request (absent for a mutation with no request stamp). */
  readonly result?: string;
  /** The newest `changes` version after this call. */
  readonly version: number;
}

export interface LeasedEffect {
  readonly effectId: string;
  readonly kind: string;
  readonly payload: string;
  readonly attempts: number;
  readonly leaseUntil: number;
}

export interface ChangeRow {
  readonly version: number;
  readonly entity: string;
  readonly id: string;
  readonly tombstone: boolean;
  readonly at: number;
}

export interface ChangesAnswer {
  readonly rows: readonly ChangeRow[];
  /** The cursor is older than what is kept: the reader must list the open entities again. */
  readonly reset: boolean;
  readonly version: number;
}

export interface SweepAnswer {
  readonly deleted: number;
  /** A full chunk went: call again. */
  readonly more: boolean;
}

export type DbRequest =
  | { readonly op: 'read'; readonly sql: string; readonly params: readonly unknown[]; readonly shape: 'point' | 'page' }
  | { readonly op: 'mutate'; readonly mutation: Mutation }
  | { readonly op: 'claim'; readonly limit: number; readonly leaseMs: number }
  | { readonly op: 'complete'; readonly effectId: string }
  | { readonly op: 'changes'; readonly since: number; readonly limit: number }
  | { readonly op: 'sweep' };

/** Every request carries `at`, the caller's clock: the worker keeps no clock of its own. */
export type WireRequest = { readonly id: number; readonly at: number } & DbRequest;

export type WireReply =
  | { readonly kind: 'ready'; readonly failure?: DbFailure }
  | { readonly kind: 'answer'; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly kind: 'answer'; readonly id: number; readonly ok: false; readonly failure: DbFailure };

/** Thrown inside an operation to answer a typed failure from within a transaction (it rolls back). */
export class OpFailure extends Error {
  constructor(readonly failure: DbFailure) {
    super(failure.kind);
    this.name = 'OpFailure';
  }
}
