/**
 * Reversible capacity planning. Deadline failures are committed by a separate sweep before this planner runs; the plan still
 * READS each task's deadline (Part D's `plan()` owns "an overdue row plans nothing" and lists it in `plan.failed`), so a lapsed row
 * is never assigned, stalled or resumed, and the exposed plan shows who the next tick fails. The planner WRITES no fail.
 *
 * A PREVIEW IS A TICK: `preview()` is the same pass as `tick()` run through a {@link Recording} (it records each write instead of
 * making it and reads its own writes back), so it reports exactly what the tick would, on the same clock and roster.
 */
import { InstantSchema } from '@ferretry/std';
import {
  type BoardProjectId,
  type LaneSet,
  type RoundRole,
  type Task,
  type TaskId,
  type WorkConfig,
  CardSchema,
  projectUsdPerDay,
} from '../../../contract/index.ts';
import { BoardIndex } from '../board/graph.ts';
import { BoardError, type BoardDiagnostics, type WriteGuard } from '../board/index.ts';
import { type Effects, liveEffects } from './effects.ts';
import { occupancyOf } from './occupancy.ts';
import { type PlanWrite, resumeWrite, stallWrite } from './plan-writes.ts';
import { plan, type Plan } from './scheduler.ts';
import { isOrderedKind } from './holder-action.ts';
import { isReadyStep, parentsOf, unitStepsOf } from './unit-steps.ts';
import {
  closedProjects,
  isWorkTask,
  type PlanFacts,
  type SpentToday,
  toScheduleInput,
  type WorkTask,
} from './to-scheduler.ts';

/** The scopes a spend figure is wanted for: only the ones with a limit set are read. */
export interface SpendScopes {
  readonly machine: boolean;
  readonly projects: readonly BoardProjectId[];
}

export interface PlannerPorts {
  /**
   * The open working set of the board and the live ferrets' holdings: the tasks and the index they sit in. It is handed the
   * ONE roster snapshot of this tick (`live`), so who holds a slot is mapped from the same ferrets the plan counts.
   * `revision` is the board's change counter the snapshot was read at: a stall or a resume commits only while the board is
   * still at it.
   */
  readonly board: (live: ReadonlySet<string>) => Promise<{
    readonly tasks: readonly Task[];
    readonly index: BoardIndex;
    readonly revision: number;
  }>;
  /** The lane sets of these projects. It may throw for a damaged one: the planner asks ONE project at a time and leaves a project it cannot read alone. */
  readonly laneSets: (projects: readonly BoardProjectId[]) => Promise<PlanFacts['laneSets']>;
  /** The ferrets that are not stopped: read ONCE per tick, and a read that fails makes capacity unknown for that tick. */
  readonly live: () => Promise<ReadonlySet<string>>;
  /**
   * The live round ferrets, one row each (Loops answers through the board's `board.round-roles` hook), read against the tick's ONE
   * roster. It throws when any source cannot answer for all its roles: capacity is then UNKNOWN for the tick, never "no rounds".
   */
  readonly roles: (live: ReadonlySet<string>) => Promise<readonly RoundRole[]>;
  /**
   * How many ferrets each of these tasks' work runs in all (D6: the plan counts every ferret a start launches or will launch: the helper, and for a
   * make task with an active run its builder or fixer and its reviewers). A task a taker cannot weigh is absent (one ferret). It throws
   * when a source cannot answer: capacity is then UNKNOWN for the tick, like the round roles. Absent: nobody weighs, every start is one.
   */
  readonly startFerrets?: (tasks: readonly TaskId[]) => Promise<ReadonlyMap<TaskId, number>>;
  /**
   * Whether a dispatcher is WIRED to act on the plan this planner makes (it acts only while `work.dispatch` is on). Then the plan is made for what the dispatcher can do: it pauses nothing
   * (emergency preemption is the follow-up E6p) and a make or watch task nobody holds waits (its rounds are the lead's own until the
   * wave starter), so no start counts on a place that never frees and no task holds a place nothing will use. Absent: the plan is a
   * plain reading.
   */
  readonly dispatching?: boolean;
  /**
   * Why each of these tasks could not be started by the dispatcher now (no topic lead, no folder), for the ones it cannot: they wait and take no
   * place, so startable work behind them is considered. Absent: none is read as unstartable.
   */
  readonly startability?: (tasks: readonly WorkTask[]) => Promise<ReadonlyMap<TaskId, string>>;
  /**
   * W2's authoritative eligible set (plans, work, built, proven, stalled: dropped and archived left out), read on the board's own store: the units the
   * plan uses are the units `fy board units` shows. Absent: the open board.
   */
  readonly eligible?: () => Promise<readonly Task[]>;
  /** One task, by id, wherever it is (a finished predecessor is on no open board): who held the task a step waits for. */
  readonly taskById?: (id: TaskId) => Promise<Task | undefined>;
  /** Whether `ferret` may take `step` as its unit's next step: a live helper that is not the topic's lead. Absent: no agent takes a step. */
  readonly mayContinue?: (step: Task, ferret: string) => Promise<boolean>;
  /** The open ask of each task that has one. */
  readonly asks: () => Promise<ReadonlyMap<string, string>>;
  readonly spent: (scopes: SpendScopes) => Promise<SpentToday>;
  readonly work: () => WorkConfig;
  /**
   * One task's read-decide-write, inside that task's serial section (`BoardStore.write`). `guard` is the board's change counter
   * a stall or a resume was planned at (it commits only while the board is still at it, otherwise a `version-conflict` and
   * nothing is written) and the callback that names the counter the commit left it at.
   */
  readonly write: Effects['write'];
  /** The instant now, as the injected clock says it. */
  readonly now: () => string;
  /** Tells the board's readers these tasks changed (a wake-up, never the truth). */
  readonly changed: Effects['changed'];
  readonly diagnostics: BoardDiagnostics;
}

