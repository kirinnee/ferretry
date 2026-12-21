import { type RoundRole, type Task, type WorkBlock, type WorkConfig, WorkConfigSchema } from '../../contract/index.ts';
import { BoardError, BoardIndex, type WriteGuard } from '../../daemon/lib/board/index.ts';
import type { WorkDispatcher } from '../../daemon/lib/work/dispatch.ts';
import { WorkPlanJob } from '../../daemon/lib/work/plan-job.ts';
import { DeadlineSweep, type DeadlineSweepPorts } from '../../daemon/lib/work/deadline-sweep.ts';
import { LaneSetUnavailableError } from '../../daemon/lib/lanes/errors.ts';
import { type PlannerPorts, WorkPlanner } from '../../daemon/lib/work/planner.ts';
import { lanes, MACHINE, OTHER_PROJECT, PROJECT } from './board.ts';
import { workTask } from './work.ts';
import { triage } from '../unit/work/fixtures.ts';

export const LATER = '2026-10-30T10:01:00.000Z';
export const named = (name: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id: name,
});

export interface Rig {
  readonly planner: WorkPlanJob;
  readonly tasks: Map<string, Task>;
  readonly warnings: string[];
  readonly changed: string[];
  readonly writes: string[];
  /** The guard each write call carried, in order. */
  readonly guards: WriteGuard[];
  readonly set: {
    work: WorkConfig;
    live: Set<string>;
    roles: Map<string, number>;
    /** How many of a task's round ferrets (the first ones) belong to a round that has CLOSED: they hold a place but fill no reservation. */
    closed: Map<string, number>;
    spend: () => Promise<never> | undefined;
    /** The board's change counter now: the plan is read at it, and every commit (a test's own, a write's) bumps it. */
    revision: number;
    /** Runs ONCE at the start of the next write, before the task is read: a commit that races the plan (it bumps `revision` itself when it is one). */
    beforeWrite: (() => void) | undefined;
  };
  /** A commit by someone else: `change` edits the board and the counter moves, as every board commit moves it. */
  readonly commit: (change: () => void) => void;
}

export const rig = (
  tasks: readonly Task[],
  work: unknown = {},
  over: Partial<PlannerPorts & Pick<DeadlineSweepPorts, 'candidates'>> & {
    eligible?: () => Promise<readonly Task[]>;
    taskById?: (id: string) => Promise<Task | undefined>;
  } = {},
  dispatcher?: Pick<WorkDispatcher, 'run'>,
): Rig => {
  const map = new Map(tasks.map(task => [task.id as string, task]));
  const warnings: string[] = [];
  const changed: string[] = [];
  const writes: string[] = [];
  const guards: WriteGuard[] = [];
  const set = {
    // a planner a dispatcher acts through is tested with the switch on, unless the test sets it
    work: WorkConfigSchema.parse(over.dispatching === true ? { dispatch: 'on', ...(work as object) } : work),
    live: new Set<string>(),
    roles: new Map<string, number>(),
    closed: new Map<string, number>(),
    spend: (): Promise<never> | undefined => undefined,
    revision: 1,
    beforeWrite: undefined as (() => void) | undefined,
  };
  // `set.roles` says how many round ferrets a task runs: each is a distinct live ferret working that task in the rig's project
  const roundRows = (): RoundRole[] =>
    [...set.roles].flatMap(([task, count]) =>
      Array.from({ length: count }, (_, each) => ({
        task,
        ferret: `${task}-round-${each}`,
        project: PROJECT,
        ...(each < (set.closed.get(task) ?? 0) ? { open: false } : {}),
      })),
    );
  const roundFerrets = (): string[] => roundRows().map(row => row.ferret);
  const ports: PlannerPorts & Pick<DeadlineSweepPorts, 'candidates'> = {
    // the open rows and nothing else: what a deadline fail is decided from
    candidates: async () => [...map.values()],
    board: async () => ({
      tasks: [...map.values()],
      index: new BoardIndex([...map.values()], MACHINE),
      revision: set.revision,
    }),
    laneSets: async () => new Map([[PROJECT, lanes(PROJECT)]]),
    // a COPY: the planner's snapshot must not move when the test changes the roster afterwards; a round ferret is a live ferret
    live: async () => new Set([...set.live, ...roundFerrets()]),
    roles: async () => roundRows(),
    asks: async () => new Map(),
    spent: async () => ({ machineMicros: 1_000_000, byProjectMicros: new Map([[PROJECT, 1_000_000]]) }),
    work: () => set.work,
    write: async (id, decide, guard = {}) => {
      writes.push(id);
      guards.push(guard);
      const hook = set.beforeWrite;
      set.beforeWrite = undefined;
      hook?.();
      const out = await decide(map.get(id));
      if (out.task === null) return out.result;
      // the store's own predicate: the board is still at the counter the decision read, or nothing is written
      if (guard.revision !== undefined && guard.revision !== set.revision)
        throw new BoardError('version-conflict', 'the board moved after the decision read it');
      map.set(id, out.task);
      set.revision += 1;
      guard.committed?.(set.revision);
      return out.result;
    },
    now: () => LATER,
    changed: list => changed.push(...list.map(task => task.id as string)),
    diagnostics: { warn: message => warnings.push(message) },
    ...over,
  };
  // Test worlds supply W2 eligibility INSIDE their board snapshot, just like production wiring.
  const read = ports.board;
  const boardPorts = {
    ...ports,
    board: async (live: ReadonlySet<string>) => {
      const board = await read(live);
      const eligible = board.eligible ?? (over.eligible === undefined ? board.tasks : await over.eligible());
      return { ...board, eligible };
    },
  };
  const commit = (change: () => void): void => {
    change();
    set.revision += 1;
  };
  return {
    planner: new WorkPlanJob(
      new DeadlineSweep({
        ...ports,
        write: (async (id, decide) =>
          await ports.write(
            id,
            async current => {
              const next = await decide(current);
              return { ...next, result: next.result ? 'write' : 'same' };
            },
            {},
          )) as DeadlineSweepPorts['write'],
      }),
      new WorkPlanner(boardPorts),
      dispatcher as WorkDispatcher | undefined,
    ),
    tasks: map,
    warnings,
    changed,
    writes,
    guards,
    set,
    commit,
  };
};

export const stageOf = (r: Rig, id: string): string | undefined => r.tasks.get(id)?.work?.stage;
export const MOVED = { why: 'the board changed under it: it is planned again next tick' };

/** A lane source where Q's file is damaged while `state.bad` is set (a lane file edited by hand), P's never. */
export const damaged = (state: { bad: boolean }): Partial<PlannerPorts> => ({
  laneSets: async projects => {
    if (state.bad && projects.includes(OTHER_PROJECT)) throw new LaneSetUnavailableError('boards/q.json: not json');
    return new Map(
      [
        [PROJECT, lanes(PROJECT)],
        [OTHER_PROJECT, lanes(OTHER_PROJECT)],
      ].filter(([project]) => projects.includes(project as string)) as never,
    );
  },
});
