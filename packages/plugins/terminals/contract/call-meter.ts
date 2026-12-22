/**
 * The call meter's port (docs/call-meter.md): the CPU and memory of every command, tool and MCP call a ferret made, as
 * NUMBERS. A row never carries a command line, a path, a process name, an environment or the call's text. Optional on
 * {@link TerminalsApi}: a reader (Usage) must work without it.
 */
import { defineState } from '@ferretry/kernel/contract';

/**
 * How a row was measured. `own`: the call's own processes (or the machine of one ferret while nothing else ran).
 * `shared`: calls overlapped and could not be told apart, so no number is given and none is guessed. `none`: nothing
 * was measured (no process to read, a late start, an unsupported platform): the numbers are null, never zero.
 */
export type CallMeterHow = 'own' | 'shared' | 'none';

export interface CallMeterRow {
  /** Where the call's record sits in its transcript file (the file is the `file` asked for). */
  readonly offset: number;
  /** Epoch ms the call began (the record's own time). */
  readonly start: number;
  /** Epoch ms it ended; null when no end was seen. */
  readonly end: number | null;
  /** CPU the call used, in ms; null when not measured. Zero is only ever a measured zero. */
  readonly cpuMs: number | null;
  /** The largest resident memory its own processes held at a look (about every 2 s), in bytes; null when not measured. */
  readonly peakBytes: number | null;
  readonly how: CallMeterHow;
  /** How many looks at its processes the call had; a reader weighs a number by it. */
  readonly looks: number;
}

export interface CallMeterApi {
  /** The rows of the calls recorded in transcript file `file` of `ferret`, oldest offset first. Total: it never throws. */
  rows(ferret: string, file: string): Promise<readonly CallMeterRow[]>;
}

/** The meter's own file: numbers only, a cache of the last 30 days (a damaged one is dropped, never trusted). */
export const CallMeterStore = defineState({
  name: 'call-meter',
  path: 'call-meter.sqlite',
  store: 'sqlite-cache',
  format: 1,
});
