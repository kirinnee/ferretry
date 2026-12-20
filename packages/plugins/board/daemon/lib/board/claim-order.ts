/**
 * THE CLAIM ORDER (docs/design/clash-queue.md § The merge gate): which shipping unit claimed first. The one definition both
 * the merge gate (`merge-gate.ts`) and the clash queue's re-run (`clash-queue.ts`) use, so the waits the queue stores and
 * the waits the gate derives cannot disagree about who goes first.
 *
 * Each unit has ONE rank: the earliest claim of any task riding it (an umbrella lead's counts for every unit under it),
 * then the earliest claim of the tasks riding only it, then its key. A rank never depends on the pair being compared, so
 * the order is total and no set of PRs ever waits on each other in a circle through it.
 */
import { factsOf, type Task } from '../../../contract/index.ts';
import type { ShippingUnits } from './shipping-unit.ts';

/** One claim with the moment it was made: the card's own record of it, else the task's creation (a task born with it). */
export interface Claim {
  readonly card: Task;
  readonly path: string;
  readonly atMs: number;
}

/** Each held spelling keeps its own moment: claiming `./x.ts` beside `x.ts` later never makes `x.ts` younger. */
export const claimsOf = (task: Task): readonly Claim[] =>
  task.files.map(path => ({ card: task, path, atMs: Date.parse(factsOf(task).claims[path] ?? task.createdAt) }));

const earliest = (claims: readonly Claim[]): number => Math.min(...claims.map(claim => claim.atMs));

/** A unit's place in the queue: earliest claim of any rider, earliest of its own riders, then its key. */
type Rank = readonly [number, number, string];

const compareRanks = (left: Rank, right: Rank): number =>
  left[0] - right[0] || left[1] - right[1] || (left[2] < right[2] ? -1 : left[2] > right[2] ? 1 : 0);

/** The ranks of every unit the live tasks' claims ride. Build one per read, never keep it. */
export class ClaimOrder {
  private readonly anyRider = new Map<string, number>();
  private readonly ownRider = new Map<string, number>();

  constructor(live: readonly Task[], units: ShippingUnits) {
    for (const task of live) {
      if (task.files.length === 0) continue;
      const first = earliest(claimsOf(task));
      const rides = units.rides(task);
      for (const key of rides) {
        this.anyRider.set(key, Math.min(this.anyRider.get(key) ?? Infinity, first));
        if (rides.size === 1) this.ownRider.set(key, Math.min(this.ownRider.get(key) ?? Infinity, first));
      }
    }
  }

  rankOf(key: string): Rank {
    return [this.anyRider.get(key) ?? Infinity, this.ownRider.get(key) ?? Infinity, key];
  }

  /** The best rank among units: a merge unit may span several keys. */
  bestOf(keys: Iterable<string>): Rank {
    return [...keys].map(key => this.rankOf(key)).sort(compareRanks)[0] ?? this.rankOf('');
  }

  /** Whether the unit `key` claimed before the units `mine`: it merges first. */
  wentBefore(key: string, mine: Iterable<string>): boolean {
    return compareRanks(this.rankOf(key), this.bestOf(mine)) < 0;
  }
}
