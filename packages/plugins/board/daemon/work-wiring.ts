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
  type WorkDispatchTaker,
  type BoardConfig,
  DEFAULT_WORK_CONFIG,
  type RoundRole,
  RoundRoleSchema,
  type RoundRolesSource,
  type Task,
  type TaskId,
} from '../contract/index.ts';
import type { ConversationMessages } from './adapters/messages.ts';
import { UNIT_READ_STAGES } from './lib/work/units.ts';
import { ScheduledFerrets } from './adapters/scheduled-ferrets.ts';
import { UsageSpend } from './adapters/usage-spend.ts';
import { type BoardService, type BoardStore, readAtOneRevision, type TaskObligations } from './lib/board/index.ts';
import { openWorking } from './lib/board/working-index.ts';
import { BoardIndex } from './lib/board/graph.ts';
import { rosterHolds } from './lib/work/roster-holds.ts';
import { DeadlineSweep } from './lib/work/deadline-sweep.ts';
import { type HandOverDelivery, WorkDispatcher } from './lib/work/dispatch.ts';
import { startAuthorityRefusal } from './lib/work/start-authority.ts';
import { effectiveTopicOf } from './lib/work/view-facts.ts';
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

/** What the dispatcher needs besides what the planner does: the Ferrets calls that start, stop and resume, and the words to a ferret. */
export interface WorkDispatchNeeds {
  readonly ferrets: Pick<FerretsApi, 'list' | 'start' | 'stop' | 'resume' | 'get'>;
  /** Makes the ferret's focus the task (its anchor). */
  readonly focus: (ferret: string, task: Task) => Promise<void>;
  /** Says something to a ferret as the board. */
  readonly tell: (ferret: string, message: string, key: string) => Promise<void>;
  /** The hand-over of a unit's next step to its agent: one durable send straight to that helper, followed to Ferrets' fate (E6h). Absent: `tell`. */
  readonly handOver?: HandOverDelivery;
  /** Who takes the orders for work no single ferret holds (Loops, through Board's `board.work-dispatch` hook), asked afresh each time. */
  readonly takers: () => readonly WorkDispatchTaker[];
  readonly bin: string;
}

/**
 * What the board says to a ferret, as the dispatch's `tell` (Conversation when it is on, held with a warning when it is off): `key` makes a
 * resend one message. Built here, from the messenger Board already has, so the composition root `wiring.ts` is not touched.
 */
export const boardTell =
  (messages: Pick<ConversationMessages, 'send'>): WorkDispatchNeeds['tell'] =>
  async (ferret, message, key) => {
    await messages.send(ferret, message, `board-${key}`);
  };

/** The most parents a topic lookup climbs: a task tree is never this deep, and a loop in `parent` ends the walk long before. */
const MAX_TOPIC_DEPTH = 64;