/** One task the plan wanted to write and could not, and why in words. */
export interface PlanRefusal {
  readonly task: TaskId;
  readonly why: string;
}

/** What one planning pass saw and did. */
export interface WorkPlanReport {
  readonly at: string;
  /** The plan, or `null` when the board could not be read as a schedule (the reason is in `problem`). */
  readonly plan: Plan | null;
  readonly problem?: string;
  /** A spend limit is set and Usage could not say what was spent: the plan was made without that figure. */
  readonly spendUnread?: true;
  /** Stalled tasks left stalled because a spend limit applies and today's spend is unknown: nothing clears a stall on a guess. */
  readonly kept: readonly TaskId[];
  readonly stalled: readonly TaskId[];
  readonly resumed: readonly TaskId[];
  readonly refused: readonly PlanRefusal[];
  /** Projects this pass left alone (nothing started, stalled or resumed there) and why: one project never stops the others. */
  readonly closed: readonly { readonly project: string; readonly why: string }[];
  /** Whether a dispatcher acts on this plan: `work.dispatch` is on AND one is wired. */
  readonly dispatchMode: 'off' | 'on';
  /** Failed tasks whose work a live ferret still holds: the next tick stops it again. */
  readonly stopping: readonly TaskId[];
  /** Leaf tasks at work a live non-lead ferret holds: a unit hand-over sent to it is followed until delivered. */
  readonly delivering: readonly TaskId[];
  /** A ready step whose unit's idle agent takes it (W1); only while dispatch is on. */
  readonly continues: readonly { readonly task: TaskId; readonly ferret: string }[];
}

const EMPTY: Pick<
  WorkPlanReport,
  'stalled' | 'resumed' | 'refused' | 'kept' | 'continues' | 'stopping' | 'delivering'
> = {
  continues: [],
  stopping: [],
  delivering: [],
  kept: [],
  stalled: [],
  resumed: [],
  refused: [],
};

interface Computed {
  readonly stopping: readonly TaskId[];
  readonly delivering: readonly TaskId[];
  /** The dispatch mode of the config this plan was made from: the report says it, and a dispatcher applies the plan only while it is still the effective one. */
  readonly mode: 'off' | 'on';
  readonly continues: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** The facts besides the tasks that the plan was made from. */
  readonly facts: PlanFacts;
  /** The board's change counter the plan was read at. */
  readonly revision: number;
  readonly plan: Plan;
  readonly byId: ReadonlyMap<TaskId, WorkTask>;
  readonly unread: Unread;
  /** The projects left alone this pass, each with why (lanes unreadable, or a money figure the scheduler cannot hold). */
  readonly closed: ReadonlyMap<string, string>;
}

