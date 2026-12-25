import type { DbFailure, DbResult, Mutation, MutationAnswer, WorkerDb } from '@ferretry/kernel/worker-db';
import { AskConflictError } from '../../../contract/v2/index.ts';
import type { Plan } from './queries.ts';
import type { AskDb } from './rows.ts';

/** The database could not answer in time or at all (busy, timed out, down, damaged): the act did NOT happen, or its outcome is unknown, so retry with the same request id. */
export class AskUnavailableError extends Error {
  override readonly name = 'AskUnavailableError';
  readonly code = 'unavailable';
  constructor(readonly failure: DbFailure) {
    super(
      failure.kind === 'failed' || failure.kind === 'damaged'
        ? `the asks database failed: ${failure.kind === 'failed' ? failure.message : failure.damage.sentence}`
        : `the asks database did not answer (${failure.kind}): try again with the same request id`,
    );
  }
}

/** A typed failure becomes the contract's error: another digest under a used id is the conflict; everything else is `unavailable`. */
export function unwrap<T>(result: DbResult<T>): T {
  if (result.ok) return result.value;
  if (result.error.kind === 'conflict') throw new AskConflictError(result.error.requestId);
  throw new AskUnavailableError(result.error);
}

export interface RequestSeen {
  readonly digest: string;
  readonly result: string;
}

/** What the service and the drainer need of the database: the adapter (`adapters/store/asks-store.ts`) implements it over the worker. */
export interface AsksStorePort {
  /** The worker's own outbox and change-log calls (claim, complete, release, changesSince, sweep). */
  readonly db: Pick<WorkerDb, 'claim' | 'complete' | 'release' | 'changesSince' | 'sweep'>;
  version(): Promise<number>;
  nextId(): Promise<number>;
  barrier(): Promise<number>;
  seen(actor: string, requestId: string): Promise<RequestSeen | undefined>;
  ask(id: number): Promise<AskDb | undefined>;
  keyed(raiser: string, raiseKey: string): Promise<AskDb | undefined>;
  rows<Row>(plan: Plan): Promise<readonly Row[]>;
  one<Row>(plan: Plan): Promise<Row | undefined>;
  /** Several point reads in ONE transaction on the worker: the rows of one moment, in the order asked (see {@link AsksStorePort.ask}). */
  together(plans: readonly Plan[]): Promise<readonly (readonly unknown[])[]>;
  commit(mutation: Mutation): Promise<DbResult<MutationAnswer>>;
  /**
   * Brings back, at every start, the answers the old limit of ten tries gave up (outbox state `dead`): those of an act made
   * at or after `notBefore` whose payload is readable go back to `pending` with the tries of the start right already used up (`START_TRIES`): an update never starts a ferret. Never an unreadable one, never one
   * of an older act. The number brought back; 0 when none was given up (this build gives none up and deletes the rows it ends, so a `dead` row is an older build's).
   */
  reviveLostAnswers(notBefore: string): Promise<number>;
  /** One short transaction of the search index's job (statements only, no request ledger entry worth keeping); a failure throws `unavailable`. */
  writeIndex(statements: readonly { readonly sql: string; readonly params: readonly unknown[] }[]): Promise<void>;
}
