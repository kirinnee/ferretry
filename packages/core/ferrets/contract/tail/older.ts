import type { TailRecord, TailVersion } from './feed.ts';

/**
 * OLD ROWS: what a caller reads from the Tail's log when it wants records the window no longer holds, or a ferret that has no
 * tail attached any more. Read-only, from the log alone; the words are the stored (masked) ones.
 */

/** Why a read of old rows gave no rows. Each has a sentence a person can read; none is ever shown as an empty page. */
export type TailOlderWhy =
  | 'host-down'
  | 'host-busy'
  | 'log-unreadable'
  | 'masks-unavailable'
  | 'record-too-large'
  | 'unknown-row'
  | 'not-on-this-machine'
  | 'host-refused';

/** Where a page of old rows ends: a log version, or a record id the LOG looks up (a row the window has long let go still works). */
export type TailBefore = TailVersion | { readonly recordId: string };

export interface TailOlderFailure {
  readonly ok: false;
  readonly why: TailOlderWhy;
  /** What happened and what to do, for a person. */
  readonly sentence: string;
}

export type TailOlderResult<T> = { readonly ok: true; readonly value: T } | TailOlderFailure;

/**
 * What lies below the oldest row of a page: `more` (rows to read), `start` (the very first record of the log) or `gone` (nothing
 * below, but the log does not begin at its first record, because retention swept the older rows or a rebuild deleted them: that is
 * NOT "the beginning").
 */
export type TailBelow = 'more' | 'start' | 'gone';

/** The newest rows before a version, oldest first. `head`: the log's newest version now (`null`: it holds nothing). */
export interface TailPageView {
  readonly records: readonly TailRecord[];
  readonly below: TailBelow;
  readonly head: TailVersion | null;
}

/** One whole record, or `null` for an id never stored. `shortened`: the stored text is a cut one of an original this long. */
export interface TailRecordView {
  readonly record: TailRecord | null;
  readonly shortened?: { readonly length: number };
}