/** The lane sets of some projects, read one project at a time: the ones that could be read, and the sentence why for each that could not. */
interface LaneRead {
  readonly sets: Map<BoardProjectId, LaneSet>;
  readonly unreadable: Map<string, string>;
}

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

const closedList = (closed: ReadonlyMap<string, string>): WorkPlanReport['closed'] =>
  [...closed].map(([project, why]) => ({ project, why }));

/** Whether any scope's spend went unread. */
const anyUnread = (unread: Unread): boolean => unread.machine || unread.projects.size > 0;

/** Which scopes' spend could not be read, each on its own: a machine limit and a project limit fail separately. */
interface Unread {
  readonly machine: boolean;
  readonly projects: ReadonlySet<string>;
}

/** Whether a spend limit that applies to tasks of this project is one whose figure could not be read. */
const limitUnread = (work: WorkConfig, project: string, unread: Unread): boolean =>
  (unread.machine && work.capacity.machine.usdPerDay !== undefined) ||
  (unread.projects.has(project) && projectUsdPerDay(work, project) !== undefined);

/** What a plan says about ONE task. `keep` is a stalled task left as it is because its spend limit cannot be read ("spend unknown"). */
type Decision = 'stall' | 'resume' | 'keep' | 'none';

/**
 * The stalled tasks that must STAY stalled: a spend limit applies and cannot be read, and nobody works the task (an outage never
 * clears a spend stall, and one a live ferret or a round works is not waiting for anything: it runs). The scheduler reads them as
 * absent, so they neither reserve a slot nor nominate a victim; the same set is what a tick leaves and a preview reports as kept.
 */
const mustStayStalled = (
  tasks: readonly WorkTask[],
  held: ReadonlySet<TaskId>,
  work: WorkConfig,
  unread: Unread,
): ReadonlySet<TaskId> =>
  new Set(
    tasks
      .filter(task => task.work.stage === 'stalled' && task.work.resumeTo === 'work')
      .filter(task => !held.has(task.id) && limitUnread(work, task.projectId, unread))
      .map(task => task.id),
  );

const decisionOf = (task: WorkTask, made: Plan, facts: PlanFacts, closed: ReadonlyMap<string, string>): Decision => {
  // A project left alone: nothing else is written there.
  if (closed.has(task.projectId)) return 'none';
  if (made.stalled.some(each => each.card === task.id)) return 'stall';
  // Only a stall this job wrote (it returns to `work`) is this job's to clear; another phase's stall is theirs.
  if (task.work.stage !== 'stalled' || task.work.resumeTo !== 'work') return 'none';
  return facts.keep?.has(task.id) === true ? 'keep' : 'resume';
};

/** What a plan does with each task: the one set of decisions a tick writes and a preview reports. */
interface Decisions {
  /** The tasks the plan stalls, in its order, each with why. */
  readonly stall: Plan['stalled'];
  readonly why: ReadonlyMap<TaskId, string>;
  /** The stalled tasks that go back to the stage they left. */
  readonly resume: readonly TaskId[];
  /** The stalled tasks left stalled: a spend limit applies and today's spend is unknown. */
  readonly kept: readonly TaskId[];
}

/**
 * ONE rule for a tick and its preview. A task still `stalled` that the plan neither stalled nor failed leaves it: it fits now, or
 * something else holds it. One that is overdue (the plan's `failed`, Part D's rule) is left to the deadline sweep, never resumed:
 * a fail the sweep could not commit this tick (its write was refused) is tried again next tick, and the task stays where it is.
 */
