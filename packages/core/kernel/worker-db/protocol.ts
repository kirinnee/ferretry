/**
 * The wire between a plugin's daemon half (main thread) and its database worker, and the limits both ends keep.
 *
 * A call is one message out and one answer back; the main thread only encodes and decodes. Every failure is a typed
 * `DbFailure`, never a throw and never a wait without a bound.
 */
import type { Result } from '@ferretry/std';
import type { StateDamage } from '../contract/index.ts';
import type { LedgerReceipt } from '../contract/http.ts';

export const DB_LIMITS = {
  /** A call that is not answered by then answers `timeout` (the worker is NOT freed: bun:sqlite is synchronous). */
  deadlineMs: 2_000,
  /** Opening a file (format check, WAL) may take longer than a call. A schema tail is NOT built inside it (CORE-78). */
  openDeadlineMs: 10_000,
  /** One appended schema statement (a `CREATE INDEX` over a big table) may build this long; past it the worker is treated as stuck and restarted. A native sqlite call cannot be stopped, so the old thread may keep building and hold the file for longer than the restart's bounded wait for its exit (`exitDeadlineMs`): the next worker may find it busy and is retried with the normal backoff (declared GAP, docs/upgrade-step.md). */
  tailDeadlineMs: 30 * 60 * 1000,
  /** A point read's answer, in JSON bytes. */
  pointCapBytes: 1024 * 1024,
  /** A page read's answer, in JSON bytes. */
  pageCapBytes: 256 * 1024,
  /** The most reads one `readTx` carries: each is capped as its own read, so the whole is bounded by this many of them. */
  readTxSteps: 32,
  /** The most JSON bytes ANY answer carries back to the main thread (reads have their own, lower caps). */
  answerCapBytes: 1024 * 1024,
  /** A stored request `result` and an outbox `payload`, in bytes: refused (`too-large`) at write. */
  writeCapBytes: 256 * 1024,
  /** The `RETURNING` rows one mutation may carry back, in JSON bytes: over it the mutation rolls back, `too-large`. */
  returningCapBytes: 256 * 1024,
  /** Tries an outbox effect gets before it is moved to `dead` and no longer claimed. */
  maxAttempts: 10,
  /** The oldest unanswered call this many deadlines old restarts the worker (it answers in order, so it is stuck). */
  watchdogDeadlines: 5,
  /**
   * How long `close()` waits for the worker to say `closed`, and then how long for the thread to really end (CORE-80);
   * each bound is its own, and a miss stops waiting, never the close. A statement already inside sqlite cannot be
   * interrupted, so a thread that outlasts it may still hold the file (declared GAP, docs/upgrade-step.md).
   */
  closeDeadlineMs: 2_000,
  exitDeadlineMs: 2_000,
  /** The restart backoff: the first restart is at once, then 250 ms doubling up to this (kept across restarts while workers keep dying quickly). */
  restartBackoffMaxMs: 30_000,
  /** A worker that ended within this long of opening is a quick death: it counts as a failed attempt, so the backoff keeps growing. One that lived this long resets it. */
  restartStableMs: 30_000,
  /** Quick deaths in a row after which the store stops restarting and is `down` (the doctor fails it). */
  restartQuickDeaths: 5,
  /** A restart is told to the log at most this often (the stop is always told). */
  restartLogEveryMs: 60_000,
  /** A store that is `down` tries to open again this often (one attempt a tick), so it never stays down until the daemon restarts. */
  downRetryMs: 300_000,
  /** Calls posted and not yet answered, per database; the next one answers `busy` at once. */
  queueMax: 64,
  /** Rows one sweep transaction removes. */
  sweepChunk: 500,
  /** How long `requests` and `changes` rows are kept. */
  retentionMs: 7 * 24 * 60 * 60 * 1000,
} as const;

/** The caller name of a write the store makes for itself (no outside caller): its request id is deterministic. */
export const SELF_CALLER = 'self';

export type DbFailure =
  | { readonly kind: 'timeout' }
  | { readonly kind: 'too-large'; readonly bytes: number; readonly cap: number }
  | { readonly kind: 'busy' }
  /** The same caller and request id arrived with another digest: answer 409. */
  | { readonly kind: 'conflict'; readonly caller: string; readonly requestId: string }
  /** A caller already holds as many request ids as one caller may (`ONCE_CAPS`): on a `mutate` the id is new, so nothing ran; on a `settle` the result would push its kept bytes over the budget. */
  | { readonly kind: 'caller-full'; readonly caller: string; readonly rows: number; readonly bytes: number }
  /** A guarded statement (`expectChanges`) changed another number of rows: the whole mutation rolled back. */
  | { readonly kind: 'stale'; readonly statement: number; readonly expected: number; readonly changes: number }
  /** The effect is no longer this holder's (its lease ran out and another claim took it, or it is gone). */
  | { readonly kind: 'lease-lost'; readonly effectId: string }
  /** The file is in another format or unreadable: the kernel's damage path, never a silent wipe. */
  | { readonly kind: 'damaged'; readonly damage: StateDamage }
  /**
   * The file is being upgraded to its new format (CORE-76b): nothing ran and nothing was stored, so a retry with the
   * same request id is safe once it is done. `percent` is how far the backfill has got (0-99); it is ABSENT while an
   * appended schema statement builds (CORE-78: a `CREATE INDEX` has no cheap progress).
   */
  | { readonly kind: 'upgrading'; readonly percent?: number }
  | { readonly kind: 'failed'; readonly message: string };

