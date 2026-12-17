/**
 * The planner (Work wiring E5): reads the board, asks the scheduler who would run, and writes what the plan says about
 * waiting and failing. It STARTS NOTHING: `assign` and `preempt` are shown, never acted on (E6 does that), so the tick can be
 * watched on a real board first.
 *
 * Two entry points, one input:
 * - {@link WorkPlanner.preview} computes the plan and writes nothing: the route and `fy board plan` call it, and a
 *   reader can never change the board by looking at it.
 * - {@link WorkPlanner.tick} computes the plan and applies it: a task whose deadline passed becomes `failed`, a ready task
 *   that did not fit becomes `stalled` (with the reason in a note), and a stalled task that now fits, or is blocked or
 *   late, leaves `stalled`. Idempotent: a second tick over the same board writes nothing.
 *
 * Ports are injected; no clock is read here (`now` is handed in by the port), and nothing is kept between calls.
 */
import { type Instant, InstantSchema } from '@ferretry/std';
import {
  type BoardProjectId,
  type Task,
  type TaskId,
  type WorkConfig,
  CardSchema,
  projectUsdPerDay,
} from '../../../contract/index.ts';
import { BoardIndex } from '../board/graph.ts';
import { BoardError, type BoardDiagnostics, type BoardWrite } from '../board/index.ts';
import { type PlanWrite, failWrite, resumeWrite, stallWrite, standsAsPlanned } from './plan-writes.ts';
import { plan, type Plan } from './scheduler.ts';
import { isWorkTask, type PlanFacts, type SpentToday, toScheduleInput, type WorkTask } from './to-scheduler.ts';

/** The scopes a spend figure is wanted for: only the ones with a limit set are read. */
export interface SpendScopes {
  readonly machine: boolean;
  readonly projects: readonly BoardProjectId[];
}

export interface PlannerPorts {
  /**
   * The open working set of the board and the live ferrets' holdings: the tasks and the index they sit in. It is handed the
   * ONE roster snapshot of this tick (`live`), so who holds a slot is mapped from the same ferrets the plan counts.
   */
  readonly board: (
    live: ReadonlySet<string>,
  ) => Promise<{ readonly tasks: readonly Task[]; readonly index: BoardIndex }>;
  readonly laneSets: (projects: readonly BoardProjectId[]) => Promise<PlanFacts['laneSets']>;
  /** The ferrets that are not stopped: read ONCE per tick, and a read that fails makes capacity unknown for that tick. */
  readonly live: () => Promise<ReadonlySet<string>>;
  /** Live round roles by task id (from Loops, through the board's hook); empty while nothing runs rounds. */
  readonly roles: () => Promise<ReadonlyMap<string, number>>;
  /** The open ask of each task that has one. */
  readonly asks: () => Promise<ReadonlyMap<string, string>>;
  readonly spent: (scopes: SpendScopes) => Promise<SpentToday>;
  readonly work: () => WorkConfig;
  /**
   * One task's read-decide-write, inside that task's serial section (`BoardStore.write`). `watch` names the rows the decision
   * reads besides the task: they come back with it from ONE snapshot, and the write commits only while every one of them still
   * has the version it was read at (a row that moved is a `version-conflict` and nothing is written).
   */
  readonly write: (
    id: TaskId,
    decide: (current: Task | undefined, watched: readonly Task[]) => Promise<BoardWrite<PlanWrite['kind']>>,
    watch: readonly TaskId[],
  ) => Promise<unknown>;
  /** The instant now, as the injected clock says it. */
  readonly now: () => string;
  /** Tells the board's readers these tasks changed (a wake-up, never the truth). */
  readonly changed: (tasks: readonly Task[]) => void;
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
  readonly failed: readonly TaskId[];
  readonly stalled: readonly TaskId[];
  readonly resumed: readonly TaskId[];
  readonly refused: readonly PlanRefusal[];
}