const decisionsOf = (computed: Computed): Decisions => {
  const { plan: made, byId } = computed;
  const waiting = new Set([...made.stalled, ...made.failed].map(each => each.card));
  const resume: TaskId[] = [];
  const kept: TaskId[] = [];
  for (const [id, task] of byId) {
    if (waiting.has(id)) continue;
    const decision = decisionOf(task, made, computed.facts, computed.closed);
    if (decision === 'keep') kept.push(id);
    else if (decision === 'resume') resume.push(id);
  }
  return { stall: made.stalled, why: new Map(made.stalled.map(each => [each.card, each.why])), resume, kept };
};

/** The local tasks a task's dependencies point at: where each sits decides which lane sets are read. */
const targetsOf = (task: Task, index: BoardIndex): readonly TaskId[] => [
  ...new Set(task.dependsOn.filter(each => index.isLocal(each.task)).map(each => each.task.id)),
];

/** One pure rule of a write: the task as it is read, and the instant, make the write (or say there is none). */
type Make = (task: WorkTask, now: string) => PlanWrite;

/** How many times one tick plans again when the board moved under a write (then the next tick takes over). */
const REPLANS = 3;

/** Why a write that rests on the board's counter was not made. */
const MOVED = 'the board changed under it: it is planned again next tick';

/** What one pass wrote and left: the writes accumulate over a tick's passes, the rest is the last pass's. */
interface Wrote {
  readonly stalled: Set<TaskId>;
  readonly resumed: Set<TaskId>;
}

/** What one pass reports besides what it wrote, and whether a board that moved cut it short. */
interface Pass {
  readonly moved: boolean;
  readonly kept: readonly TaskId[];
  readonly refused: readonly PlanRefusal[];
}

export class WorkPlanner {
  constructor(private readonly ports: PlannerPorts) {}

  /**
   * Whether the plan is made FOR a dispatcher: one is wired AND `work.dispatch` is on. Off, the plan is a plain reading exactly as it was
   * before dispatch existed: nothing asks the takers, nothing is reserved for a run, nothing waits on a lead, an emergency names its victim.
   */
  private dispatchMode(): 'off' | 'on' {
    return this.ports.dispatching === true ? this.modeOf(this.ports.work()) : 'off';
  }

  /** The mode of ONE reading of the config: the plan and the mode it reports are made from the same object, so they cannot disagree. */
  private modeOf(work: WorkConfig): 'off' | 'on' {
    return this.ports.dispatching === true && work.dispatch === 'on' ? 'on' : 'off';
  }

  /** The effects of a tick: this planner's own write and wake-up. */
  get live(): Effects {
    return liveEffects(this.ports);
  }

