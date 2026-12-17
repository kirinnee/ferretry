/**
 * The planner's ports, made from what the board world and the kernel hold (Work wiring E5). One place knows which store call,
 * which ferrets call and which Usage call answers each question the planner asks, so the planner itself imports none of them.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { ProjectIdSchema, type ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { UsageApi } from '@ferretry/plugin-usage/contract';
import { BoardChanged, type BoardConfig, DEFAULT_WORK_CONFIG, type RoundRolesSource } from '../contract/index.ts';
import { UsageSpend } from './adapters/usage-spend.ts';
import { type BoardService, type BoardStore, readAtOneRevision, type TaskObligations } from './lib/board/index.ts';
import { openWorking } from './lib/board/working-index.ts';
import { BoardIndex } from './lib/board/graph.ts';
import { rosterHolds } from './lib/work/roster-holds.ts';
import { WorkPlanner, dependencyTargets } from './lib/work/planner.ts';
import type { BoardProjectId } from '../contract/index.ts';

export interface WorkPlannerNeeds {
  readonly kernel: KernelPorts;
  readonly store: BoardStore;
  readonly service: Pick<BoardService, 'laneSetsFor'>;
  /** Holds the named projects' lane sets still while the work runs (a lane edit waits for it). */
  readonly holdLanes: <T>(projects: readonly BoardProjectId[], work: () => Promise<T>) => Promise<T>;
  readonly obligations: Pick<TaskObligations, 'openAll'>;
  readonly ferrets: Pick<FerretsApi, 'list'>;
  readonly machineId: () => string | undefined;
  readonly config: () => BoardConfig | undefined;
  readonly usage: () => Pick<UsageApi, 'spentToday'> | undefined;
  readonly projects: () => Pick<ProjectsApi, 'find'> | undefined;
  /** Who says how many ferrets each task's rounds run (the round runner, once it exists), asked afresh each time. */
  readonly roundRoles: () => readonly RoundRolesSource[];
  /** The IANA zone the owner's spend day is read in. */
  readonly zone: string;
}

export const workPlanner = (needs: WorkPlannerNeeds): WorkPlanner => {
  const { kernel } = needs;
  const diagnostics = { warn: (message: string): void => kernel.log.warn(message) };
  return new WorkPlanner({
    board: async live =>
      // The open board, the roster's holdings and the versions of what dependencies point at are ONE snapshot: no card was
      // written while they were read (a board that keeps changing is refused, and the planner then plans nothing).
      await readAtOneRevision(
        async () => await needs.store.version(),
        async () => {
          const snapshot = await openWorking(needs.store);
          // Capacity counts the LIVE ROSTER (the one snapshot the tick took): a ferret keeps its slot until it stops, whatever
          // became of its task (failed, dropped, finished, archived), in every project it holds Work in. A live ferret's project
          // the open board does not show stands in by one Work task it is assigned there, read by assignee alone. A read that
          // cannot answer for the whole roster throws, and the planner then plans nothing.
          const cards = [...snapshot.cards, ...(await rosterHolds(needs.store, live, snapshot.cards))];
          const index = new BoardIndex(cards, needs.machineId() ?? '');
          return { tasks: cards, index, versions: await needs.store.versionsOf(dependencyTargets(cards, index)) };
        },
        'the board',
      ),
    laneSets: async projects => await needs.service.laneSetsFor(projects),
    holdLanes: needs.holdLanes,
    live: async () => new Set((await needs.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
    roles: async () => {
      const roles = new Map<string, number>();
      for (const source of needs.roundRoles()) {
        try {
          for (const [task, count] of await source.liveRoles()) roles.set(task, (roles.get(task) ?? 0) + count);
        } catch (error) {
          diagnostics.warn(`a round-roles source failed: ${String(error instanceof Error ? error.message : error)}`);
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
    now: () => kernel.clock.now() as string,
    changed: tasks => {
      for (const task of tasks) kernel.events.publish(BoardChanged, { projectId: task.projectId, taskIds: [task.id] });
    },
    diagnostics,
  });
};
