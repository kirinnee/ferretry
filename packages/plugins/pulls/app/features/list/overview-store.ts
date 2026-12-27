/**
 * THE ONE KEPT READING OF A DAEMON'S WATCH OVERVIEW, shared by whatever on a project's page wants it (the "needs you" strip
 * now; the PRs and Runs tabs next). One store per client (a client is one daemon), so a reading survives a tab change and
 * is never another daemon's.
 *
 * It reads while something holds it (`retain`): once, then every minute and at once when the daemon says PRs changed, and
 * stops when the last holder lets go. The last good reading stays, so a holder that comes back draws it at once while a
 * fresh read starts, and a read that fails after a good one keeps the rows and says it could not refresh.
 *
 * A read is PASSIVE (the daemon's snapshot without marking the watch as viewed) unless some holder asked to be `active`
 * (a PR screen: it keeps the watch at its faster pace). The strip is only ever passive, so opening a project never makes the
 * watcher look at quiet repositories more often.
 */
import { ProjectChanged } from '@ferretry/plugin-projects/contract';
import { PullsChanged, type WatchOverview } from '../../../contract/index.ts';
import type { PullsClient } from '../../lib/client.ts';
import { type ProjectFacts, readOverview, readProjects } from './read-overview.ts';

/** Under E2's `viewedWithinMs` (150 s), so one active screen keeps the watch at its 60-second pace. */
export const REFRESH_MS = 60_000;

export type Reading =
  | { readonly status: 'loading' }
  | {
      readonly status: 'failed';
      readonly message: string;
      /** The daemon refused this device the read (403): there is nothing here to show it, and nothing is wrong. */
      readonly refused?: true;
    }
  | {
      readonly status: 'ready';
      readonly overview: WatchOverview;
      /** What the project records say, by project id (a name; whether the folder holds no repository). */
      readonly projects: ReadonlyMap<string, ProjectFacts>;
      /** A refresh that failed after one that worked: what is drawn is the last good read. */
      readonly stale?: string;
    };

export type ReadMode = 'active' | 'passive';

const reasonOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

const isRefused = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && 'status' in cause && cause.status === 403;

export class OverviewStore {
  #reading: Reading = { status: 'loading' };
  readonly #listeners = new Set<() => void>();
  readonly #holders: Record<ReadMode, number> = { active: 0, passive: 0 };
  /** The projects the screens holding the store show, newest last: the last one is told to the daemon. */
  readonly #shown: string[] = [];
  #stop: (() => void) | undefined;
  #read: (() => void) | undefined;

  constructor(private readonly client: PullsClient) {}

  /** The reading as it stands; the same object until it changes. */
  readonly snapshot = (): Reading => this.#reading;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Read again now (a change just landed here). A no-op while nothing holds the store. */
  readonly refresh = (): void => this.#read?.();

  /** Keep the reading fresh until the returned release is called (once). */
  retain(mode: ReadMode, project?: string): () => void {
    this.#holders[mode] += 1;
    if (project !== undefined) this.#shown.push(project);
    if (this.#stop === undefined) this.#start();
    // An active screen arriving over a passive loop reads at once, so the watch is told without waiting a minute.
    else if (mode === 'active' && this.#holders.active === 1) this.#read?.();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#holders[mode] -= 1;
      if (project !== undefined) this.#shown.splice(this.#shown.lastIndexOf(project), 1);
      if (this.#holders.active + this.#holders.passive === 0) {
        this.#stop?.();
        this.#stop = undefined;
        this.#read = undefined;
      }
    };
  }

  #set(next: Reading): void {
    this.#reading = next;
    for (const listener of this.#listeners) listener();
  }

  #start(): void {
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      current?.abort();
      const mine = new AbortController();
      current = mine;
      const passive = this.#holders.active === 0;
      void Promise.all([
        readOverview(this.client, mine.signal, {}, passive, this.#shown.at(-1)),
        readProjects(this.client, mine.signal),
      ]).then(
        ([overview, projects]) => {
          if (mine.signal.aborted) return;
          this.#set({ status: 'ready', overview, projects });
          timer = setTimeout(read, REFRESH_MS);
        },
        (cause: unknown) => {
          if (mine.signal.aborted) return;
          const previous = this.#reading;
          // A refusal is not a failed refresh: the daemon no longer lets this device read it, so the rows it last drew are
          // dropped (never kept as "stale"), after a good read as much as on the first.
          this.#set(
            isRefused(cause)
              ? { status: 'failed', message: reasonOf(cause), refused: true as const }
              : previous.status === 'ready'
                ? { ...previous, stale: reasonOf(cause) }
                : { status: 'failed', message: reasonOf(cause) },
          );
          timer = setTimeout(read, REFRESH_MS);
        },
      );
    };
    this.#read = read;
    read();
    // A change the daemon saw reads again at once, so the count moves without a reload.
    const cancel = this.client.subscribe?.(PullsChanged, () => read());
    // A project's own record changing (its scan has just filled the repositories it holds) reads again too: a project just added shows
    // its repositories at once, not after the next minute.
    const cancelProject = this.client.subscribe?.(ProjectChanged, () => read());
    this.#stop = () => {
      current?.abort();
      if (timer !== undefined) clearTimeout(timer);
      cancel?.();
      cancelProject?.();
    };
  }
}

const STORES = new WeakMap<object, OverviewStore>();

/** The store of one daemon's client, made once. */
export const overviewStoreOf = (client: PullsClient): OverviewStore => {
  const known = STORES.get(client);
  if (known !== undefined) return known;
  const made = new OverviewStore(client);
  STORES.set(client, made);
  return made;
};
