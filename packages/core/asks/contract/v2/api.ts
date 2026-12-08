import { definePort } from '@ferretry/kernel/contract';
import type {
  AskChild,
  AskChildQuery,
  AskFindQuery,
  AskFull,
  AskMessage,
  AskRow,
  AskTab,
  AskVersion,
  Page,
} from './find.ts';
import type { AskRef, RaiseMeta, RequestMeta } from './ids.ts';
import type { AnswerInput, CloseInput, RaiseInput, SnoozeInput } from './input.ts';

/** The same request id with a different payload (or a different verb): the id is never mistaken for new. */
export class AskConflictError extends Error {
  override readonly name = 'AskConflictError';
  readonly code = 'request_id_reused';
  constructor(requestId: string) {
    super(`request ${requestId} was already used for a different request`);
  }
}

export class AskNotFoundError extends Error {
  override readonly name = 'AskNotFoundError';
  readonly code = 'not-found';
  constructor(ref: string) {
    super(`no ask ${ref}`);
  }
}

/** The caller may not do that: a ferret answering another ferret's ask, a plugin answering at all. */
export class AskForbiddenError extends Error {
  override readonly name = 'AskForbiddenError';
  readonly code = 'forbidden';
}

/** A query a reader got wrong (400): an unknown type, state or sort, or a cursor from another query. The message lists the valid values. */
export class AskQueryError extends Error {
  override readonly name = 'AskQueryError';
  readonly code = 'bad-query';
}

/**
 * AsksApi v2 (PLAN §1, §2.1, §4): one agenda per machine, machine-wide `A<n>` ids, Find-shaped reads, and exactly-once
 * mutations. Every mutation takes a request id; the same id from the same caller with the same payload returns the first
 * result, the same id with another payload is {@link AskConflictError}.
 *
 * Reads are never "everything": {@link AsksApiV2.find} is one page of summary rows (≤ 200, ≤ 512 B each), {@link AsksApiV2.show}
 * is one ask, and tabs, messages and versions are child pages.
 */
export interface AsksApiV2 {
  /**
   * Raises an ask. Idempotent twice over: by `requestId` (a retry) and by `raiseKey` (a second request for the same
   * escalation). Both return the same {@link AskRef}.
   */
  raise(input: RaiseInput, meta: RaiseMeta): Promise<AskRef>;
  /** The owner's (or an answering ferret's) answer, applied once by `requestId`. */
  answer(ref: AskRef, answer: AnswerInput, meta: RequestMeta): Promise<void>;
  /** Closes without an answer (`dismissed` is the owner's own clear). A closed ask closes again as a no-op. */
  close(ref: AskRef, input: CloseInput, meta: RequestMeta): Promise<void>;
  /** Snooze until a future instant; `until: null` brings it back. */
  snooze(ref: AskRef, input: SnoozeInput, meta: RequestMeta): Promise<void>;
  /** One page of summary rows. */
  find(query: AskFindQuery): Promise<Page<AskRow>>;
  /** The full ask, or `undefined`. */
  show(ref: AskRef): Promise<AskFull | undefined>;
  /** A child page of one ask. */
  child(ref: AskRef, which: 'tabs', query?: AskChildQuery): Promise<Page<AskTab>>;
  child(ref: AskRef, which: 'messages', query?: AskChildQuery): Promise<Page<AskMessage>>;
  child(ref: AskRef, which: 'versions', query?: AskChildQuery): Promise<Page<AskVersion>>;
  child(ref: AskRef, which: AskChild, query?: AskChildQuery): Promise<Page<AskTab | AskMessage | AskVersion>>;
}

export const AsksPortV2 = definePort<AsksApiV2>('asks.v2');

/** The engine read the request and said no, in its own sentence (the ask changed, the board is full, …). Asking again is refused again. */
export class AskRefusedError extends Error {
  override readonly name = 'AskRefusedError';
  constructor(
    message: string,
    readonly code: string = 'refused',
  ) {
    super(message);
  }
}
