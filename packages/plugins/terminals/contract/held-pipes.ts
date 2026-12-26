/**
 * Terminals' HELD-PIPES port: a child that lives in a tmux pane of its own with its stdin on a named pipe IT holds, so it outlives
 * the daemon that started it and a later daemon reattaches to it. A plugin that speaks to a child over stdin and stdout (the ACP
 * runner) asks here instead of spawning the child itself, where it would die with the daemon.
 *
 * The child's output is a file it only appends to; the reader's resume point is a byte offset the CALLER keeps beside what it
 * derived from those bytes (spike S1: an offset saved apart loses or repeats a line when the reader is killed).
 *
 * THE PROTOCOL NUMBER. Every generation folder holds a file `format` with {@link HELD_PIPE_FORMAT}, written before the agent starts.
 * The names `pid`, `start`, `exit`, `in` and `out.jsonl` mean what they mean now for EVER, whatever the number: a daemon that meets a
 * number it does not know can still read who the agent is (`pid` and `start`) and end exactly it, and nothing else.
 */
import {
  definePort,
  type ChildEnvironment,
  type ChildHandle,
  type FencedPath,
  type FerretId,
} from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';

/** The number in the `format` file of a generation folder this build writes and understands. */
export const HELD_PIPE_FORMAT = 1;

/**
 * What to run. The command is an argv, never a shell line. It goes into a 0600 file inside the generation's own folder that the
 * script deletes before the agent runs, so no process list shows it for the holder's life; the agent's own command line is what
 * it is, so arguments should still hold no secrets.
 */
export interface HeldPipeLaunch {
  readonly ferret: FerretId;
  /** The child's working folder: the script does `cd` there just before the agent. */
  readonly cwd: FencedPath;
  readonly command: readonly [string, ...string[]];
  /** The ferret's environment as the Vault minted it: the values are never read here, only handed to tmux's launch client. */
  readonly env: ChildEnvironment;
}

/** Whole-line output or an explicitly skipped oversize range, with the next unread byte beside it. */
export type HeldPipeRecord =
  | { readonly kind: 'lines'; readonly bytes: Uint8Array; readonly offset: number }
  | { readonly kind: 'oversize'; readonly from: number; readonly offset: number };

/** Why the holder ended its own agent, with no daemon to ask (the file `ended`). */
export type HeldPipeEndReason = 'too-much-unread' | 'nobody-came';

/** How an agent ended: its status (null when unknown) and the holder's reason when a limit, not the agent, ended it. */
export interface HeldPipeEnd {
  readonly status: number | null;
  readonly reason?: HeldPipeEndReason;
}

/** What a detach left behind: whether a line stayed torn in the pipe, and how many accepted messages were never begun. */
export interface HeldDetach {
  readonly torn: boolean;
  readonly unsent: number;
}

/**
 * write never waits; only queued bytes are accepted. stderr stays empty (the agent's own error output is not kept at all: it can
 * hold a token). This port stops only the agent it started.
 * The ACP runner MUST place that agent in the ferret's own slice (the command it passes is already placed).
 * `kill()` takes the same way out as `stop()`, and a stop detaches: output not yet read when the agent is killed is lost to this reader.
 */
export interface HeldPipe extends Omit<ChildHandle, 'stdout'> {
  readonly kind: 'held';
  /** Unique per launch, stable after reattachment. Include it in request ids and durable resume records. */
  readonly generation: string;
  /** The agent's start mark (the file `start`, with `pid` the name of this very process): a caller that records both can later end exactly it. */
  readonly start: number;
  /** Single reader. Persist each record AND its offset atomically. Oversize ranges include their newline; reading continues. */
  records(): AsyncIterable<HeldPipeRecord>;
  /** How it ended, with the holder's reason when one of its limits did: settles with {@link ChildHandle.exited}. */
  readonly ended: Promise<HeldPipeEnd>;
  /**
   * Gives the disk back for `[0, upTo)` of the output (a hole; the file keeps its length, later places stay right, the erased
   * bytes read as zero). The CALLER decides when: only after it has saved the records up to `upTo` and their place.
   * `upTo` may not pass the last whole record this reader has handed over.
   */
  erase(upTo: number): Promise<Result<void, 'beyond-read' | 'failed'>>;
  /**
   * Stops following and writing; the child itself is left running. A message already begun is FINISHED first (at most
   * {@link HeldPipeLimits.detachFinishMs}); the answer says whether a line stayed torn, so the caller knows the pipe is not clean.
   */
  detach(): Promise<HeldDetach>;
  /** Ends the child and its pane. Refuses if the generation is still live or its death cannot be proved. */
  stop(): Promise<Result<void, 'still-running'>>;
}

