/**
 * THE HAND-OVER OF A TOOLS SERVER TO A FRESH ONE.
 *
 * Every ferret keeps ONE `fy mcp serve` for its whole life, so after the machine is updated that process is the build
 * before: its guard is right to refuse every call, and no call will ever pass again. Its harness (Claude, Codex) cannot
 * be asked to start another. So the old process keeps the harness's line (standard input and output) and passes it on
 * to a fresh `fy mcp serve` started by the name the harness used, which finds the new install on the pane's PATH.
 *
 * This file is the small part every server holds: the shapes, the codes and the cheap recording of the harness's
 * handshake. The relay that does the work (`relay.ts`) is loaded only on the first refusal that needs it, so an idle
 * server stays inside its memory budget (`tests/sit/mcp-serve-memory.sit.test.ts`).
 *
 * TWO ROLES. The OUTER process is the one the harness started; it relays. A SUCCESSOR is the fresh one it started
 * (marked by the shell): it never starts another. When a successor is refused for another build as well it hands the
 * refused requests back to its outer process on its error channel and ends with a code that says why, and the outer
 * process decides: the machine was updated again (start the next one), or the `fy` on this PATH is not the daemon's
 * build either (say so, plainly, and try no more than once in {@link HAND_OVER_COOL_MS}).
 */

/** What a hand-over needs of a running fresh server: its lines in and out and its end. */
export interface SuccessorProcess {
  /** Writes one line (no newline) to the successor's standard input. */
  write(line: string): void;
  /** Ends the successor's standard input: it ends itself. */
  closeInput(): void;
  /** Called with each line the successor writes to standard output, in order. */
  onLine(listener: (line: string) => void): void;
  /** Called with each line the successor writes to its error channel (a hand-back is one; the rest are its logs). */
  onNote(listener: (line: string) => void): void;
  /** Settles with its exit code once it ended and every line it wrote was delivered. */
  readonly exited: Promise<number>;
  /** Asks it to end. */
  kill(): void;
}

/** Which other build a refusal means: the machine updated under a process that had seen it match, or a build never seen to match. */
type OtherBuild = 'updated' | 'other';

/** What the shell gives the hand-over: the facts only it owns (the guard's errors, the process table, the words). */
export interface HandOverShell {
  /** Whether this process is the OUTER one (the harness's own) or a SUCCESSOR of it. */
  readonly role: 'outer' | 'successor';
  /** What `error` says about the daemon's build, or nothing when it is not about a build (a plugin turned off, a daemon away). */
  otherBuild(error: unknown): OtherBuild | undefined;
  /** Starts a fresh `fy mcp serve` by the harness's own name, with this environment. Throws when it cannot. */
  start(): Promise<SuccessorProcess>;
  /** Ends this process now with `code` (a successor's way out). */
  leave(code: number): Promise<never>;
  /** The plain answer when nothing could be handed over: these tools are from before the update, nothing was sent. */
  readonly plain: string;
  /** The plain answer for a call that had been handed to a successor that ended before it answered: it may have run. */
  readonly unknown: string;
  /** Said on the error channel; ids and sentences only, never a credential. */
  note(message: string): void;
  /** Waits `ms`. */
  sleep(ms: number): Promise<void>;
  /** A monotonic clock in milliseconds. */
  now(): number;
}

/**
 * What a server does about a refusal that means another build. Absent where a build has no way to start a process:
 * the refusal is then answered in its own words, as before.
 */
export interface HandOver {
  /** The harness's own handshake messages as they pass (`initialize`, `notifications/initialized`), kept to replay. */
  noted(message: unknown): void;
  /** Whether `error` is a refusal that means another build. */
  wants(error: unknown): boolean;
  /**
   * Passes the refused request (`message`; none for the channel pump) to a fresh server. `error` is the refusal. `true`: taken, and the successor
   * answers it; any other value is the plain sentence to answer with, because nothing could be handed over.
   */
  pass(error: unknown, message?: unknown): Promise<true | string>;
  /** A line the harness sent: `true` when it went to the successor and this server must not read it. */
  divert(line: string): boolean;
  /** The harness closed standard input: lets the successor end too, and waits for it. */
  close(): Promise<void>;
}

/** The longest a successor may take to answer the replayed handshake before it counts as not started. */
export const HAND_OVER_READY_MS = 10_000;
/** After a hand-over failed, the next try waits at least this long: there is no start loop. */
export const HAND_OVER_COOL_MS = 30_000;
/**
 * The longest a successor that was refused waits for the other requests it holds to settle (be answered, or be refused and
 * handed back too) before it ends. Such a request never ends the process by being slow, and none is cut for a refusal
 * that was a moment faster.
 */
export const HAND_OVER_SETTLE_MS = 20_000;
/** The longest the outer process waits for a successor to end after its input closed, before it asks it to. */
export const HAND_OVER_CLOSE_MS = 5_000;

/** The id the replayed `initialize` carries, so its answer is swallowed and the harness's own id is never answered twice. */
export const REPLAY_ID = 'ferretry-replay-initialize';

/** A successor's error-channel line that hands requests back: this prefix, then a JSON array of the ids it refused. */
export const HAND_BACK_PREFIX = 'ferretry-hand-back ';

/** A successor refused for the build of a process that had seen the machine match: the machine was updated again. */
export const EXIT_UPDATED_AGAIN = 76;
/** A successor refused for a build it never saw match: the `fy` on this PATH is not the daemon's build either. */
export const EXIT_NOT_THE_BUILD = 75;

/** What an `initialize` and an `initialized` look like when kept: the harness's own words, ready to write. */
export interface Handshake {
  initialize?: unknown;
  initialized?: unknown;
}

/** The method of a JSON-RPC message, when it has one. */
export const methodOf = (message: unknown): string | undefined => {
  if (typeof message !== 'object' || message === null) return undefined;
  const { method } = message as { method?: unknown };
  return typeof method === 'string' ? method : undefined;
};