export type DbResult<T> = Result<T, DbFailure>;

export interface Statement {
  readonly sql: string;
  readonly params?: readonly unknown[];
  /**
   * A guarded write: the statement must change exactly this many rows (an `UPDATE … WHERE rev = ?` that lost a race
   * changes 0). Any other count answers `stale` and the whole mutation rolls back, request row included.
   */
  readonly expectChanges?: number;
  /** The statement carries `RETURNING`: its rows come back in the answer (bounded by `returningCapBytes`). */
  readonly returning?: boolean;
}

export interface RequestStamp {
  /** Who is asking: a request id is only meaningful per caller. */
  readonly caller: string;
  readonly requestId: string;
  /** A digest of the payload (`requestDigest`); the same id with another digest is a conflict. */
  readonly digest: string;
  /** What a replay of this request answers (JSON text, ≤ `writeCapBytes`). */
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
  /** JSON text, ≤ `writeCapBytes`. */
  readonly payload: string;
}

export interface Mutation {
  /** Every write names its request; a write the store makes for itself uses `SELF_CALLER` and a deterministic id. */
  readonly request: RequestStamp;
  readonly statements: readonly Statement[];
  readonly changes?: readonly ChangeMark[];
  readonly outbox?: readonly OutboxEffect[];
}

export interface StatementAnswer {
  /** Rows the statement changed (for a `returning` statement: the rows it returned). */
  readonly changes: number;
  readonly rows?: readonly unknown[];
}

export interface MutationAnswer {
  /** True when an earlier call with the same caller, id and digest had already run: nothing was written now. */
  readonly replayed: boolean;
  /** The stored result of that request. */
  readonly result: string;
  /** The `changes` version this request's answer carried the first time (a replay returns the same one). */
  readonly version: number;
  /** One entry per statement, in order; empty on a replay (nothing ran). */
  readonly statements: readonly StatementAnswer[];
  /** Names the caller and id this call recorded (or found recorded); absent for the store's own `SELF_CALLER` writes. */
  readonly receipt?: LedgerReceipt;
}

export interface LeasedEffect {
  readonly effectId: string;
  readonly kind: string;
  readonly payload: string;
  /** Tries so far, this one included: also the lease token `complete` and `release` must hand back. */
  readonly attempts: number;
  readonly leaseUntil: number;
}

export interface ClaimAnswer {
  readonly effects: readonly LeasedEffect[];
  /** Effects that ran out of tries: never claimed again. */
  readonly dead: number;
}