export const workPlanner = (needs: WorkPlannerNeeds, dispatch?: WorkDispatchNeeds): WorkPlanJob => {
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
  // The lead of the topic the task's TOP task carries: the chain is read up to the top, one point read each. The planner and the dispatcher ask the SAME rule.
  const leadOfTask = async (task: Task): Promise<string | undefined> => {
    const chain: Task[] = [task];
    for (let current = task; current.parent !== null && chain.length < MAX_TOPIC_DEPTH; ) {
      const parent: Task | undefined = await needs.store.get(current.parent.id);
      if (parent === undefined || chain.some(each => each.id === parent.id)) break;
      chain.push(parent);
      current = parent;
    }
    return effectiveTopicOf(task, new BoardIndex(chain, needs.machineId() ?? ''))?.ferret;
  };
  const folderOfTask = async (task: Task): Promise<string | undefined> => {
    const project = ProjectIdSchema.safeParse(task.projectId);
    return project.success ? (await needs.projects()?.find(project.data))?.path : undefined;
  };
  const readRoles = async (live: ReadonlySet<string>): Promise<readonly RoundRole[]> => {
    const roles: RoundRole[] = [];
    for (const source of needs.roundRoles())
      for (const row of await source.liveRoles(live)) roles.push(RoundRoleSchema.parse(row));
    return roles;
  };
  const snapshot = async (live: ReadonlySet<string>, task?: TaskId) =>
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

        const on = dispatch !== undefined && (needs.config()?.work ?? DEFAULT_WORK_CONFIG).dispatch === 'on';
        if (on && snapshot.quarantined.length > 0) throw new Error('the open board contains unreadable tasks');
        const completed = on
          ? (await needs.store.workAt(['done'], { requireWhole: true })).filter(
              task => task.assignee !== null && live.has(task.assignee),
            )
          : [];
        // Failed work with a live role needs stop reconciliation even when another holding represents its capacity.
        const failed = on ? await needs.store.workAt(['failed'], { requireWhole: true }) : [];
        const target = task === undefined ? undefined : await needs.store.get(task);
        const whole = [
          ...new Map(
            [...cards, ...completed, ...failed, ...(target === undefined ? [] : [target])].map(task => [task.id, task]),
          ).values(),
        ];
        return {
          tasks: whole,
          index: new BoardIndex(whole, needs.machineId() ?? ''),
          revision,
          dispatchMode: on ? ('on' as const) : ('off' as const),
          live,
          ...(on
            ? {
                eligible: await needs.store.workAt(UNIT_READ_STAGES, { requireWhole: true }),
                roles: await readRoles(live),
              }
            : {}),
        };
      },
      'the board',
    );

  const planner = new WorkPlanner({
    ...shared,
    board: snapshot,
    laneSets: async projects => await needs.service.laneSetsFor(projects),
    live: async () => new Set((await needs.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
    // The live round ferrets, one row each, read from every source with the tick's ONE roster. A source that throws (or answers
    // a row that is no `{task, ferret, project}`) is not skipped: it throws here, and the planner then takes capacity as unknown.
    roles: readRoles,
    // What starting a ready make task runs in all, asked of the takers of the scheduler's orders (a task they cannot weigh counts one).
    ...(dispatch === undefined
      ? {}
      : {
          dispatching: true,
          // The units of the plan are W2's own: its eligible set, read on the same store (dropped and archived tasks left out).
          // The unit's idle agent may take the next step only as a live helper, never the topic's lead (Ferrets' lineage proves a helper).
          mayContinue: async (step, ferret) =>
            ferret !== (await leadOfTask(step)) && (await new ScheduledFerrets(dispatch.ferrets).isHelper(ferret)),
          // A task the dispatcher cannot start (no topic lead, no project folder here) waits and takes no place: startable work behind it is considered.
          startability: async tasks => {
            const why = new Map<TaskId, string>();
            for (const task of tasks) {
              const unauthorized = startAuthorityRefusal(task);
              if (unauthorized !== undefined) why.set(task.id, unauthorized);
              else if ((await leadOfTask(task)) === undefined)
                why.set(task.id, 'it has no topic lead, and a helper always has a parent');
              else if ((await folderOfTask(task)) === undefined)
                why.set(task.id, 'it is not filed under a project folder on this machine');
            }
            return why;
          },
          startFerrets: async (tasks: readonly TaskId[]) => {
            const weights = new Map<TaskId, number>();
            for (const taker of dispatch.takers())
              for (const task of tasks) {
                const ferrets = await taker.startFerrets?.(task);
                if (ferrets !== undefined) weights.set(task, Math.max(ferrets, weights.get(task) ?? 1));
              }
            return weights;
          },
        }),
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
    write: async (id, decide, guard) => await needs.store.write(id, decide, undefined, undefined, guard),
  });
  if (dispatch === undefined) return new WorkPlanJob(deadlines, planner);
  const ferrets = new ScheduledFerrets(dispatch.ferrets);
  const dispatcher = new WorkDispatcher({
    now: shared.now,
    task: async id => await needs.store.get(id),
    snapshot: async task =>
      await snapshot(new Set((await dispatch.ferrets.list({ live: true })).map(ferret => ferret.id as string)), task),
    live: async () => new Set((await dispatch.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
    leadOf: leadOfTask,
    folderOf: folderOfTask,
    takers: dispatch.takers,
    ferrets: {
      startHelper: async job => await ferrets.startHelper(job),
      resume: async (ferret, message) => await ferrets.resume(ferret, message),
      endOf: async ferret => await ferrets.endOf(ferret),
      isHelper: async ferret => await ferrets.isHelper(ferret),
      stop: async (ferret, how, reason) => await ferrets.stop(ferret, how, reason),
    },
    told: dispatch.tell,
    ...(dispatch.handOver === undefined ? {} : { delivery: dispatch.handOver }),
    focus: dispatch.focus,
    write: async (id, decide, guard) => await needs.store.write(id, decide, undefined, undefined, guard),
    changed: shared.changed,
    diagnostics,
    bin: dispatch.bin,
    enabled: () => (needs.config()?.work ?? DEFAULT_WORK_CONFIG).dispatch === 'on',
  });
  return new WorkPlanJob(deadlines, planner, dispatcher);
};
