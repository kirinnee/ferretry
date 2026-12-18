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
 * Two kinds of write, two guards (and nothing else guards a write):
 * - A FAIL is the one write nobody can take back, so it reads ONLY the task's own row ({@link deadlineLapsed}, the one rule): the
 *   deadline has passed and the task is not finished, in every stage a deadline is judged at, `stalled` included. The tick does it
 *   FIRST, from its own read of the open rows ({@link PlannerPorts.candidates}) that does not wait for the roster, the asks, the
 *   holdings, the lane files, the spend or the schedule's parse: any of those failing closes only the stalls, the resumes and
 *   what would start, never a fail. They may only colour the note's words ("as of <time>", bounded to the note limit). The
 *   commit is guarded by the task's own row version, as every card write is.
 * - A STALL or a RESUME can be taken back, so it commits only while the board is still at the ONE change counter its plan was read
 *   at (a single predicate inside the store's transaction). Anything else that moved (a ferret started or stopped, a lane file
 *   edited, a spend figure) produces at worst a decision the NEXT tick corrects. A write refused because the board moved writes
 *   nothing, and the pass is planned again from the board as it now is (a few times, then the next tick).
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
import { type PlanWrite, failWrite, resumeWrite, stallWrite, type WaitedOn } from './plan-writes.ts';
import { deadlineLapsed } from './deadline.ts';
import { type Failed, plan, type Plan } from './scheduler.ts';
import {
  closedProjects,
  isWorkTask,
  type PlanFacts,
  type SpentToday,
  toScheduleInput,
  type WorkTask,
} from './to-scheduler.ts';
import type { ScheduleInput } from './types.ts';

/** The scopes a spend figure is wanted for: only the ones with a limit set are read. */
export interface SpendScopes {
  readonly machine: boolean;
  readonly projects: readonly BoardProjectId[];
}

export interface PlannerPorts {
  /**
   * The open board's task rows and NOTHING else: no roster, no holdings, no lane file, no dependency target. A deadline fail is
   * decided from these rows alone, so a failure of any other read can never stop one. The commit is guarded by the task's own row.
   */
  readonly candidates: () => Promise<readonly Task[]>;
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
  /** Live round roles by task id (from Loops, through the board's hook); empty while nothing runs rounds. */
  readonly roles: () => Promise<ReadonlyMap<string, number>>;
  /** The open ask of each task that has one. */
  readonly asks: () => Promise<ReadonlyMap<string, string>>;
  readonly spent: (scopes: SpendScopes) => Promise<SpentToday>;
  readonly work: () => WorkConfig;
  /**
   * One task's read-decide-write, inside that task's serial section (`BoardStore.write`). `guard` is the board's change counter
   * a stall or a resume was planned at (it commits only while the board is still at it, otherwise a `version-conflict` and
   * nothing is written) and the callback that names the counter the commit left it at. A fail carries no guard: its own row's
   * version, which every card write holds, is all it stands on.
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
  /** The facts besides the tasks that the plan was made from. */
  readonly facts: PlanFacts;
  /** The scheduler's input: the open blocks of a task it failed colour the reason. */
  readonly input: ScheduleInput;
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

/** What an overdue task waited on, read from its own row when the board could not be read: a stall waits for a slot. */
const ownWait = (task: WorkTask, at: string): WaitedOn => ({
  what: task.work.stage === 'stalled' ? ['a slot'] : [],
  asOf: at,
});

/** What a plan says about ONE task. `keep` is a stalled task left as it is because its spend limit cannot be read ("spend unknown"). */
type Decision = 'stall' | 'resume' | 'keep' | 'none';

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
  // A project left alone: nothing else is written there.
  if (closed.has(task.projectId)) return 'none';
  if (made.stalled.some(each => each.card === task.id)) return 'stall';
  // Only a stall this job wrote (it returns to `work`) is this job's to clear; another phase's stall is theirs.
  if (task.work.stage !== 'stalled' || task.work.resumeTo !== 'work') return 'none';
  // A task a live ferret works is not waiting for anything: it runs. Otherwise a spend limit that applies and cannot be read
  // keeps the LAST stall: an outage never clears a spend stall.
  if (!heldByLiveFerret(task, facts.live) && limitUnread(facts.work, task.projectId, unread)) return 'keep';
  return 'resume';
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
  readonly failed: Set<TaskId>;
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