export interface ReleaseAnswer {
  /** The effect was moved to `dead` by this release (its tries are used up). */
  readonly dead: boolean;
  readonly deadTotal: number;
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

/** One backfill batch: `done` when the last transaction (format, hash, cursor row gone) has committed. */
export interface UpgradeAnswer {
  readonly done: boolean;
  /** Rows this batch updated. */
  readonly rows: number;
  readonly percent: number;
}

/** One appended schema statement built (CORE-78): `done` when none is left. */
export interface TailAnswer {
  readonly done: boolean;
  /** Statements still to build. */
  readonly remaining: number;
}

export interface SweepAnswer {
  readonly deleted: number;
  /** A full chunk went: call again. */
  readonly more: boolean;
}

/** One read of a {@link DbRequest} `readTx`: its statement, its parameters and the cap it answers under. */
export interface ReadStep {
  readonly sql: string;
  readonly params: readonly unknown[];
  readonly shape: 'point' | 'page';
}

export type DbRequest =
  | { readonly op: 'read'; readonly sql: string; readonly params: readonly unknown[]; readonly shape: 'point' | 'page' }
  | { readonly op: 'readTx'; readonly steps: readonly ReadStep[] }
  | { readonly op: 'mutate'; readonly mutation: Mutation }
  | { readonly op: 'claim'; readonly limit: number; readonly leaseMs: number; readonly maxAttempts: number }
  | { readonly op: 'complete'; readonly effectId: string; readonly leaseToken: number }
  | {
      readonly op: 'release';
      readonly effectId: string;
      readonly leaseToken: number;
      readonly retryAt: number;
      readonly maxAttempts: number;
    }
  | { readonly op: 'changes'; readonly since: number; readonly limit: number }
  /**
   * Ends or rewrites ONE request row without writing a new one: `result` replaces what a repeat answers (the kernel's
   * receipts settle an `in-flight` row this way), `null` forgets the row (an id released after a refusal). `digest`, when
   * given, must match the row's, so a different request's row is never touched. The answer is the rows changed.
   */
  | {
      readonly op: 'settle';
      readonly caller: string;
      readonly requestId: string;
      readonly digest?: string;
      /** When given, the row's CURRENT result must equal this text exactly, else the row is left alone (a release of "my own" row). */
      readonly only?: string;
      readonly result: string | null;
    }
  | { readonly op: 'sweep' }
  /** One batch of the format step's backfill, each committing with its cursor (CORE-76b). */
  | { readonly op: 'upgrade' }
  /** One appended schema statement (CORE-78), built after `ready`, outside the open deadline; the client sends it until `done`. */
  | { readonly op: 'tail' };

/**
 * Every request carries `at` (the caller's clock: the worker keeps none of its own, and it is what rows are stamped
 * with) and `startedAt` + `deadlineMs`: shared-clock time (`sharedClockMs`) when the call began and how
 * long it had. A request the worker dequeues after `startedAt + deadlineMs` was already answered `timeout` on the main
 * side, so the worker does not run it.
 */
export type WireRequest = {
  readonly id: number;
  readonly at: number;
  readonly startedAt: number;
  readonly deadlineMs: number;
} & DbRequest;

/**
 * Asks the worker to close its database and stop answering (CORE-80). It carries no id: it is not a call, it has no
 * deadline of its own on the worker's side, and the worker answers it in the order it arrives, behind any call already
 * queued. The client bounds the wait.
 */
export interface WireClose {
  readonly op: 'close';
}

export type WireReply =
  /** The database is closed: the file is released by this thread, which is about to be terminated. */
  | { readonly kind: 'closed' }
  /**
   * `upgrading`: the file opened at its old format and a backfill is still to run (the client drives it). `tail`: appended
   * schema statements are still to be built (CORE-78); the client sends `tail` calls first, and nothing else is served.
   */
  | {
      readonly kind: 'ready';
      readonly failure?: DbFailure;
      readonly upgrading?: true;
      readonly percent?: number;
      readonly tail?: true;
    }
  | { readonly kind: 'answer'; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly kind: 'answer'; readonly id: number; readonly ok: false; readonly failure: DbFailure };

/** What the supervisor knows about the worker: a small read for the daemon's doctor and for tests. */
export interface WorkerHealth {
  readonly state: 'up' | 'restarting' | 'down' | 'closed';
  /** Times the worker was terminated and reopened (a thread exit or a stuck call). */
  readonly restarts: number;
  readonly lastError?: string;
  /** Outbox effects out of tries, as of the last claim or release. */
  readonly deadEffects: number;
  /** The file's format step still has a backfill to run, or appended schema statements are still building: every other call answers `upgrading` until it is done. */
  readonly upgrading?: true;
  /** How far that backfill has got, 0-99 (the last batch's answer), for doctor and status: "upgrading its saved data (42%)". Absent while schema statements build. */
  readonly upgradePercent?: number;
}

/**
 * A caller's running counter could not be read as two non-negative whole numbers (or would go negative): that caller's NEW
 * ids are refused with this sentence, never counted as "unlimited". It is a `failed` answer that starts with this prefix.
 */
const COUNTER_DAMAGED = 'request counter damaged';
export const counterDamaged = (caller: string): DbFailure => ({
  kind: 'failed',
  message: `${COUNTER_DAMAGED}: the running totals kept for ${caller} cannot be read, so new request ids from this caller are refused until they age out of the window (ids it already holds still replay; other callers are not affected)`,
});
export const isCounterDamaged = (failure: DbFailure): failure is Extract<DbFailure, { kind: 'failed' }> =>
  failure.kind === 'failed' && failure.message.startsWith(COUNTER_DAMAGED);

/** Thrown inside an operation to answer a typed failure from within a transaction (it rolls back). */
export class OpFailure extends Error {
  constructor(readonly failure: DbFailure) {
    super(failure.kind);
    this.name = 'OpFailure';
  }
}

/**
 * Wall-clock milliseconds read the same way on the main thread and in the worker (`timeOrigin` is each thread's own start
 * on the wall clock), so a deadline set on one side can be checked on the other. It is a transport detail, not a
 * clock for rows: rows are stamped with the caller's injected clock (`at`).
 */
export const sharedClockMs = (): number => performance.timeOrigin + performance.now();