/** A generation whose `format` is missing, damaged or a number this build does not know. Nothing was sent and nothing was started. */
export interface HeldOtherFormat {
  readonly kind: 'other-format';
  readonly generation: string;
  /** What the file held, or undefined when it was missing or unreadable. */
  readonly format: string | undefined;
  /** The agent, as `pid` and `start` name it (both are readable whatever the number). */
  readonly pid: number;
  readonly start: number;
  /** How big `out.jsonl` is and when it last changed (epoch ms), so a caller can wait until the agent is quiet. */
  readonly outputBytes: number | undefined;
  readonly outputChangedAt: number | undefined;
  /** Ends exactly this agent (pid + start proved), as {@link HeldPipe.stop} does. */
  stop(): Promise<Result<void, 'still-running'>>;
}

/** The saved place is below what was erased: those bytes are gone. The caller must start the conversation again. */
export interface HeldErased {
  readonly kind: 'erased';
  readonly generation: string;
  readonly erased: number;
}

export type HeldReattached = HeldPipe | HeldOtherFormat | HeldErased;

export type HeldPipeRefusal =
  | 'already-running'
  | 'no-folder'
  | 'no-pipe'
  | 'not-started'
  | 'generation-limit'
  | 'no-tmux'
  | 'unsupported'
  /** The disk cannot punch holes: the caller runs the agent the old way. */
  | 'no-erase';

export interface HeldPipesApi {
  /**
   * Whether this host can hold pipes. Linux only: the launch was measured there (spike S1), and macOS's pipe writes are atomic only to
   * 512 bytes, so it stays off until that brief is re-run. A caller that wants a held child and finds this false runs a plain one.
   */
  readonly supported: boolean;
  /**
   * Starts the child. Refused when this ferret holds a live one. Drain the earlier run first: launch deletes its files.
   * `not-started` is answered only once the agent is PROVED gone; a slow start whose agent cannot be proved gone stays `already-running`,
   * so a caller never runs a second agent beside it.
   */
  launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, HeldPipeRefusal>>;
  /**
   * Resume a saved generation/offset strictly; a missing or different generation is ok(undefined).
   * 'start' is discovery only for a caller with no saved generation. It requires live proof and replays the run from
   * the first byte not erased, so the caller must be idempotent by run. It never launches or guesses a generation.
   * An unknown or damaged `format` answers {@link HeldOtherFormat}; a place below the erased part answers {@link HeldErased}.
   * A child that exited while detached still exposes its remaining records and recorded status.
   * Only one daemon holds a home (`run/daemon.lock`), so there is no second writer to wait for.
   */
  reattach(
    ferret: FerretId,
    at: 'start' | { readonly generation: string; readonly offset: number },
  ): Promise<Result<HeldReattached | undefined, 'unreadable'>>;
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
  /** How often an end of the child (its exit file) is looked for, in ms. */
  readonly watchEveryMs: number;
  /** The parent's TERM grace before KILL, also when the daemon disappears during a stop. */
  readonly stopGraceMs: number;
  /** More than this on DISK (blocks, not length) in `out.jsonl` and the holder ends the agent: `too-much-unread`. */
  readonly maxUnreadDiskBytes: number;
  /** No daemon this long AND no output for {@link quietAfterMs}: the holder ends the agent: `nobody-came`. */
  readonly nobodyAfterMs: number;
  readonly quietAfterMs: number;
  /** How often the holder's one watcher looks at those two limits. */
  readonly watcherEveryMs: number;
  /** How often an attached daemon touches `seen`. */
  readonly seenEveryMs: number;
  /** How long a detach may take to finish a line it has begun. */
  readonly detachFinishMs: number;
  /** The writer's wait before it looks again at a full pipe: starts at the first, doubles up to the second, back after a write. */
  readonly retryMinMs: number;
  readonly retryMaxMs: number;
}

export const HELD_PIPE_LIMITS: HeldPipeLimits = {
  /** The largest one message the writer takes. */
  maxMessageBytes: 1024 * 1024,
  /** The most queued bytes not yet drained into the FIFO. */
  maxOutboxBytes: 4 * 1024 * 1024,
  maxOutboxMessages: 64,
  /** The largest output line, excluding its terminating newline. */
  maxLineBytes: 8 * 1024 * 1024,
  /** How long the shell may take to write the child's pid after the pane starts, in ms. */
  startDeadlineMs: 5_000,
  watchEveryMs: 250,
  stopGraceMs: 2_000,
  maxUnreadDiskBytes: 256 * 1024 * 1024,
  nobodyAfterMs: 24 * 60 * 60 * 1000,
  quietAfterMs: 60 * 60 * 1000,
  watcherEveryMs: 60_000,
  seenEveryMs: 3 * 60 * 1000,
  detachFinishMs: 2_000,
  retryMinMs: 2,
  retryMaxMs: 50,
};
