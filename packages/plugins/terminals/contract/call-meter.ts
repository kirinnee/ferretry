/** The call meter's port (docs/call-meter.md): CPU and memory of a ferret's shell commands as numbers that mean AT LEAST, never a text. Optional on {@link TerminalsApi}. */
import { defineState } from '@ferretry/kernel/contract';

/**
 * `seen`: one command's own processes were looked at; the numbers are AT LEAST what they used (a look sees only what a
 * process has used so far). `shared`: no number, since it cannot be told which command was whose (see `why`). `none`:
 * no number, since nothing could be read or the command was too short.
 */
export type CallMeterHow = 'seen' | 'shared' | 'none';

/** Why there is no number: calls sent `together`, `other` work began beside it, still `running` after its call, or too `short`. Null: not measured at all. */
export type CallMeterWhy = 'together' | 'other' | 'running' | 'short';

export interface CallMeterRow {
  /** Where the call's record sits in its transcript file. */
  readonly offset: number;
  /** Epoch ms the call began (the record's own time); `end` when it ended, null when no end was seen. */
  readonly start: number;
  readonly end: number | null;
  /** AT LEAST this much CPU, in ms; null when not measured. Zero is only ever a measured zero. */
  readonly cpuMs: number | null;
  /** AT LEAST this much: the resident memory of the largest single process of the command at one look, in bytes (never a sum: forked children share pages); null when not measured. */
  readonly peakBytes: number | null;
  /** How long from the command's start the looks saw it: the numbers hold for that stretch. Null when not measured. */
  readonly seenMs: number | null;
  readonly how: CallMeterHow;
  readonly why: CallMeterWhy | null;
}

export interface CallMeterApi {
  /**
   * The rows of the calls in transcript file `file` of `ferret`, oldest offset first. `file` is the tail record's `source.identity` (the 16-character id the tail feed gives a transcript file), NOT the conversation reader's token for it. Total: it never throws. It does NOT
   * check who asks: the caller must apply the ferret-access rule (`mayTouch`) before it answers anyone.
   */
  rows(ferret: string, file: string): Promise<readonly CallMeterRow[]>;
}

/** The meter's own file: numbers only, a cache of the last 30 days (a damaged one, or of another format, is dropped, never trusted). */
export const CallMeterStore = defineState({
  name: 'call-meter',
  path: 'call-meter.sqlite',
  store: 'sqlite-cache',
  format: 2,
});
