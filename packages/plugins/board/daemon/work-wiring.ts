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
  type AskRef,
  type BoardConfig,
  DEFAULT_WORK_CONFIG,
  type RoundRole,
  RoundRoleSchema,
  type RoundRolesSource,
  type Task,
  type TaskId,
  type WorkConfig,
  type WorkDispatchMode,
} from '../contract/index.ts';
import type { ConversationMessages } from './adapters/messages.ts';
import { UNIT_READ_STAGES } from './lib/work/units.ts';
import { ScheduledFerrets } from './adapters/scheduled-ferrets.ts';
import { UsageSpend } from './adapters/usage-spend.ts';
import { BoardUnavailableError, type BoardStore, readAtOneRevision } from './lib/board/index.ts';
import { openWorking } from './lib/board/working-index.ts';
import { BoardIndex } from './lib/board/graph.ts';
import { rosterHolds } from './lib/work/roster-holds.ts';
import { DeadlineSweep } from './lib/work/deadline-sweep.ts';
import type { HandOver } from './lib/work/intent.ts';
import { configDigestOf } from './lib/work/intent.ts';
import { idleHolder } from './lib/work/occupancy.ts';
import { Reconciler } from './lib/work/reconciler.ts';
import { startAuthorityRefusal } from './lib/work/start-authority.ts';
import { ROUNDS_START_BY_THEMSELVES } from './lib/work/rounds-orders.ts';
import { effectiveTopicOf } from './lib/work/view-facts.ts';
import { WorkPlanJob } from './lib/work/plan-job.ts';
import { WorkPlanner } from './lib/work/planner.ts';
import { isWorkTask } from './lib/work/to-scheduler.ts';
import { type RoundsNeeds, roundsParts } from './rounds-wiring.ts';

