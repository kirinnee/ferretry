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

/** What to run. The command is an argv, never a shell line. */
export interface HeldPipeLaunch {
  readonly ferret: FerretId;
  /** The child's working folder. */
  readonly cwd: string;
  readonly command: readonly [string, ...string[]];
}

/**
 * A child held in a pane, as the handle a spawned child has, so a caller that speaks over a child's streams needs no second shape:
 * `stdout` carries WHOLE lines only (a line is never split between two chunks); `stderr` is empty and ends with the child (the
 * bytes can carry a token and stay in the child's own file); `write` never waits and throws when the outbox is full or the child is
 * gone; `kill` signals the child only while it is the process that was started; `exited` is its status once, `null` when a signal
 * ended it or its pane vanished.
 */
export interface HeldPipe extends ChildHandle {
  /** Where the next unread byte of the child's output is: keep it beside what you derive from `stdout`. */
  offset(): number;
  /** Stops following and writing; the child itself is left running. A later daemon reattaches. */
  detach(): void;
  /** Ends the child and its pane. */
  stop(): Promise<void>;
}

export type HeldPipeRefusal =
  | 'already-running'
  | 'no-folder'
  | 'no-pipe'
  | 'not-started'
  | 'writer-busy'
  | 'no-tmux'
  | 'unsupported';

export interface HeldPipesApi {
  /**
   * Whether this host can hold pipes. Linux only: the launch was measured there (spike S1), and macOS's pipe writes are atomic only to
   * 512 bytes, so it stays off until that brief is re-run. A caller that wants a held child and finds this false runs a plain one.
   */
  readonly supported: boolean;
  /** Starts the child. Refused when this ferret already holds a live one. */
  launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, HeldPipeRefusal>>;
  /**
   * Finds this ferret's held child again after the daemon (or the caller) restarted, and follows its output from `offset`.
   * `undefined` when there is none alive. A child that exited while nobody followed answers its recorded status once its
   * remaining output was read.
   */
  reattach(ferret: FerretId, offset: number): Promise<HeldPipe | undefined>;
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
  /** How long a polite stop waits for the child to end before it is killed, in ms. */
  readonly stopGraceMs: number;
}

export const HELD_PIPE_LIMITS: HeldPipeLimits = {
  /** The largest one message the writer takes. A message above the pipe's 4096-byte atomic write is still safe: one writer holds a lock. */
  maxMessageBytes: 1024 * 1024,
  /** The most bytes handed to the writer that the child has not answered. */
  maxOutboxBytes: 4 * 1024 * 1024,
  maxOutboxMessages: 64,
  /** The longest line of output held while its end has not arrived. */
  maxLineBytes: 8 * 1024 * 1024,
  /** How long the shell may take to write the child's pid after the pane starts, in ms. */
  startDeadlineMs: 5_000,
  /** How often an end of the child (its exit file) is looked for, in ms. */
  watchEveryMs: 250,
  stopGraceMs: 2_000,
};