const EMPTY: Pick<WorkPlanReport, 'failed' | 'stalled' | 'resumed' | 'refused' | 'kept'> = {
  kept: [],
  failed: [],
  stalled: [],
  resumed: [],
  refused: [],
};

interface Computed {
  readonly at: Instant;
  /** Every task the plan was made from, and the facts besides them: what a write re-maps ITS task against. */
  readonly tasks: readonly Task[];
  readonly facts: PlanFacts;
  readonly plan: Plan;
  readonly byId: ReadonlyMap<TaskId, WorkTask>;
  readonly unread: Unread;
}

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

/**
 * What a plan says about ONE task, as a value two plans can be compared by. The write of a task makes this decision again
 * from the row it is about to change, and writes only when it is the decision the tick made: a block committed, a deadline
 * moved, a ferret started or a stage changed between the plan and the write all change it.
 * `keep` is a stalled task left as it is because its spend limit cannot be read ("spend unknown").
 */
type Decision =
  | { readonly kind: 'fail' }
  | { readonly kind: 'stall'; readonly code: string; readonly why: string }
  | { readonly kind: 'resume' }
  | { readonly kind: 'keep' }
  | { readonly kind: 'none' };

const NONE: Decision = { kind: 'none' };

/** Whether a LIVE ferret is assigned the task: it is then running whatever else is true, and no outage keeps it stalled. */
const heldByLiveFerret = (task: Task, live: ReadonlySet<string>): boolean =>
  task.assignee !== null && live.has(task.assignee);

const decisionOf = (task: WorkTask, made: Plan, facts: PlanFacts, unread: Unread): Decision => {
  if (made.failed.some(each => each.card === task.id)) return { kind: 'fail' };
  const stalled = made.stalled.find(each => each.card === task.id);
  if (stalled !== undefined) return { kind: 'stall', code: stalled.code, why: stalled.why };
  // Only a stall this job wrote (it returns to `work`) is this job's to clear; another phase's stall is theirs.
  if (task.work.stage !== 'stalled' || task.work.resumeTo !== 'work') return NONE;
  // A task a live ferret works is not waiting for anything: it runs. Otherwise a spend limit that applies and cannot be read
  // keeps the LAST stall: an outage never clears a spend stall.
  if (!heldByLiveFerret(task, facts.live) && limitUnread(facts.work, task.projectId, unread)) return { kind: 'keep' };
  return { kind: 'resume' };
};

/** The local tasks a task's dependencies point at: every row its decision reads besides its own. */
const targetsOf = (task: Task, index: BoardIndex): readonly TaskId[] => [
  ...new Set(task.dependsOn.filter(each => index.isLocal(each.task)).map(each => each.task.id)),
];

const sameDecision = (left: Decision, right: Decision): boolean => JSON.stringify(left) === JSON.stringify(right);

export class WorkPlanner {
  constructor(private readonly ports: PlannerPorts) {}