  /** The plan for the board as it stands now. Writes nothing. */
  async preview(): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const computed = await this.compute(at, true);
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

  /**
   * The plan for the board as it stands now, with its waiting and failing written onto the tasks. The FAILS come first and stand on
   * their own rows (see the header): whatever else cannot be read, they are written. Then a stall or a resume the board moved under
   * (any other commit since the plan was read) writes nothing, and the pass is planned again from the board as it now is.
   */
  async tick(): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const wrote: Wrote = { failed: new Set(), stalled: new Set(), resumed: new Set() };
    const refused: PlanRefusal[] = [];
    const { late, unread } = await this.overdue(at);
    // The picture of the board colours a fail's note and is the plan's input; it gates nothing of a fail.
    const first = await this.compute(at, true);
    await this.fail(late, 'problem' in first ? undefined : first, at, wrote, refused);
    const stopped = (problem: string, plan: Plan | null, closed: WorkPlanReport['closed']): WorkPlanReport => ({
      at,
      plan,
      problem: unread === undefined ? problem : `${unread}; ${problem}`,
      kept: [],
      failed: [...wrote.failed],
      stalled: [...wrote.stalled],
      resumed: [...wrote.resumed],
      refused,
      closed,
    });
    if ('problem' in first) return stopped(first.problem, null, []);
    // A fail moved the board's counter: plan again from the board as it is now (the first picture only coloured the notes).
    let computed = wrote.failed.size === 0 ? first : await this.compute(this.ports.now(), false);
    if ('problem' in computed) return stopped(computed.problem, null, []);
    let pass = await this.pass(computed, wrote);
    let problem: string | undefined = unread;
    for (let again = 1; pass.moved && again < REPLANS; again += 1) {
      const next = await this.compute(this.ports.now(), true);
      // The board or the roster cannot be read now: what was written stands (and is reported), the rest waits for the next tick.
      if ('problem' in next) {
        problem = next.problem;
        break;
      }
      computed = next;
      pass = await this.pass(computed, wrote);
    }
    return {
      at,
      plan: computed.plan,
      ...(problem === undefined ? {} : { problem }),
      ...(anyUnread(computed.unread) ? { spendUnread: true as const } : {}),
      kept: pass.kept,
      failed: [...wrote.failed],
      stalled: [...wrote.stalled],
      resumed: [...wrote.resumed],
      refused: [...refused, ...pass.refused],
      closed: closedList(computed.closed),
    };
  }

  /** The tasks whose deadline passed, from the open rows alone ({@link PlannerPorts.candidates}); a read that fails is said, and finds none. */
  private async overdue(at: string): Promise<{ readonly late: readonly WorkTask[]; readonly unread?: string }> {
    try {
      const now = InstantSchema.parse(at);
      const late = (await this.ports.candidates())
        .filter(isWorkTask)
        .filter(task => deadlineLapsed(task, now))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return { late };
    } catch (error) {
      const why = wordsOf(error);
      this.ports.diagnostics.warn(`the planner could not read the deadlines: ${why}`);
      return { late: [], unread: `the deadlines could not be read: ${why}` };
    }
  }

  /** Writes each overdue task's fail from its own row. `picture` (when the board could be read) only colours the reason. */
  private async fail(
    late: readonly WorkTask[],
    picture: Computed | undefined,
    at: string,
    wrote: Wrote,
    refused: PlanRefusal[],
  ): Promise<void> {
    for (const task of late) {
      const waited = picture === undefined ? ownWait(task, at) : this.waitedOn(picture, task);
      await this.apply(task.id, task, (current, now) => failWrite(current, now, waited), wrote.failed, refused, {});
    }
  }

  /**
   * One pass over a plan. The writes that can be taken back (a stall, a resume) go in the plan's order, each guarded by the
   * board's counter and chained on the counter the one before left; the first that finds the board moved ends them (the rest are
   * refused, to be planned again). A task still overdue (its fail was refused) is left to its own report, never resumed.
   */
  private async pass(computed: Computed, wrote: Wrote): Promise<Pass> {
    const { plan: made, byId } = computed;
    const refused: PlanRefusal[] = [];
    const kept: TaskId[] = [];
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
      moved = await this.apply(id, byId.get(id) as WorkTask, make, list, refused, guard);
    };

    for (const each of made.stalled)
      await reversible(each.card, (task, now) => stallWrite(task, each.why, now), wrote.stalled);
    // A task still `stalled` that the plan neither stalled nor failed leaves it: it fits now, or something else holds it.
    const waiting = new Set([...made.stalled, ...made.failed].map(each => each.card));
    for (const [id, task] of byId) {
      if (waiting.has(id)) continue;
      const decision = decisionOf(task, made, computed.facts, computed.unread, computed.closed);
      if (decision === 'keep') kept.push(id);
      else if (decision === 'resume') await reversible(id, resumeWrite, wrote.resumed);
    }
    return { moved, kept, refused };
  }

  /**
   * The plan, or why there is none. TOTAL: whatever it reads and cannot (the roster, the asks, the holdings, the schedule's parse)
   * is a `problem` that closes the stalls, the resumes and what would start; it never throws and never stops a fail. `announce`
   * is whether its warnings are said (a second look at the same board says nothing twice).
   */
  private async compute(at: string, announce: boolean): Promise<Computed | { readonly problem: string }> {
    const say: BoardDiagnostics = announce ? this.ports.diagnostics : { warn: () => undefined };
    try {
      return await this.read(at, say);
    } catch (error) {
      const why = wordsOf(error);
      say.warn(`the planner could not read the board: ${why}`);
      return { problem: `the board could not be read, so nothing was planned: ${why}` };
    }
  }

  private async read(at: string, say: BoardDiagnostics): Promise<Computed | { readonly problem: string }> {
    let board: Awaited<ReturnType<PlannerPorts['board']>>;
    let live: ReadonlySet<string>;
    try {
      // ONE roster snapshot feeds every capacity read of this tick: the holdings below and the plan's own count of who runs.
      live = await this.ports.live();
      board = await this.ports.board(live);
    } catch (error) {
      // The roster, or who holds a slot, could not be read whole: capacity is UNKNOWN for this tick, so nothing is assigned, resumed
      // or stalled on part of it (a deadline fail needs none of it).
      const why = wordsOf(error);
      say.warn(`the planner could not read the roster: ${why}`);
      return { problem: `roster unknown, so nothing was planned: ${why}` };
    }
    const { tasks, index, revision } = board;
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
    const spent = await this.spentIn(scopes, say);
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
      say.warn(`the planner could not read the lanes of project ${project}: ${why}`);
    for (const [project, why] of closed)
      if (!lanes.unreadable.has(project)) say.warn(`the planner left project ${project} alone: ${why}`);
    const byId = new Map(workTasks.map(task => [task.id, task]));
    const open = (id: TaskId): boolean => !closed.has(byId.get(id)?.projectId ?? '');
    const made = plan(input.value, now);
    // WHO FAILS is the one rule over each task's own row, not the scheduler's reading of its cards: the plan shows what a tick writes.
    const failed = workTasks
      .filter(task => deadlineLapsed(task, now))
      .map(task => task.id)
      .sort()
      .map((card): Failed => ({ card, why: 'deadline passed' }));
    return {
      at: now,
      facts,
      input: input.value,
      revision,
      // A project left alone has no room (nothing is assigned there, so no emergency is either) and its running tasks are named
      // `notPreemptible`, so no pause is ever chosen from it. What is said about its waiting cards is a reading of figures the
      // scheduler was not given: none of it is shown or written.
      plan: { ...made, failed, stalled: made.stalled.filter(each => open(each.card)) },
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
   * way back, a fail), applied to the row as it is read there. A task the plan's row already stands as (the write would change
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
  ): Promise<boolean> {
    try {
      if (make(planned, this.ports.now()).kind === 'same') return false;
      const changed: Task[] = [];
      await this.ports.write(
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
        this.ports.changed([task]);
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

  /**
   * What a task was waiting on when the plan was read: a slot, and each block still open, in words. It colours the reason of a fail
   * (labelled with the instant of the picture) and is never an input to it.
   */
  private waitedOn(computed: Computed, task: WorkTask): WaitedOn {
    const card = computed.input.cards.find(each => each.id === task.id) as ScheduleInput['cards'][number];
    const blocks = card.blocks
      .filter(block => block.open)
      .map(block => (block.on === null ? block.kind : `${block.kind} ${block.on}`));
    return { what: [...(task.work.stage === 'stalled' ? ['a slot'] : []), ...blocks], asOf: computed.at };
  }
}
