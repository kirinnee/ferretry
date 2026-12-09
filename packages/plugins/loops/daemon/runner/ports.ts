/**
 * WHAT THE RUNNER NEEDS FROM OUTSIDE, as ports: the lifecycle it starts and stops ferrets through, who is alive, what a run cost,
 * whether a runtime's login is out of quota, where a project lives, and the event sources. The daemon wires each to the real
 * plugin (`adapters.ts`); a test hands plain objects. Nothing here reads a clock or a file on its own.
 */
import type { FerretId, LifecycleApi } from '@ferretry/core-ferrets/contract';
import type { Clock, Log } from '@ferretry/kernel/contract';
import type { LoopEvent } from './keys.ts';

/** One page of a source's changes. */
export interface SourcePage {
  readonly events: readonly LoopEvent[];
  /** The version the page reads up to: the cursor moves here, in the same transaction as the runs it produced. */
  readonly version: number;
  /** The cursor is older than the source keeps: re-list the open entities instead. */
  readonly reset: boolean;
}

/**
 * Where an event loop's triggers come from (a board's lane move, a pull request opened, a release). It is read from its own
 * `since=` page with a cursor the runner keeps, never from the lossy event bus. A source that has no feed yet is simply not
 * registered, and a loop that names its events waits.
 */
export interface LoopEventSource {
  readonly id: string;
  /** Changes after `since`, at most `limit`, oldest first. */
  read(since: number, limit: number): Promise<SourcePage>;
  /** Every entity that is open for `event` now (open PRs for `pr.opened`): what a reset re-lists. */
  listOpen(event: string): Promise<readonly LoopEvent[]>;
}

export interface RunnerPorts {
  readonly lifecycle: Pick<LifecycleApi, 'reserve' | 'start' | 'stop'>;
  /** Whether a ferret has ended. A ferret that cannot be found has ended; one that cannot be READ is `false` (a doubt never ends a run). */
  readonly ferretEnded: (ferret: FerretId) => Promise<boolean>;
  /** What a finished run cost, in dollars, or `undefined` when Usage does not know. May throw when Usage is down: the runner treats that as not known. */
  readonly costUsd: (ferret: FerretId) => Promise<number | undefined>;
  /** The instant until which a runtime's login is out of quota (under the floor of its 5-hour window), or `null` when it may run. */
  readonly parkedUntil: (runtime: string) => Promise<number | null>;
  /** The folder a project's runs work in, or `undefined` for a project with none (`unfiled`). */
  readonly folderOf: (project: string) => Promise<string | undefined>;
  /** The machine's zone name, for a loop that names none. */
  readonly zone: () => string;
  readonly sources: readonly LoopEventSource[];
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  readonly log: Pick<Log, 'warn' | 'error' | 'info'>;
  /** The command name a brief tells the ferret to run. */
  readonly bin: string;
}

/** Whether Usage answered the last time the runner asked it for a price: `false` is told on screen once, and spend counts at the run budget. */
export interface UsageHealth {
  up: boolean;
}
