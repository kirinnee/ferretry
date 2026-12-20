/**
 * Terminals' HELD-PIPES port: a child that lives in a tmux pane of its own with its stdin on a named pipe IT holds, so it outlives
 * the daemon that started it and a later daemon reattaches to it. A plugin that speaks to a child over stdin and stdout (the ACP
 * runner) asks here instead of spawning the child itself, where it would die with the daemon.
 *
 * The child's output is a file it only appends to; the reader's resume point is a byte offset the CALLER keeps beside what it
 * derived from those bytes (spike S1: an offset saved apart loses or repeats a line when the reader is killed).
 */
import { definePort, type ChildHandle, type FerretId } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';

/** What to run. The command is an argv, never a shell line. Arguments MUST contain no secrets: process lists expose them. */
export interface HeldPipeLaunch {
  readonly ferret: FerretId;
  /** The child's working folder. */
  readonly cwd: string;
  readonly command: readonly [string, ...string[]];
}

/** Whole-line output or an explicitly skipped oversize range, with the next unread byte beside it. */
export type HeldPipeRecord =
  | { readonly kind: 'lines'; readonly bytes: Uint8Array; readonly offset: number }
  | { readonly kind: 'oversize'; readonly from: number; readonly offset: number };

/**
 * write never waits; only queued bytes are accepted. stderr stays empty. This port stops only the agent it started.
 * The ACP runner MUST place that agent in the ferret's own slice and end that slice to collect its descendants.
 * The owning shell re-proves its child before signals; a small proc-read-to-signal PID reuse race remains (no pidfd).
 */
export interface HeldPipe extends Omit<ChildHandle, 'stdout'> {
  /** Unique per launch, stable after reattachment. Include it in request ids and durable resume records. */
  readonly generation: string;
  /** Single reader. Persist each record AND its offset atomically. Oversize ranges include their newline; reading continues. */
  records(): AsyncIterable<HeldPipeRecord>;
  /** Stops following and writing; the child itself is left running. A later daemon reattaches. */
  detach(): void;
  /** Ends the child and its pane. Refuses if the generation is still live or its death cannot be proved. */
  stop(): Promise<Result<void, 'still-running'>>;
}

export type HeldPipeRefusal =
  | 'already-running'
  | 'no-folder'
  | 'no-pipe'
  | 'not-started'
  | 'writer-busy'
  | 'generation-limit'
  | 'no-tmux'
  | 'unsupported';

export interface HeldPipesApi {
  /**
   * Whether this host can hold pipes. Linux only: the launch was measured there (spike S1), and macOS's pipe writes are atomic only to
   * 512 bytes, so it stays off until that brief is re-run. A caller that wants a held child and finds this false runs a plain one.
   */
  readonly supported: boolean;
  /** Starts the child. Refused when this ferret holds a live one. Drain the earlier run first: launch deletes its files. */
  launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, HeldPipeRefusal>>;
  /**
   * Resume a saved generation/offset strictly; a missing or different generation is ok(undefined).
   * 'start' is discovery only for a caller with no saved generation. It requires live proof and replays the run from
   * its beginning, so the caller must be idempotent by run. It never launches or guesses a generation.
   * A live writer holding the lock is err('writer-busy') on either path.
   * A child that exited while detached still exposes its remaining records and recorded status.
   */
  reattach(
    ferret: FerretId,
    at: 'start' | { readonly generation: string; readonly offset: number },
  ): Promise<Result<HeldPipe | undefined, 'writer-busy'>>;
  /** Whether the ferret has a held child that has not ended. Read only. */
  alive(ferret: FerretId): Promise<boolean>;
}

export const HeldPipesPort = definePort<HeldPipesApi>('held-pipes');

/** The bounds a held child lives under. Each is a fact with one owner (here). */
export interface HeldPipeLimits {
  readonly maxMessageBytes: number;
  readonly maxOutboxBytes: number;
  readonly maxOutboxMessages: number;
  readonly maxLineBytes: number;
  readonly startDeadlineMs: number;
  readonly watchEveryMs: number;
  /** The parent's TERM grace before KILL, also when the daemon disappears during a stop. */
  readonly stopGraceMs: number;
}

export const HELD_PIPE_LIMITS: HeldPipeLimits = {
  /** The largest one message the writer takes. A message above the pipe's 4096-byte atomic write is still safe: one writer holds a lock. */
  maxMessageBytes: 1024 * 1024,
  /** The most queued bytes not yet drained into the FIFO. */
  maxOutboxBytes: 4 * 1024 * 1024,
  maxOutboxMessages: 64,
  /** The largest output line, excluding its terminating newline. */
  maxLineBytes: 8 * 1024 * 1024,
  /** How long the shell may take to write the child's pid after the pane starts, in ms. */
  startDeadlineMs: 5_000,
  /** How often an end of the child (its exit file) is looked for, in ms. */
  watchEveryMs: 250,
  stopGraceMs: 2_000,
};
