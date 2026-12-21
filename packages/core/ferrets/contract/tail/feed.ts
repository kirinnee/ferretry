import type { Instant } from '@ferretry/std';
import type { FerretId } from '../ids.ts';
import type { RecordFields } from './record-fields.ts';

/**
 * The TailFeed port (CORE-0): the one way anything reads a ferret's conversation as it grows. Voice (V-3) and the
 * conversation plugin build against THIS; the Tail host (CORE-30/31) implements it. TYPES ONLY here.
 */

/**
 * Where a record sits in a ferret's tail: the epoch (persisted; a rebuild bumps it) and the sequence inside that epoch.
 * Two versions of one epoch order by `seq`; a different epoch means "the tail was rebuilt", never "later".
 */
export interface TailVersion {
  readonly epoch: number;
  readonly seq: number;
}

/**
 * What a record is: one of the seven things a conversation is made of. `error` is the harness's own failure words; `note` is a
 * sentence of the system or the harness that is neither the person's, the agent's nor an error (who: the `by` field).
 */
export type TailRecordKind = 'assistant-text' | 'tool-call' | 'tool-result' | 'user' | 'turn' | 'error' | 'note';

/** The tool a `tool-call` or `tool-result` is about; the pair share an `id`. */
export interface TailTool {
  readonly name: string;
  readonly id: string;
}

/**
 * One record of the conversation. `recordId` is STABLE per record: the same transcript line gets the same id after a
 * rebuild, a restart or a second reader, so a client dedupes on it. `text` is the words (or, for `turn`, a label such
 * as `start` / `end`). A `tool-result`'s body is OMITTED unless the subscriber asked for bodies; the record still
 * arrives, with its `tool`, so a listener knows a result happened.
 */
export interface TailRecord extends RecordFields {
  readonly recordId: string;
  readonly version: TailVersion;
  readonly kind: TailRecordKind;
  readonly text?: string;
  readonly tool?: TailTool;
  readonly at?: Instant;
}

/**
 * What a subscription yields: a record, or `reset`, sent when the epoch changed under the subscriber (the tail was
 * rebuilt, or the subscriber's version fell below the kept floor). After a `reset` the records that follow are the
 * new epoch's; a subscriber drops what it held for the old one. There is never a silent gap.
 */
export type TailEvent =
  | { readonly type: 'record'; readonly record: TailRecord }
  | { readonly type: 'reset'; readonly epoch: number };

export interface TailSubscribeOptions {
  /** Include `tool-result` bodies in `text`. Default: omitted. */
  readonly toolResultBodies?: true;
  /** Ends the subscription; the iterable then completes. */
  readonly signal?: AbortSignal;
}

export interface TailFeed {
  /**
   * Records of one ferret after `from` (exclusive), then every later one as it is written; `'end'` starts at the
   * present and yields nothing old. The iterable completes when `signal` aborts and throws if the ferret is unknown.
   */
  subscribe(ferretId: FerretId, from: TailVersion | 'end', options?: TailSubscribeOptions): AsyncIterable<TailEvent>;
}
