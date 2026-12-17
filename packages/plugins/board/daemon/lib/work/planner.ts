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
  type LaneSet,
  type Task,
  type TaskId,
  type WorkConfig,
  CardSchema,
  projectUsdPerDay,
} from '../../../contract/index.ts';
import { BoardIndex } from '../board/graph.ts';
import { BoardError, type BoardDiagnostics, type BoardWrite, type WriteGuard } from '../board/index.ts';
import { type PlanWrite, failWrite, resumeWrite, stallWrite, standsAsPlanned } from './plan-writes.ts';
import { plan, type Plan } from './scheduler.ts';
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
   * `versions` is the version each task a dependency points at had in THAT SAME snapshot: the evidence a write commits against.
   */
  readonly board: (live: ReadonlySet<string>) => Promise<{
    readonly tasks: readonly Task[];
    readonly index: BoardIndex;
    readonly versions: ReadonlyMap<TaskId, number>;
  }>;
  /** The lane sets of these projects. It may throw for a damaged one: the planner asks ONE project at a time and leaves a project it cannot read alone. */
  readonly laneSets: (projects: readonly BoardProjectId[]) => Promise<PlanFacts['laneSets']>;
  /** Runs `work` while no edit of these projects' lane sets can land (a write's commit checks the lanes it used inside it). */
  readonly holdLanes: <T>(projects: readonly BoardProjectId[], work: () => Promise<T>) => Promise<T>;
  /**
   * The ferrets that are not stopped: read ONCE per tick, and a read that fails makes capacity unknown for that tick. A write
   * reads it once more just before it commits (the roster is evidence like a lane set: see `guardOf`).
   */
  readonly live: () => Promise<ReadonlySet<string>>;
  /** Live round roles by task id (from Loops, through the board's hook); empty while nothing runs rounds. */
  readonly roles: () => Promise<ReadonlyMap<string, number>>;
  /** The open ask of each task that has one. */
  readonly asks: () => Promise<ReadonlyMap<string, string>>;
  readonly spent: (scopes: SpendScopes) => Promise<SpentToday>;
  readonly work: () => WorkConfig;
  /**
   * One task's read-decide-write, inside that task's serial section (`BoardStore.write`). `guard` is the evidence the decision
   * stands on beside the task: the commit holds only while every row still has the version it was read at, and the lane sets
   * used are still the ones used (otherwise a `version-conflict` and nothing is written).
   */
  readonly write: (
    id: TaskId,
    decide: (current: Task | undefined) => Promise<BoardWrite<PlanWrite['kind']>>,
    guard: WriteGuard,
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
  /** Projects this pass left alone (nothing started, stalled, resumed or failed there) and why: one project never stops the others. */
  readonly closed: readonly { readonly project: string; readonly why: string }[];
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
  /** The version each dependency target had in the snapshot the plan was made from. */
  readonly versions: ReadonlyMap<TaskId, number>;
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

/** What a lane set stands as for the guard: its version, `null` when the project has none, or `unreadable`. */
const laneStand = (read: LaneRead, project: BoardProjectId): number | string | null =>
  read.unreadable.has(project) ? 'unreadable' : (read.sets.get(project)?.version ?? null);

const sameRoster = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
  left.size === right.size && [...left].every(id => right.has(id));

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

const decisionOf = (
  task: WorkTask,
  made: Plan,
  facts: PlanFacts,
  unread: Unread,
  closed: ReadonlyMap<string, string>,
): Decision => {
  // A project left alone: nothing is written there, whatever else is true.
  if (closed.has(task.projectId)) return NONE;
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

/** Every local task a Work task's dependencies point at: the rows whose versions a plan is made against. */
export const dependencyTargets = (tasks: readonly Task[], index: BoardIndex): readonly TaskId[] => [
  ...new Set(tasks.filter(isWorkTask).flatMap(task => targetsOf(task, index))),
];

const sameDecision = (left: Decision, right: Decision): boolean => JSON.stringify(left) === JSON.stringify(right);

export class WorkPlanner {
  constructor(private readonly ports: PlannerPorts) {}

  /** The plan for the board as it stands now. Writes nothing. */
  async preview(): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const computed = await this.compute(at);
    return 'problem' in computed
      ? { at, plan: null, problem: computed.problem, closed: [], ...EMPTY }
      : {
          at,
          plan: computed.plan,
          ...(anyUnread(computed.unread) ? { spendUnread: true as const } : {}),
          closed: closedList(computed.closed),
          ...EMPTY,
        };
  }

  /** The plan for the board as it stands now, with its waiting and failing written onto the tasks. */
  async tick(): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const computed = await this.compute(at);
    if ('problem' in computed) return { at, plan: null, problem: computed.problem, closed: [], ...EMPTY };
    const { plan: made, byId } = computed;
    const refused: PlanRefusal[] = [];
    const failed: TaskId[] = [];
    const stalled: TaskId[] = [];
    const resumed: TaskId[] = [];
    const kept: TaskId[] = [];
    const decided = (id: TaskId): [WorkTask, Decision] => {
      const task = byId.get(id) as WorkTask;
      return [task, decisionOf(task, made, computed.facts, computed.unread, computed.closed)];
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
      closed: closedList(computed.closed),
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
      const why = wordsOf(error);
      this.ports.diagnostics.warn(`the planner could not read the roster: ${why}`);
      return { problem: `roster unknown, so nothing was planned: ${why}` };
    }
    const { tasks, index, versions } = board;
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
    const [lanes, roles, asks] = await Promise.all([
      this.readLanes([...new Set([...projects, ...targets])]),
      this.ports.roles(),
      this.ports.asks(),
    ]);
    const spent = await this.spentIn(scopes);
    const facts: PlanFacts = {
      index,
      laneSets: lanes.sets,
      live,
      roles,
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
      this.ports.diagnostics.warn(`the planner could not read the lanes of project ${project}: ${why}`);
    for (const [project, why] of closed)
      if (!lanes.unreadable.has(project))
        this.ports.diagnostics.warn(`the planner left project ${project} alone: ${why}`);
    const byId = new Map(workTasks.map(task => [task.id, task]));
    const open = (id: TaskId): boolean => !closed.has(byId.get(id)?.projectId ?? '');
    const made = plan(input.value, now);
    return {
      at: now,
      tasks,
      facts,
      versions,
      // What the scheduler said about a project left alone is a reading of figures it was not given: none of it is shown or written.
      plan: {
        ...made,
        assign: made.assign.filter(each => open(each.card)),
        stalled: made.stalled.filter(each => open(each.card)),
        preempt: made.preempt.filter(each => open(each.pause) && open(each.for)),
      },
      byId,
      unread: spent.unread,
      closed,
    };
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
      this.ports.diagnostics.warn(`the planner could not read today's spend: ${wordsOf(error)}`);
      // The whole read failed (Usage is off): every scope asked for is unread.
      return { spent: none, unread: { machine: scopes.machine, projects: new Set(scopes.projects) } };
    }
  }

  /**
   * The decision for one task, made again from `current` (its row as the write read it) and everything else as the plan
   * saw it: the same mapper and the same pure plan. The rest is not read again; it is GUARDED (`guardOf`): the commit holds
   * only while every dependency row still has the version it had in the plan's snapshot and every lane set the decision used
   * is still the one used, so a block committed, a dependency that reopened or moved, or a lane edit anywhere in between
   * stores nothing, and what is left is planned again next tick.
   */
  private redecide(computed: Computed, current: WorkTask): Decision {
    const tasks = computed.tasks.map(task => (task.id === current.id ? current : task));
    const read = new BoardIndex(tasks, computed.facts.index.machineId);
    const input = toScheduleInput(tasks, { ...computed.facts, index: read });
    return input.ok
      ? decisionOf(current, plan(input.value, computed.at), computed.facts, computed.unread, computed.closed)
      : NONE;
  }

  /** The projects whose lane sets a task's decision reads: where each task its dependencies point at sits. */
  private lanesUsed(computed: Computed, task: Task): readonly BoardProjectId[] {
    const { index } = computed.facts;
    return [...new Set(targetsOf(task, index).flatMap(id => index.get({ id })?.projectId ?? []))];
  }

  /** What a write of this task commits against: the dependency rows' versions and the lane sets the decision used. */
  private guardOf(computed: Computed, task: Task): WriteGuard {
    const rows = targetsOf(task, computed.facts.index).flatMap(id => {
      const version = computed.versions.get(id);
      return version === undefined ? [] : [{ id, version }];
    });
    const projects = this.lanesUsed(computed, task);
    const planned: LaneRead = {
      sets: new Map(computed.facts.laneSets),
      unreadable: new Map(computed.facts.unreadable),
    };
    return {
      rows,
      around: async commit =>
        await this.ports.holdLanes(projects, async () => {
          const now = await this.readLanes(projects);
          if (projects.some(project => laneStand(now, project) !== laneStand(planned, project)))
            throw new BoardError(
              'version-conflict',
              'a lane set changed after the plan was made (nothing was written)',
            );
          // The roster is evidence like a lane set: a fail can rest on a ferret being live (a running task fails whatever it
          // waits on; a task whose ferret stopped is only waiting). It is read again as the last thing before the commit, and
          // a roster that is no longer the one planned refuses the write: the next tick plans from the ferrets as they are.
          if (!sameRoster(await this.ports.live(), computed.facts.live))
            throw new BoardError(
              'version-conflict',
              'a ferret started or stopped after the plan was made (nothing was written)',
            );
          return await commit();
        }),
    };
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
      await this.ports.write(
        id,
        async current => {
          if (current === undefined || !isWorkTask(current) || !standsAsPlanned(planned, current)) {
            return { task: null, result: 'same' };
          }
          // Its blocks name other rows than the ones the guard holds: the guard proves nothing about them.
          const named = (task: Task) => JSON.stringify([...targetsOf(task, computed.facts.index)].sort());
          if (named(current) !== named(planned) || !sameDecision(this.redecide(computed, current), decision)) {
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
        this.guardOf(computed, planned),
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
      this.ports.diagnostics.warn(`the planner could not write &${id}: ${wordsOf(error)}`);
      refused.push({ task: id, why: 'it could not be written' });
    }
  }
}
