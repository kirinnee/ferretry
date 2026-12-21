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
  | 'unknown-place'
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

/**
 * The rows AFTER a version, oldest first (the mirror image of a page): `above` is `more` while newer rows exist beyond the last one
 * given and `head` when the last one is the newest. `head`: the log's newest version now.
 */
export interface TailAfterView {
  readonly records: readonly TailRecord[];
  readonly above: 'more' | 'head';
  readonly head: TailVersion | null;
}

/**
 * The rows around the line of a transcript file that STARTS at `offset` (the line's start, as a search and a fork give it).
 * `hit` is the first record of that line, and `records` hold every row of it, with the neighbours on both sides.
 */
export interface TailAroundView {
  readonly records: readonly TailRecord[];
  readonly hit: string;
  readonly below: TailBelow;
  readonly above: 'more' | 'head';
  readonly head: TailVersion | null;
}

/** One whole record, or `null` for an id never stored. A cut text says so in the record's own `clipped` (how long the whole was). */
export interface TailRecordView {
  readonly record: TailRecord | null;
}

/** Where an `around` read is aimed: the line of a transcript file that starts at a byte (a fork), or one record by its id (a search hit). */
export type TailAroundPlace = { readonly identity: string; readonly offset: number } | { readonly recordId: string };

/**
 * What a search of the Tail's log asks: the words (substring, case-insensitive), the kinds of record that may answer, and where
 * to start (the version a page of an earlier answer ended at; none: the newest row).
 */
export interface TailSearchQuery {
  readonly text: string;
  readonly kinds: readonly TailSearchKind[];
  readonly before?: TailVersion | undefined;
}

/** The kinds a search may look through. */
export type TailSearchKind = 'user' | 'assistant-text' | 'tool-call' | 'tool-result';

/**
 * The rows of one bounded look through the log, NEWEST first, that MAY hold the words (the host narrows with a cheap text test;
 * the caller decides, on masked text, what is a hit). `more`: the version the next look starts below; `null`: the start of the log
 * (or what retention kept) was reached. `scanned`: how many rows the look went through.
 */
export interface TailSearchView {
  readonly records: readonly TailRecord[];
  readonly more: TailVersion | null;
  readonly scanned: number;
}