export interface WorkPlannerNeeds {
  readonly kernel: KernelPorts;
  readonly store: BoardStore;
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
  readonly ferrets: Pick<
    FerretsApi,
    'list' | 'start' | 'stop' | 'resume' | 'get' | 'causes' | 'reservationOf' | 'reservationsWith'
  >;
  /** Makes the ferret's focus the task (its anchor). */
  readonly focus: (ferret: string, task: Task) => Promise<void>;
  /** Says something to a ferret as the board. */
  readonly tell: (ferret: string, message: string, key: string) => Promise<void>;
  /** The hand-over of a unit's next step to its agent: one durable send straight to that helper, read back from the Mailbox's ledger. Absent: it waits. */
  readonly handOver?: HandOver;
  /** Who takes the orders for work no single ferret holds (Loops, through Board's `board.work-dispatch` hook), asked afresh each time. */
  readonly takers: () => readonly WorkDispatchTaker[];
  /** What rounds that start by themselves need. Absent: none does. */
  readonly rounds?: RoundsNeeds;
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

/** One page of what a carrier holds (the store never gives more than this), and how many pages are read before the answer is "busy". */
const HELD_PAGE = 50;
const MAX_HELD_PAGES = 20;

/** The most parents a topic lookup climbs: a task tree is never this deep, and a loop in `parent` ends the walk long before. */
const MAX_TOPIC_DEPTH = 64;

/** `roundsAllowed` is the code's own word on rounds that start by themselves; nothing but a test gives another. */
export const workPlanner = (
  needs: WorkPlannerNeeds,
  dispatch?: WorkDispatchNeeds,
  roundsAllowed: boolean = ROUNDS_START_BY_THEMSELVES,
): WorkPlanJob => {
  const { kernel } = needs;
  const diagnostics = { warn: (message: string): void => kernel.log.warn(message) };
  const shared = {
    now: () => kernel.clock.now() as string,
    changed: (tasks: readonly Task[]): void => {
      for (const task of tasks) kernel.events.publish(BoardChanged, { projectId: task.projectId, taskIds: [task.id] });
    },
    diagnostics,
  };
  const roundsRun = dispatch?.rounds !== undefined && roundsAllowed;
  const deadlines = new DeadlineSweep({
    ...shared,
    // A fail commits the stop it is owed only while a dispatcher is wired AND dispatch is on; off, nothing acts on a fail, as before dispatch existed.
    // While the board starts rounds and nothing else, only a make task is owed one: its rounds.
    stopConfig: task => {
      if (dispatch === undefined) return undefined;
      const work = needs.config()?.work ?? DEFAULT_WORK_CONFIG;
      const acts = work.dispatch === 'on' || (work.dispatch === 'rounds' && roundsRun && task.work.kind === 'make');
      return acts ? configDigestOf(work) : undefined;
    },
    candidates: async () => (await needs.store.read('open')).cards,
    write: async (id, decide) => await needs.store.write(id, decide),
  });
  // The lead of the topic the task's TOP task carries: the chain is read up to the top, one point read each. The planner and the dispatcher ask the SAME rule.
  const topicOfTask = async (task: Task): Promise<AskRef | null> => {
    const chain: Task[] = [task];
    for (let current = task; current.parent !== null && chain.length < MAX_TOPIC_DEPTH; ) {
      const parent: Task | undefined = await needs.store.get(current.parent.id);
      if (parent === undefined || chain.some(each => each.id === parent.id)) break;
      chain.push(parent);
      current = parent;
    }
    return effectiveTopicOf(task, new BoardIndex(chain, needs.machineId() ?? ''));
  };
  const leadOfTask = async (task: Task): Promise<string | undefined> => (await topicOfTask(task))?.ferret;
  const work = (): WorkConfig => needs.config()?.work ?? DEFAULT_WORK_CONFIG;
  const rounds =
    dispatch?.rounds === undefined || !roundsAllowed
      ? undefined
      : roundsParts({
          ...dispatch.rounds,
          store: needs.store,
          ferrets: dispatch.ferrets,
          takers: dispatch.takers,
          topicOf: topicOfTask,
          work,
          now: shared.now,
          machineId: needs.machineId,
          room: async id => await planner.roundsRoom(id),
        });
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

        const on = dispatch !== undefined && work().dispatch === 'on';
        const mode = on ? 'on' : rounds !== undefined && work().dispatch === 'rounds' ? 'rounds' : 'off';
        if (mode !== 'off' && snapshot.quarantined.length > 0)
          throw new Error('the open board contains unreadable tasks');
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
          dispatchMode: mode as WorkDispatchMode,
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

  const planner: WorkPlanner = new WorkPlanner({
    ...shared,
    board: snapshot,
    live: async () => new Set((await needs.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
    // The live round ferrets, one row each, read from every source with the tick's ONE roster. A source that throws (or answers
    // a row that is no `{task, ferret, project}`) is not skipped: it throws here, and the planner then takes capacity as unknown.
    roles: readRoles,
    // What starting a ready make task runs in all, asked of the takers of the scheduler's orders (a task they cannot weigh counts one).
    ...(dispatch === undefined
      ? {}
      : {
          dispatching: true,
          ...(rounds === undefined ? {} : { rounds: rounds.plan }),
          // The units of the plan are W2's own: its eligible set, read on the same store (dropped and archived tasks left out).
          // The unit's idle agent may take the next step only as a live helper, never the topic's lead (Ferrets' lineage proves a helper).
          mayContinue: async (step, ferret) =>
            ferret !== (await leadOfTask(step)) && (await new ScheduledFerrets(dispatch.ferrets).isHelper(ferret)),
          // The lead a parent task goes to and a helper is started under; why a ferret that is gone ended (the holder rule reads it).
          leadOf: leadOfTask,
          holderEnd: async ferret => await new ScheduledFerrets(dispatch.ferrets).endOf(ferret),
          // Whether the fact a REFUSED start waits on has changed: a lead appeared, a folder was registered, start authority was granted.
          refusalCleared: async (task, code) => {
            switch (code) {
              case 'no-lead':
                return (await leadOfTask(task)) !== undefined;
              case 'no-folder':
                return (await folderOfTask(task)) !== undefined;
              case 'no-authority':
                return startAuthorityRefusal(task) === undefined;
              case 'rounds-lead':
                return (await rounds?.leadRuns(task)) === true;
              case 'start-refused':
              case 'rounds-later':
              case 'rounds-ask':
                return false;
            }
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
  const liveRoster = async (): Promise<ReadonlySet<string>> =>
    new Set((await dispatch.ferrets.list({ live: true })).map(ferret => ferret.id as string));
  const reconciler = new Reconciler({
    now: shared.now,
    enabled: () => (needs.config()?.work ?? DEFAULT_WORK_CONFIG).dispatch === 'on',
    work: () => needs.config()?.work ?? DEFAULT_WORK_CONFIG,
    intents: async () => await needs.store.openIntents(),
    task: async id => await needs.store.get(id),
    live: liveRoster,
    leadOf: leadOfTask,
    folderOf: folderOfTask,
    takers: dispatch.takers,
    ferrets: {
      startHelper: async job => await ferrets.startHelper(job),
      resume: async (ferret, message) => await ferrets.resume(ferret, message),
      endOf: async ferret => await ferrets.endOf(ferret),
      isHelper: async ferret => await ferrets.isHelper(ferret),
      stop: async (ferret, how, reason) => await ferrets.stop(ferret, how, reason),
      reservationOf: async key => await dispatch.ferrets.reservationOf(key),
      reservationsWith: async prefix => await dispatch.ferrets.reservationsWith(prefix),
    },
    ...(dispatch.handOver === undefined ? {} : { handOver: dispatch.handOver }),
    ...(rounds === undefined ? {} : { rounds: rounds.orders }),
    told: dispatch.tell,
    focus: dispatch.focus,
    // ONE observation of a carrier, for a hand-over and a release alike: the task and EVERY page of what the ferret holds are read at one stable
    // board revision (a board that keeps changing is `churn`, never an answer), and its live round roles are read inside that same window, AFTER
    // them, so a role a round runner published while the pages were read is seen and a card written after the last read is not missed.
    carrier: async (ferret, except) => {
      const roleHeld = async (): Promise<boolean> =>
        (await readRoles(await liveRoster())).some(role => role.ferret === ferret);
      let seen: { readonly task: Task | undefined; readonly busy: boolean };
      try {
        seen = await readAtOneRevision(
          async () => await needs.store.version(),
          async () => {
            const task = await needs.store.get(except);
            let after: TaskId | undefined;
            for (let page = 0; page < MAX_HELD_PAGES; page += 1) {
              const held = await needs.store.ferretPage([ferret], {
                limit: HELD_PAGE,
                ...(after === undefined ? {} : { after }),
              });
              if (
                held.cards.some(
                  card => card.assignee === ferret && card.id !== except && isWorkTask(card) && !idleHolder(card),
                )
              )
                return { task, busy: true };
              const last = held.cards.at(-1);
              if (held.next === null || last === undefined) return { task, busy: await roleHeld() };
              after = last.id;
            }
            // more than the bound: it cannot be shown to hold nothing, so it is held
            return { task, busy: true };
          },
          'what the carrier holds',
        );
      } catch (error) {
        if (error instanceof BoardUnavailableError) return { kind: 'churn' };
        throw error;
      }
      if (seen.busy) return { kind: 'busy' };
      return { kind: 'idle', task: seen.task };
    },
    assigned: async ferrets => new Set((await needs.store.workHeldBy(ferrets)).flatMap(task => task.assignee ?? [])),
    write: async (id, decide) => await needs.store.write(id, decide),
    changed: shared.changed,
    diagnostics,
    bin: dispatch.bin,
  });
  return new WorkPlanJob(deadlines, planner, reconciler, async waits => {
    await rounds?.unread.look(waits).catch((error: unknown) => {
      diagnostics.warn(`the owner could not be told what cannot be read for the rounds: ${String(error)}`);
    });
  });
};
