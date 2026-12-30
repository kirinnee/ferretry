import type { RunnerDescendant, RunnerPaneIdentity } from '../../../contract/index.ts';
import type { ProcessObservation } from './inflight-report.ts';
import type { ProcRow } from './process-table.ts';

/**
 * The system process table, or the reason it could not be read.
 *
 * The seam names the one reading it needs rather than accepting an arbitrary command, so no caller
 * can widen it into a general shell and reach the fleet's tmux server or anything else on `$PATH`.
 */
export type ProcessTableRead =
  | { readonly kind: 'read'; readonly stdout: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** Narrow OS boundary for inspecting local processes. */
export interface ProcessProbePort {
  processTable(): Promise<ProcessTableRead>;
  /**
   * The descendants of one process, read without reading every process on the machine — in the order
   * `descendantsOf` would list them from the full table — or `undefined` where this host cannot do that,
   * and the full table must be read instead.
   */
  descendants?(rootPid: number): Promise<readonly ProcRow[] | undefined>;
  /** Where this process's stdout points (`readlink /proc/<pid>/fd/1`), or undefined when it is not readable. */
  stdoutPath?(pid: number): Promise<string | undefined>;
  /** The same for its standard input: with both, a program the harness talks to is told from a command it runs. */
  stdinPath?(pid: number): Promise<string | undefined>;
  /** Every line (`pipe:[…]`, `socket:[…]`) this process holds open, or undefined when they are not readable. */
  linesOf?(pid: number): Promise<ReadonlySet<string> | undefined>;
  /** Whether this process was started with a variable of this name (never its value), or undefined when that cannot be read. */
  hasVariable?(pid: number, name: string): Promise<boolean | undefined>;
  /** What this one process runs, or undefined when it is not readable: {@link descendants} leaves the root itself out. */
  commandOf?(pid: number): Promise<string | undefined>;
  /** The process working directory, or undefined when it is not readable. */
  workingDirectory(pid: number): Promise<string | undefined>;
  /**
   * Which of these processes hold a listening TCP socket — a server — or `undefined` where this host
   * cannot tell. The Warden reads a server the agent left up as deliberate, never as a stuck command.
   */
  listening?(pids: readonly number[]): Promise<ReadonlySet<number> | undefined>;
}

/**
 * The pane a move looks at, reached through the ferret's own runner (c58-37): addressed by the ferret, never by a tmux
 * session name, so what is read is the pane the registry's handle names RIGHT NOW. Both answers are three-valued on
 * purpose: "proved absent" is an observation (an empty tree, no footer), "cannot tell" is a blind spot the gate refuses on.
 */
export interface MovePane {
  /** The pane's root process and start; `'gone'` only when PROVED absent; `undefined` when the runner cannot tell. */
  identify(): Promise<RunnerPaneIdentity | 'gone' | undefined>;
  /** What the pane last showed; `undefined` when it is PROVED absent. Rejects when the runner cannot read it. */
  screen(): Promise<string | undefined>;
  /**
   * Ends the named processes below the pane's root, each with all it started, and answers the numbers that still run
   * ({@link Runner.endDescendants}). Absent: this ferret's runner cannot end one process alone.
   */
  end?(targets: readonly RunnerDescendant[]): Promise<readonly number[]>;
}

export interface ProcessInventoryPort {
  /** `ferret` is whose pane it is: the job keeper is asked which attachments that ferret holds. */
  collect(pane: MovePane, ferret?: string): Promise<ProcessObservation>;
}