  /**
   * One planning pass whose writes go through `effects`: a tick's own, or a preview's recording (the SAME pass, so its report is
   * exactly the one a tick would return). It applies the reversible stage writes (a stall, a resume) and plans again when the board
   * counter moves.
   */
  async run(effects: Effects, refused: ReadonlyMap<TaskId, string> = new Map()): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const wrote: Wrote = { stalled: new Set(), resumed: new Set() };
    let computed = await this.compute(at, effects, refused);
    if ('problem' in computed)
      return { at, plan: null, problem: computed.problem, closed: [], dispatchMode: this.dispatchMode(), ...EMPTY };
    let pass = await this.pass(computed, wrote, effects);
    let problem: string | undefined;
    for (let again = 1; pass.moved && again < REPLANS; again += 1) {
      const next = await this.compute(this.ports.now(), effects, refused);
      // The board or the roster cannot be read now: what was written stands (and is reported), the rest waits for the next tick.
      if ('problem' in next) {
        problem = next.problem;
        break;
      }
      computed = next;
      pass = await this.pass(computed, wrote, effects);
    }
    return {
      at,
      plan: computed.plan,
      ...(problem === undefined ? {} : { problem }),
      ...(anyUnread(computed.unread) ? { spendUnread: true as const } : {}),
      kept: pass.kept,
      stalled: [...wrote.stalled],
      resumed: [...wrote.resumed],
      refused: pass.refused,
      closed: closedList(computed.closed),
      dispatchMode: computed.mode,
      continues: computed.continues,
      stopping: computed.stopping,
      delivering: computed.delivering,
    };
  }

  /**
   * One pass over a plan. The writes that can be taken back (a stall, a resume) go in the plan's order, each guarded by the
   * board's counter and chained on the counter the one before left; the first that finds the board moved ends them (the rest are
   * refused, to be planned again).
   */
  private async pass(computed: Computed, wrote: Wrote, effects: Effects): Promise<Pass> {
    const { byId } = computed;
    const refused: PlanRefusal[] = [];
    const counter = { at: computed.revision };
    let moved = false;
    const reversible = async (id: TaskId, make: Make, list: Set<TaskId>): Promise<void> => {
      if (moved) {
        refused.push({ task: id, why: MOVED });
        return;
      }
      const guard = {
        revision: counter.at,
        committed: (revision: number): void => {
          counter.at = revision;
        },
      };
      moved = await this.apply(id, byId.get(id) as WorkTask, make, list, refused, guard, effects);
    };

    const decided = decisionsOf(computed);
    for (const each of decided.stall)
      await reversible(each.card, (task, now) => stallWrite(task, each.why, now), wrote.stalled);
    for (const id of decided.resume) await reversible(id, resumeWrite, wrote.resumed);
    return { moved, kept: decided.kept, refused };
  }

  /**
   * The plan, or why there is none. TOTAL: whatever it reads and cannot (the roster, the asks, the holdings, the schedule's parse)
   * is a `problem` that closes the stalls, the resumes and what would start; it never throws.
   */
  private async compute(
    at: string,
    effects: Effects,
    refused: ReadonlyMap<TaskId, string>,
  ): Promise<Computed | { readonly problem: string }> {
    const say = this.ports.diagnostics;
    try {
      return await this.read(at, say, effects, refused);
    } catch (error) {
      const why = wordsOf(error);
      say.warn(`the planner could not read the board: ${why}`);
      return { problem: `the board could not be read, so nothing was planned: ${why}` };
    }
  }

  private async read(
    at: string,
    say: BoardDiagnostics,
    effects: Effects,
    refused: ReadonlyMap<TaskId, string>,
  ): Promise<Computed | { readonly problem: string }> {
    let board: Awaited<ReturnType<PlannerPorts['board']>>;
    let live: ReadonlySet<string>;
    try {
      // ONE roster snapshot feeds every capacity read of this tick: the holdings below and the plan's own count of who runs.
      live = await this.ports.live();
      board = await this.ports.board(live);
    } catch (error) {
      // The roster, or who holds a slot, could not be read whole: capacity is UNKNOWN for this tick, so nothing is assigned, resumed
      // or stalled on part of it.
      const why = wordsOf(error);
      say.warn(`the planner could not read the roster: ${why}`);
      return { problem: `roster unknown, so nothing was planned: ${why}` };
    }
    const { revision } = board;
    // The rows as this pass sees them: a tick reads what is stored, a preview what it has recorded over it.
    const tasks = effects.seen(board.tasks);
    const index = new BoardIndex(tasks, board.index.machineId);
    const work = this.ports.work();
    const workTasks = tasks.filter(isWorkTask);
    const projects = [...new Set(workTasks.map(task => task.projectId))];
    const scopes: SpendScopes = {
      machine: work.capacity.machine.usdPerDay !== undefined,
      projects: projects.filter(project => projectUsdPerDay(work, project) !== undefined),
    };
    // A dependency waits on its TARGET's lane, so the lane set of the project a target is in is needed whatever that project is
    // (a legacy task in a project with no Work included); only spend stays scoped to the Work projects.
    const targets = workTasks.flatMap(task => targetsOf(task, index).flatMap(id => index.get({ id })?.projectId ?? []));
    const roles = await this.readRoles(live, say);
    if ('problem' in roles) return roles;
    const mode = this.modeOf(work);
    const dispatching = mode === 'on';
    const weights = dispatching ? await this.readStartFerrets(workTasks, say) : new Map<TaskId, number>();
    if ('problem' in weights) return weights;
    const [lanes, asks] = await Promise.all([
      this.readLanes([...new Set([...projects, ...targets])]),
      this.ports.asks(),
    ]);
    const spent = await this.spentIn(scopes, say);
    // The ONE occupancy list: who works what, from the roster and the rounds. The plan, the resume rule and a task's state all read it.
    const units = dispatching ? await this.readUnits(tasks, workTasks, live, effects, say) : undefined;
    // The ONE occupancy list: who works what, from the roster and the rounds. The plan, the resume rule and a task's state all read it.
    const holdings = occupancyOf(tasks, roles, live);
    const held = new Set(holdings.map(row => row.task));
    const parentIds = parentsOf(tasks);
    const facts: PlanFacts = {
      index,
      laneSets: lanes.sets,
      holdings,
      startFerrets: weights,
      ...(dispatching ? { dispatching: true } : {}),
      ...(units === undefined ? {} : { units }),
      ...(dispatching ? { cannotStart: await this.cannotStart(workTasks, refused, say) } : {}),
      keep: mustStayStalled(workTasks, held, work, spent.unread),
      asks,
      work,
      spent: spent.spent,
      unreadable: lanes.unreadable,
    };
    const input = toScheduleInput(tasks, facts);
    if (!input.ok) return { problem: input.error };
    const now = InstantSchema.parse(at);
    const closed = closedProjects(tasks, facts);
    // A project the scheduler could not be told about says so, once, naming it; every other project plans on.
    for (const [project, why] of lanes.unreadable)
      say.warn(`the planner could not read the lanes of project ${project}: ${why}`);
    for (const [project, why] of closed)
      if (!lanes.unreadable.has(project)) say.warn(`the planner left project ${project} alone: ${why}`);
    const byId = new Map(workTasks.map(task => [task.id, task]));
    const open = (id: TaskId): boolean => !closed.has(byId.get(id)?.projectId ?? '');
    const planned = plan(input.value, now);
    // A step the unit's own agent takes is handed over, never started: it is the plan's admission (blocks, deadline, capacity and spend judged like any card's).
    const continues = planned.assign.flatMap(each =>
      each.carrier === undefined ? [] : [{ task: each.card, ferret: each.carrier }],
    );
    const made = { ...planned, assign: planned.assign.filter(each => each.carrier === undefined) };
    return {
      mode,
      // A failed task a live ferret still holds is stopped again by the next dispatch: a stop that failed once is never dropped (E6h, r8 5).
      stopping: workTasks.filter(task => task.work.stage === 'failed' && held.has(task.id)).map(task => task.id),
      delivering: workTasks
        .filter(
          task =>
            task.work.stage === 'work' &&
            !parentIds.has(task.id) &&
            held.has(task.id) &&
            !isOrderedKind(task.work.kind),
        )
        .map(task => task.id),
      continues: continues.filter(each => open(each.task)),
      facts,
      revision,
      // A project left alone has no room (nothing is assigned there, so no emergency is either) and its running tasks are named
      // `notPreemptible`, so no pause is ever chosen from it. What is said about its waiting cards is a reading of figures the
      // scheduler was not given: none of it is shown or written.
      plan: { ...made, stalled: made.stalled.filter(each => open(each.card)) },
      byId,
      unread: spent.unread,
      closed,
    };
  }

  /**
   * The units of this tick (W1): W2's eligible set (the units `fy board units` shows), the units a live ferret works, and the idle agent that
   * would take each ready step. An agent is kept only when it may take the step (a live helper, never the lead). A source that cannot answer
   * gives no agent: the step starts a new helper.
   */
  private async readUnits(
    tasks: readonly Task[],
    workTasks: readonly WorkTask[],
    live: ReadonlySet<string>,
    effects: Effects,
    say: BoardDiagnostics,
  ): Promise<{ of: ReadonlyMap<TaskId, string>; active: ReadonlySet<string>; carriers: ReadonlyMap<TaskId, string> }> {
    let eligible: readonly Task[] = tasks;
    try {
      if (this.ports.eligible !== undefined) eligible = effects.seen(await this.ports.eligible());
    } catch (error) {
      say.warn(`the planner could not read the eligible set of the units: ${wordsOf(error)}`);
    }
    const parents = parentsOf(tasks);
    const ready = workTasks.filter(task => isReadyStep(task, live, parents));
    const predecessors = new Map<TaskId, readonly string[]>();
    if (this.ports.taskById !== undefined) {
      for (const step of ready) {
        const holders: string[] = [];
        for (const dependency of step.dependsOn.filter(
          each => each.task.machineId === undefined || each.task.machineId === step.machineId,
        )) {
          const before = await this.ports.taskById(dependency.task.id).catch(() => undefined);
          if (before?.assignee != null) holders.push(before.assignee);
        }
        if (holders.length > 0) predecessors.set(step.id, holders);
      }
    }
    const steps = unitStepsOf(eligible, live, { all: tasks, predecessors });
    const carriers = new Map<TaskId, string>();
    const ask = this.ports.mayContinue;
    for (const step of ready) {
      for (const ferret of steps.candidates.get(step.id) ?? []) {
        if (ask !== undefined && (await ask(step, ferret).catch(() => false))) {
          carriers.set(step.id, ferret);
          break;
        }
      }
    }
    return { of: steps.units, active: steps.active, carriers };
  }

  /**
   * The tasks the dispatcher cannot start, each with why: what the wiring says (no lead, no folder) and what the dispatcher was refused earlier in this
   * tick. They wait and take no place, so the next startable task is considered (E6h, r8 4). A source that cannot answer adds nothing.
   */
  private async cannotStart(
    workTasks: readonly WorkTask[],
    refused: ReadonlyMap<TaskId, string>,
    say: BoardDiagnostics,
  ): Promise<ReadonlyMap<TaskId, string>> {
    const found = new Map(refused);
    const ask = this.ports.startability;
    if (ask === undefined) return found;
    const candidates = workTasks.filter(
      task => task.work.stage === 'work' && task.assignee === null && !isOrderedKind(task.work.kind),
    );
    try {
      for (const [id, why] of await ask(candidates)) found.set(id, why);
    } catch (error) {
      say.warn(`the planner could not read whether tasks can be started: ${wordsOf(error)}`);
    }
    return found;
  }

  /**
   * What each make task at work (or stalled and waiting for a slot) runs in all: its helper, its builder or fixer and its reviewers, for
   * the tasks whose rounds a taker KNOWS (an active run). The plan keeps every one of them that is not live yet reserved, by RUN, until
   * the run ends: the roles Loops has not launched yet (between two Board ticks, or between two rounds) are never handed to another task. A source that cannot answer leaves the tick with no figure to plan on: nothing is assigned on a
   * guess of one ferret.
   */
  private async readStartFerrets(
    workTasks: readonly WorkTask[],
    say: BoardDiagnostics,
  ): Promise<ReadonlyMap<TaskId, number> | { readonly problem: string }> {
    const ask = this.ports.startFerrets;
    if (ask === undefined) return new Map();
    const makes = workTasks
      .filter(
        task =>
          task.work.kind === 'make' &&
          // a task waiting for a slot (stalled, going back to work) is weighed like one at work: the plan resumes it by the same fit
          (task.work.stage === 'work' || (task.work.stage === 'stalled' && task.work.resumeTo === 'work')),
      )
      .map(task => task.id);
    if (makes.length === 0) return new Map();
    try {
      return await ask(makes);
    } catch (error) {
      const why = wordsOf(error);
      say.warn(`the planner could not read how many ferrets a task's rounds run: ${why}`);
      return { problem: `start weights unknown, so nothing was planned: ${why}` };
    }
  }

  /**
   * The live round ferrets, one row each, or the `problem` that says capacity is unknown. A source that fails or answers part of the
   * roles (or a row that is no `{task, ferret, project}`) leaves the tick with no figure to plan on, so nothing is assigned, stalled
   * or resumed: never a weight of one. A row of a task the open board does not show (closed, archived) is NOT a problem: its ferret
   * holds a slot in the project the row names.
   */
  private async readRoles(
    live: ReadonlySet<string>,
    say: BoardDiagnostics,
  ): Promise<readonly RoundRole[] | { readonly problem: string }> {
    try {
      return await this.ports.roles(live);
    } catch (error) {
      const why = wordsOf(error);
      say.warn(`the planner could not read the round roles: ${why}`);
      return { problem: `round roles unknown, so nothing was planned: ${why}` };
    }
  }

  /**
   * The lane sets of these projects, ONE project at a time: a damaged lane file leaves THAT project unreadable (said once by
   * the caller) and never stops the others. A project without a lane set is simply absent, as before.
   */
  private async readLanes(projects: readonly BoardProjectId[]): Promise<LaneRead> {
    const read: LaneRead = { sets: new Map(), unreadable: new Map() };
    const answers = await Promise.all(
      projects.map(async project => {
        try {
          return { project, sets: await this.ports.laneSets([project]), why: undefined };
        } catch (error) {
          return { project, sets: undefined, why: wordsOf(error) };
        }
      }),
    );
    for (const answer of answers) {
      if (answer.sets === undefined) read.unreadable.set(answer.project, answer.why);
      else for (const [project, set] of answer.sets) read.sets.set(project, set);
    }
    return read;
  }

  /**
   * What was spent today, for the scopes that have a limit. When Usage cannot say, the plan is made WITHOUT the figure and the
   * report says so (`spendUnread`): a tick that only plans must not stop because a ledger is down, and this pass
   * starts nothing, so no money is spent on the guess. A pass that starts ferrets (E6) must refuse to start on it.
   */
  private async spentIn(
    scopes: SpendScopes,
    say: BoardDiagnostics,
  ): Promise<{ readonly spent: SpentToday; readonly unread: Unread }> {
    const none: SpentToday = { machineMicros: undefined, byProjectMicros: new Map() };
    const nothing: Unread = { machine: false, projects: new Set() };
    if (!scopes.machine && scopes.projects.length === 0) return { spent: none, unread: nothing };
    try {
      const spent = await this.ports.spent(scopes);
      const unread = spent.unread ?? nothing;
      if (anyUnread(unread)) {
        const named = [...(unread.machine ? ['the machine'] : []), ...unread.projects];
        say.warn(`the planner could not read today's spend for: ${named.join(', ')}`);
      }
      return { spent, unread };
    } catch (error) {
      say.warn(`the planner could not read today's spend: ${wordsOf(error)}`);
      // The whole read failed (Usage is off): every scope asked for is unread.
      return { spent: none, unread: { machine: scopes.machine, projects: new Set(scopes.projects) } };
    }
  }

  /**
   * One task's write, inside its own serial section and from its CURRENT row. `make` is the one pure rule of the write (a stall, a
   * way back, a resume), applied to the row as it is read there. A task the plan's row already stands as (the write would change
   * nothing) is not even read. A task that cannot be written is said once and left; one bad task never stops the others. Returns
   * whether the board moved under it (the `version-conflict` of a guard that no longer holds): nothing was written then.
   */
  private async apply(
    id: TaskId,
    planned: WorkTask,
    make: Make,
    wrote: Set<TaskId>,
    refused: PlanRefusal[],
    guard: WriteGuard,
    effects: Effects,
  ): Promise<boolean> {
    try {
      if (make(planned, this.ports.now()).kind === 'same') return false;
      const changed: Task[] = [];
      await effects.write(
        id,
        async current => {
          if (current === undefined || !isWorkTask(current)) return { task: null, result: 'same' };
          const result = make(current, this.ports.now());
          if (result.kind === 'refused') {
            refused.push({ task: id, why: result.why });
            return { task: null, result: 'refused' };
          }
          if (result.kind === 'same') return { task: null, result: 'same' };
          const task = CardSchema.parse(result.task) as Task;
          changed.push(task);
          return { task, result: 'write' };
        },
        guard,
      );
      for (const task of changed) {
        wrote.add(id);
        effects.changed([task]);
      }
      return false;
    } catch (error) {
      // The board moved before the write committed: nothing was written, and the pass is planned again from the new board.
      if (error instanceof BoardError && error.code === 'version-conflict') {
        refused.push({ task: id, why: MOVED });
        return true;
      }
      this.ports.diagnostics.warn(`the planner could not write &${id}: ${wordsOf(error)}`);
      refused.push({ task: id, why: 'it could not be written' });
      return false;
    }
  }
}
