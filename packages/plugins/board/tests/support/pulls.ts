/** The notices as the seam of `lib/pulls` promises them, kept in memory, and the look over them: what a row about the watch needs and no more. */
import type { PullsFile, PullTimes, Task, TaskId } from '../../contract/index.ts';
import { PullLooks, type PullLooksPorts } from '../../daemon/lib/pulls/looks.ts';
import type { HeldPull, PullLook, PullNotices, PullOf, TrueNow } from '../../daemon/lib/pulls/types.ts';

export interface Notice {
  readonly id: number;
  readonly of: PullOf;
  now: TrueNow;
  taken: boolean;
  takenAt?: string;
  onPurpose?: true;
  hadIt?: true;
  over: boolean;
}

const hears = (of: PullOf): string => ('task' in of.hearer ? `&${of.hearer.task}` : of.hearer.follower);

export class MemoryNotices implements PullNotices {
  readonly rows: Notice[] = [];
  /** How often it was handed something. */
  handed = 0;
  /** Set: the next hand-over does not arrive. */
  failing: string | undefined;

  async held(): Promise<readonly HeldPull[]> {
    const by = new Map<string, { of: PullOf; states: HeldPull['states'][number][] }>();
    for (const { of, now, taken, takenAt, onPurpose, hadIt, over } of this.rows) {
      if (over) continue;
      const key = `${of.pull} ${hears(of)}`;
      const group = by.get(key) ?? { of, states: [] };
      group.states.push({
        state: now.state,
        of: now.of,
        taken,
        ...(now.once === true ? { once: true } : {}),
        ...(takenAt === undefined ? {} : { takenAt }),
        ...(onPurpose === undefined ? {} : { onPurpose }),
        ...(hadIt === undefined ? {} : { hadIt }),
      });
      by.set(key, group);
    }
    return [...by.values()];
  }

  async reconcile(looks: readonly PullLook[]): Promise<void> {
    if (this.failing !== undefined) throw new Error(this.failing);
    this.handed += 1;
    for (const { of, trueNow } of looks) {
      const open = this.rows.filter(row => !row.over && row.of.pull === of.pull && hears(row.of) === hears(of));
      const same = (row: Notice, now: TrueNow): boolean => row.now.state === now.state && row.now.of === now.of;
      for (const row of open) {
        // The line of the same state may change: it is no second notice.
        const still = trueNow.find(now => same(row, now));
        if (still === undefined) row.over = true;
        else row.now = still;
      }
      for (const now of trueNow)
        if (!open.some(row => same(row, now)))
          this.rows.push({ id: this.rows.length + 1, of, now, taken: false, over: false });
    }
  }

  /** What was told, in order: who hears it, the state and the line. */
  get told(): readonly (readonly [string, string, string])[] {
    return this.rows.filter(row => row.now.quiet !== true).map(({ of, now }) => [hears(of), now.state, now.line]);
  }
  get states(): readonly string[] {
    return this.told.map(([hearer, state]) => `${hearer} ${state}`);
  }
  /** What waits for somebody now. */
  get open(): readonly string[] {
    return this.rows
      .filter(row => !row.over && !row.taken && row.now.quiet !== true)
      .map(({ of, now }) => `${hears(of)} ${now.state}`);
  }
  /** The take of these runs out. */
  runOut(state: string): void {
    for (const row of this.rows)
      if (!row.over && row.now.state === state && row.taken) {
        Object.assign(row, { taken: false, hadIt: true });
        delete row.takenAt;
        delete row.onPurpose;
      }
  }
  take(state: string, at: string, onPurpose?: true): void {
    for (const row of this.rows)
      if (!row.over && row.now.state === state)
        Object.assign(row, { taken: true, takenAt: at, ...(onPurpose === undefined ? {} : { onPurpose }) });
  }
}

const EMPTY_PULLS: PullsFile = { format: 1, waiting: [], past: [], seen: {}, heard: {}, owed: [], follows: [] };
const PULL_TIMES: PullTimes = { greenAfter: 10, hangsAfter: 60, noChecksAfter: 15, takeWithin: 10 };

/** The look over notices and a file in memory. `began`: the machine looks since then; absent, this is its first look. */
export const pullWorld = (
  ports: Pick<PullLooksPorts, 'now'> & Partial<PullLooksPorts> & { readonly began?: string },
) => {
  const { began, ...given } = ports;
  const kept = { file: { ...EMPTY_PULLS, ...(began === undefined ? {} : { began }) } as PullsFile, writes: 0 };
  const notices = new MemoryNotices();
  const warnings: string[] = [];
  const looks = new PullLooks({
    kept: {
      read: async () => kept.file,
      update: async change => {
        const next = change(kept.file);
        if (next !== kept.file) kept.writes += 1;
        kept.file = next;
        return next;
      },
    },
    notices,
    tasks: async (_ids: readonly TaskId[]): Promise<readonly Task[]> => [],
    carryOut: async () => undefined,
    isGone: async () => false,
    spokenFor: async ferret => ferret,
    watching: () => true,
    times: () => PULL_TIMES,
    diagnostics: { warn: message => void warnings.push(message) },
    ...given,
  });
  return { looks, notices, kept, warnings };
};
