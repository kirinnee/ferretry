/**
 * The planner's ports, made from what the board world and the kernel hold (Work wiring E5). One place knows which store call,
 * which ferrets call and which Usage call answers each question the planner asks, so the planner itself imports none of them.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { ProjectIdSchema, type ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { UsageApi } from '@ferretry/plugin-usage/contract';
import {
  BoardChanged,
  type BoardConfig,
  DEFAULT_WORK_CONFIG,
  RoundRoleSchema,
  type RoundRolesSource,
  type Task,
} from '../contract/index.ts';
import { UsageSpend } from './adapters/usage-spend.ts';
import { type BoardService, type BoardStore, readAtOneRevision, type TaskObligations } from './lib/board/index.ts';
import { openWorking } from './lib/board/working-index.ts';
import { BoardIndex } from './lib/board/graph.ts';
import { rosterHolds } from './lib/work/roster-holds.ts';
import { DeadlineSweep } from './lib/work/deadline-sweep.ts';
import { WorkPlanJob } from './lib/work/plan-job.ts';
import { WorkPlanner } from './lib/work/planner.ts';

export interface WorkPlannerNeeds {
  readonly kernel: KernelPorts;
  readonly store: BoardStore;
  readonly service: Pick<BoardService, 'laneSetsFor'>;
  readonly obligations: Pick<TaskObligations, 'openAll'>;
  readonly ferrets: Pick<FerretsApi, 'list'>;
  readonly machineId: () => string | undefined;
  readonly config: () => BoardConfig | undefined;
  readonly usage: () => Pick<UsageApi, 'spentToday'> | undefined;
  readonly projects: () => Pick<ProjectsApi, 'find'> | undefined;
  /** The sources of live round ferrets (Loops, through Board's `board.round-roles` hook), asked afresh each time. */
  readonly roundRoles: () => readonly RoundRolesSource[];
  /** The IANA zone the owner's spend day is read in. */
  readonly zone: string;
}

export const workPlanner = (needs: WorkPlannerNeeds): WorkPlanJob => {
  const { kernel } = needs;
  const diagnostics = { warn: (message: string): void => kernel.log.warn(message) };
  const shared = {
    now: () => kernel.clock.now() as string,
    changed: (tasks: readonly Task[]): void => {
      for (const task of tasks) kernel.events.publish(BoardChanged, { projectId: task.projectId, taskIds: [task.id] });
    },
    diagnostics,
  };
  const deadlines = new DeadlineSweep({
    ...shared,
    candidates: async () => (await needs.store.read('open')).cards,
    write: async (id, decide) => await needs.store.write(id, decide),
  });
  const planner = new WorkPlanner({
    ...shared,
    board: async live =>
      // The open board and the roster's holdings are ONE snapshot: no card was written while they were read (a board that keeps
      // changing is refused, and the planner then plans nothing). The snapshot is named by the board's change counter, which a
      // write the plan makes must still find the board at.
      await readAtOneRevision(
        async () => await needs.store.version(),
        async revision => {
          const snapshot = await openWorking(needs.store);
          // Capacity counts the LIVE ROSTER (the one snapshot the tick took): a ferret keeps its slot until it stops, whatever
          // became of its task (failed, dropped, finished, archived), in every project it holds Work in. A live ferret's project
          // the open board does not show stands in by one Work task it is assigned there, read by assignee alone. A read that
          // cannot answer for the whole roster throws, and the planner then plans nothing.
          const cards = [...snapshot.cards, ...(await rosterHolds(needs.store, live, snapshot.cards))];
          const index = new BoardIndex(cards, needs.machineId() ?? '');
          return { tasks: cards, index, revision };
        },
        'the board',
      ),
    laneSets: async projects => await needs.service.laneSetsFor(projects),
    live: async () => new Set((await needs.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
    // The live round ferrets of each task, read from every source with the tick's ONE roster. A source that throws (or answers
    // a row that is no `{task, ferret, project}`) is not skipped: it throws here, and the planner then takes capacity as unknown.
    roles: async live => {
      const seen = new Set<string>();
      const roles = new Map<string, number>();
      for (const source of needs.roundRoles()) {
        for (const row of await source.liveRoles(live)) {
          const role = RoundRoleSchema.parse(row);
          const key = `${role.task}\u0000${role.ferret}`;
          if (!live.has(role.ferret) || seen.has(key)) continue;
          seen.add(key);
          roles.set(role.task, (roles.get(role.task) ?? 0) + 1);
        }
      }
      return roles;
    },
    asks: async () => {
      const open = await needs.obligations.openAll();
      return new Map(
        [...open].flatMap(([task, entries]) => {
          const first = entries[0];
          return first === undefined ? [] : [[task, `${first.ferret}/${first.ask}`] as const];
        }),
      );
    },
    spent: async scopes => {
      const usage = needs.usage();
      if (usage === undefined) throw new Error('Usage is off, so what was spent today is unknown');
      return await new UsageSpend({
        usage,
        // A folder the lookup cannot give (Projects is absent, the project is not registered) is UNKNOWN spend, never zero.
        folderOf: async project => {
          const id = ProjectIdSchema.safeParse(project);
          return id.success ? (await needs.projects()?.find(id.data))?.path : undefined;
        },
        zone: needs.zone,
      }).spent(scopes);
    },
    work: () => needs.config()?.work ?? DEFAULT_WORK_CONFIG,
    write: async (id, decide, guard) => await needs.store.write(id, decide, undefined, guard),
  });
  return new WorkPlanJob(deadlines, planner);
};