  /** The plan for the board as it stands now. Writes nothing. */
  async preview(): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const computed = await this.compute(at);
    return 'problem' in computed
      ? { at, plan: null, problem: computed.problem, ...EMPTY }
      : { at, plan: computed.plan, ...(anyUnread(computed.unread) ? { spendUnread: true as const } : {}), ...EMPTY };
  }

  /** The plan for the board as it stands now, with its waiting and failing written onto the tasks. */
  async tick(): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const computed = await this.compute(at);
    if ('problem' in computed) return { at, plan: null, problem: computed.problem, ...EMPTY };
    const { plan: made, byId } = computed;
    const refused: PlanRefusal[] = [];
    const failed: TaskId[] = [];
    const stalled: TaskId[] = [];
    const resumed: TaskId[] = [];
    const kept: TaskId[] = [];
    const decided = (id: TaskId): [WorkTask, Decision] => {
      const task = byId.get(id) as WorkTask;
      return [task, decisionOf(task, made, computed.facts, computed.unread)];
    };
    const tried = (id: TaskId, make: (task: WorkTask, now: string) => PlanWrite, list: TaskId[]): Promise<void> => {
      const [task, decision] = decided(id);
      return this.apply(computed, id, task, decision, make, list, refused);
    };

    for (const each of made.failed) await tried(each.card, failWrite, failed);
    for (const each of made.stalled) await tried(each.card, (task, now) => stallWrite(task, each.why, now), stalled);
    // A task still `stalled` that the plan neither stalled nor failed leaves it: it fits now, or something else holds it.
    const waiting = new Set([...made.stalled, ...made.failed].map(each => each.card));
    for (const id of byId.keys()) {
      if (waiting.has(id)) continue;
      const [, decision] = decided(id);
      if (decision.kind === 'keep') kept.push(id);
      else if (decision.kind === 'resume') await tried(id, resumeWrite, resumed);
    }
    return {
      at,
      plan: made,
      ...(anyUnread(computed.unread) ? { spendUnread: true as const } : {}),
      kept,
      failed,
      stalled,
      resumed,
      refused,
    };
  }

  private async compute(at: string): Promise<Computed | { readonly problem: string }> {
    let board: Awaited<ReturnType<PlannerPorts['board']>>;
    let live: ReadonlySet<string>;
    try {
      // ONE roster snapshot feeds every capacity read of this tick: the holdings below and the plan's own count of who runs.
      live = await this.ports.live();
      board = await this.ports.board(live);
    } catch (error) {
      // The roster, or who holds a slot, could not be read whole: capacity is UNKNOWN for this tick, so nothing is assigned,
      // resumed, stalled or failed on part of it.
      const why = String(error instanceof Error ? error.message : error);
      this.ports.diagnostics.warn(`the planner could not read the roster: ${why}`);
      return { problem: `roster unknown, so nothing was planned: ${why}` };
    }
    const { tasks, index } = board;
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
    const [laneSets, roles, asks] = await Promise.all([
      this.ports.laneSets([...new Set([...projects, ...targets])]),
      this.ports.roles(),
      this.ports.asks(),
    ]);
    const spent = await this.spentIn(scopes);
    const facts: PlanFacts = { index, laneSets, live, roles, asks, work, spent: spent.spent };
    const input = toScheduleInput(tasks, facts);
    if (!input.ok) return { problem: input.error };
    const now = InstantSchema.parse(at);
    return {
      at: now,
      tasks,
      facts,
      plan: plan(input.value, now),
      byId: new Map(workTasks.map(task => [task.id, task])),
      unread: spent.unread,
    };
  }

  /**
   * What was spent today, for the scopes that have a limit. When Usage cannot say, the plan is made WITHOUT the figure and the
   * report says so (`spendUnread`): a tick that only waits and fails must not stop because a ledger is down, and this pass
   * starts nothing, so no money is spent on the guess. A pass that starts ferrets (E6) must refuse to start on it.
   */
  private async spentIn(scopes: SpendScopes): Promise<{ readonly spent: SpentToday; readonly unread: Unread }> {
    const none: SpentToday = { machineMicros: undefined, byProjectMicros: new Map() };
    const nothing: Unread = { machine: false, projects: new Set() };
    if (!scopes.machine && scopes.projects.length === 0) return { spent: none, unread: nothing };
    try {
      const spent = await this.ports.spent(scopes);
      const unread = spent.unread ?? nothing;
      if (anyUnread(unread)) {
        const named = [...(unread.machine ? ['the machine'] : []), ...unread.projects];
        this.ports.diagnostics.warn(`the planner could not read today's spend for: ${named.join(', ')}`);
      }
      return { spent, unread };
    } catch (error) {
      this.ports.diagnostics.warn(
        `the planner could not read today's spend: ${String(error instanceof Error ? error.message : error)}`,
      );
      // The whole read failed (Usage is off): every scope asked for is unread.
      return { spent: none, unread: { machine: scopes.machine, projects: new Set(scopes.projects) } };
    }
  }

  /**
   * The decision for one task, made again from `current` and the rows its blocks name, as ONE snapshot (`watched`): the plan's
   * own input with only those rows replaced, the same mapper and the same pure plan. The decision's whole input is the task
   * and the tasks its dependencies point at, so a block committed, a deadline moved, a ferret started, a stage changed, or a
   * dependency that reopened (or closed) between the plan and the write all change what the plan says about it. A task that
   * names a dependency the snapshot did not carry (its blocks changed), or one the plan knew and cannot be read now, is not
   * written. The store commits the result only while every row of the snapshot has the version it was read at.
   */
  private async redecide(
    computed: Computed,
    current: WorkTask,
    watched: readonly Task[],
    wanted: ReadonlySet<TaskId>,
  ): Promise<Decision> {
    const { index } = computed.facts;
    const named = targetsOf(current, index);
    const fresh = new Map(watched.map(task => [task.id, task]));
    if (named.some(id => !wanted.has(id) || (index.get({ id }) !== undefined && !fresh.has(id)))) return NONE;
    const tasks = computed.tasks.map(task => (task.id === current.id ? current : (fresh.get(task.id) ?? task)));
    const known = new Set(tasks.map(task => task.id));
    const read = new BoardIndex(
      [...tasks, ...[...fresh.values()].filter(task => !known.has(task.id))],
      index.machineId,
    );
    // A dependency that moved to another project reads in THAT project's lanes.
    const absent = [...new Set(watched.map(task => task.projectId))].filter(
      project => !computed.facts.laneSets.has(project),
    );
    const laneSets =
      absent.length === 0 ? computed.facts.laneSets : await this.moreLanes(computed.facts.laneSets, absent);
    const facts: PlanFacts = { ...computed.facts, index: read, laneSets };
    const input = toScheduleInput(tasks, facts);
    return input.ok ? decisionOf(current, plan(input.value, computed.at), facts, computed.unread) : NONE;
  }

  private async moreLanes(
    known: PlanFacts['laneSets'],
    projects: readonly BoardProjectId[],
  ): Promise<PlanFacts['laneSets']> {
    return new Map([...known, ...(await this.ports.laneSets(projects))]);
  }

  /**
   * One task's write, inside its own serial section and from its CURRENT state: the plan was made a moment ago, so the
   * write makes the SAME decision again from the current row and stores nothing unless it is the decision the tick made. A
   * task that cannot be written is said once and left; one bad task never stops the others. A task the plan's row already
   * stands as (the write would change nothing) is not even read.
   */
  private async apply(
    computed: Computed,
    id: TaskId,
    planned: WorkTask,
    decision: Decision,
    make: (task: WorkTask, now: string) => PlanWrite,
    wrote: TaskId[],
    refused: PlanRefusal[],
  ): Promise<void> {
    try {
      if (make(planned, this.ports.now()).kind === 'same') return;
      const changed: Task[] = [];
      const watch = targetsOf(planned, computed.facts.index);
      const wanted = new Set(watch);
      await this.ports.write(
        id,
        async (current, watched) => {
          if (current === undefined || !isWorkTask(current) || !standsAsPlanned(planned, current)) {
            return { task: null, result: 'same' };
          }
          if (!sameDecision(await this.redecide(computed, current, watched, wanted), decision)) {
            return { task: null, result: 'same' };
          }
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
        watch,
      );
      for (const task of changed) {
        wrote.push(id);
        this.ports.changed([task]);
      }
    } catch (error) {
      // A row the decision read moved before it committed: nothing was written, and the next tick plans from the new rows.
      if (error instanceof BoardError && error.code === 'version-conflict') {
        refused.push({ task: id, why: 'the board changed under it: it is planned again next tick' });
        return;
      }
      this.ports.diagnostics.warn(
        `the planner could not write &${id}: ${String(error instanceof Error ? error.message : error)}`,
      );
      refused.push({ task: id, why: 'it could not be written' });
    }
  }
}
