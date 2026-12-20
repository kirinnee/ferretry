/**
 * What the GitHub watcher needs from the rest of the daemon and from the host, as ports.
 *
 * GitHub is reached ONLY through {@link GhRunner}: the host's own `gh` CLI, run as a child with the host's
 * own sign-in. The watcher never reads, holds or stores a token — the secret store's "use, never read"
 * holds because there is nothing here that could read one.
 */
import type { BoardProjectId, Task, TaskActionRequest, TaskId, TaskResponse } from '../../../contract/index.ts';
import type { BoardCaller, LaneSets, PrAlertReason, PrBatch, PrUpdate, PrUpdateOutcome } from '../board/index.ts';

/**
 * What one `gh` run came to. `missing` and `unauthenticated` say the host cannot reach GitHub at all, so
 * the watcher backs off everything; `failed` is about this one call, and keeps what `gh` printed, because
 * a GraphQL answer with one unresolvable field still carries the rest.
 */
export type GhOutcome =
  | { readonly kind: 'ok'; readonly stdout: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unauthenticated'; readonly detail: string }
  | { readonly kind: 'failed'; readonly detail: string; readonly stdout: string };

/** Runs the host's `gh` with these arguments, bounded in time. Never throws. */
export interface GhRunner {
  run(args: readonly string[]): Promise<GhOutcome>;
}

/** A git working copy on this host. Each answer is `null` when the folder cannot say. */
export interface WorkingCopies {
  /** The GitHub repository (`owner/name`) the folder's `origin` remote names. */
  repositoryOf(path: string): Promise<string | null>;
  /** The branch checked out in the folder; `null` when detached or not a repository. */
  branchOf(path: string): Promise<string | null>;
}

/** Where a session works: its `cwd`, or `null` for a session this daemon does not know. */
export interface FerretFolders {
  cwdOf(ferret: string): Promise<string | null>;
}

/** The registered projects, in registry order. */
export interface ProjectFolders {
  projects(): Promise<readonly { readonly id: BoardProjectId; readonly name: string; readonly path: string }[]>;
}

/** The board, as the watcher reads and writes it: through `BoardService`, as the daemon. */
export interface WatchedBoard {
  /** `open` reads the open set from its index; the watcher and the Unfiled refile need nothing else. */
  snapshot(scope?: 'open' | 'all'): Promise<{ readonly cards: readonly Task[]; readonly laneSets: LaneSets }>;
  /** `seen`: the revision of the task the update was built from, which names the write (the same edge twice is one write). The write settles the clash queue itself. */
  recordPullRequests(id: TaskId, update: PrUpdate, seen?: number): Promise<PrUpdateOutcome>;
  /**
   * One tick's writes as ONE critical section: the cache writes, the one clash settle and the build checks, with no other queue-dependent
   * write between them (see {@link PrBatch}). Absent: every write settles itself.
   */
  batch?<T>(work: (batch: PrBatch) => Promise<T>): Promise<T>;
  act(id: TaskId, request: TaskActionRequest, caller: BoardCaller): Promise<TaskResponse>;
}

/** Queues one message about a task to the ferret that answers for it, through the ordinary send path. */
export interface PrNudgeSender {
  send(task: Pick<Task, 'id' | 'owner' | 'assignee'>, message: string, reason: PrAlertReason): Promise<void>;
}

export interface WatcherClock {
  /** The instant now. */
  now(): string;
  /** A number in [0, 1), for jitter. */
  random(): number;
  /** Gives the event loop a turn (the host's zero-length wait). Absent: the watcher's long synchronous stretches are not cut. */
  yieldToLoop?(): Promise<void>;
}
