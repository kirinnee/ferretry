/**
 * Reversible capacity planning. Deadline failures are committed by a separate sweep before this planner runs; the plan still
 * READS each task's deadline (Part D's `plan()` owns "an overdue row plans nothing" and lists it in `plan.failed`), so a lapsed row
 * is never assigned, stalled or resumed, and the exposed plan shows who the next tick fails. The planner WRITES no fail.
 *
 * A PREVIEW IS A TICK: `preview()` is the same pass as `tick()` run through a {@link Recording} (it records each write instead of
 * making it and reads its own writes back), so it reports exactly what the tick would, on the same clock and roster.
 */
import { type Instant, InstantSchema } from '@ferretry/std';
import {
  type BoardProjectId,
  type WorkIntent,
  type RoundRole,
  type Task,
  type TaskId,
  type WorkConfig,
  type WorkDispatchMode,
  type WorkRefusalCode,
  CardSchema,
  projectUsdPerDay,
} from '../../../contract/index.ts';
import { BoardIndex } from '../board/graph.ts';
import { BoardError, type BoardDiagnostics, type WriteGuard } from '../board/index.ts';
import { type Effects, liveEffects, Recording } from './effects.ts';
import { type Holding, occupancyOf } from './occupancy.ts';
import { handBackWrite, type IntentSpec, type PlanWrite, intentWrite, resumeWrite, stallWrite } from './plan-writes.ts';
import { type Assignment, plan, type Plan } from './scheduler.ts';
import { type HolderEnd, type HolderState, holderAction, isOrderedKind } from './holder-action.ts';
import { configDigestOf, personMovedSince } from './intent.ts';
import { handBackWords } from './start-scheduled.ts';
import { heldTasksOf, isReadyStep, parentsOf, unitStepsOf } from './unit-steps.ts';
import { planRounds, type RoundsPlan, type RoundsPlanPorts } from './rounds-plan.ts';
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

/** One board reading: the tasks and the index they sit in, at ONE change counter, and (while dispatch is on) the W2 eligible set and the live round roles. */
interface WorkSnapshot {
  readonly tasks: readonly Task[];
  readonly index: BoardIndex;
  readonly revision: number;
  readonly dispatchMode?: WorkDispatchMode;
  readonly eligible?: readonly Task[];
  readonly roles?: readonly RoundRole[];
  readonly live?: ReadonlySet<string>;
}

export interface PlannerPorts {
  /**
   * The open working set of the board and the live ferrets' holdings: the tasks and the index they sit in. It is handed the
   * ONE roster snapshot of this tick (`live`), so who holds a slot is mapped from the same ferrets the plan counts.
   * `revision` is the board's change counter the snapshot was read at: a stall or a resume commits only while the board is
   * still at it.
   */
  readonly board: (live: ReadonlySet<string>) => Promise<WorkSnapshot>;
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
  /** Starts the rounds of approved tasks. Absent (the code keeps it off, or nobody starts rounds): `rounds` plans as `off` does. */
  readonly rounds?: RoundsPlanPorts;
  /** Whether `ferret` may take `step` as its unit's next step: a live helper that is not the topic's lead. Absent: no agent takes a step. */
  readonly mayContinue?: (step: Task, ferret: string) => Promise<boolean>;
  /** The lead of the topic a task belongs to, or `undefined` when it has none. Absent: no task has one. */
  readonly leadOf?: (task: Task) => Promise<string | undefined>;
  /** Why a ferret that is no longer live ended (the holder rule reads it). Absent: every end reads as a crash. */
  readonly holderEnd?: (ferret: string) => Promise<HolderEnd>;
  /**
   * Whether the fact a REFUSED start waits on has changed (a lead appeared, a folder was registered, start authority was granted): the
   * task is then planned again. Absent: a refusal is cleared only by a moved config or a person's move.
   */
  readonly refusalCleared?: (task: WorkTask, code: WorkRefusalCode) => Promise<boolean>;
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
  readonly dispatchMode: WorkDispatchMode;
  /** A ready step whose unit's idle agent takes it (W1); only while dispatch is on. */
  readonly continues: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** Make tasks at work whose rounds do not start by themselves now, each with why. */
  readonly waits: RoundsPlan['waits'];
  /** The intents this pass committed (a tick) or would commit (a preview): the dispatcher's one decision per task, each executed by the reconciler. */
  readonly intents: readonly { readonly task: TaskId; readonly kind: WorkIntent['kind'] | 'hand-back' }[];
}

const EMPTY: Pick<WorkPlanReport, 'stalled' | 'resumed' | 'refused' | 'kept' | 'continues' | 'intents' | 'waits'> = {
  waits: [],
  continues: [],
  intents: [],
  kept: [],
  stalled: [],
  resumed: [],
  refused: [],
};

const NO_ROUNDS: RoundsPlan = { starts: [], waits: [], holdings: [], weights: new Map() };

/** One dispatcher decision a pass writes in its reversible chain: an intent, or the hand-back of a task to its lead (a pure board write). */
interface Pending {
  readonly task: TaskId;
  readonly kind: WorkIntent['kind'] | 'hand-back';
  readonly make: (task: WorkTask, now: string) => PlanWrite;
}

interface Computed {
  /** The decisions the plan makes for the dispatcher, in the plan's order. */
  readonly pending: readonly Pending[];
  /** The dispatch mode of the config this plan was made from: the report says it, and a dispatcher applies the plan only while it is still the effective one. */
  readonly mode: WorkDispatchMode;
  readonly continues: readonly { readonly task: TaskId; readonly ferret: string }[];
  readonly waits: RoundsPlan['waits'];
  /** The facts besides the tasks that the plan was made from. */
  readonly facts: PlanFacts;
  /** The board's change counter the plan was read at. */
  readonly revision: number;
  readonly plan: Plan;
  readonly byId: ReadonlyMap<TaskId, WorkTask>;
  readonly unread: Unread;
  /** The projects left alone this pass, each with why (a money figure the scheduler cannot hold). */
  readonly closed: ReadonlyMap<string, string>;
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
 * The stalled tasks that must STAY stalled: the owner has yet to dispose of a task the rounds stopped (its `ownerHold`), or a spend limit applies and cannot be read, and nobody works the task (an outage never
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
      // A task the rounds stopped waits for the owner, whoever holds a slot and whatever the spend: a free slot is no disposition.
      .filter(
        task => task.work.ownerHold !== undefined || (!held.has(task.id) && limitUnread(work, task.projectId, unread)),
      )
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

/** One pure rule of a write: the task as it is read, and the instant, make the write (or say there is none). */
type Make = (task: WorkTask, now: string) => PlanWrite;

/** The most intents one pass commits: a plan that fits is never this large, so a bug cannot launch a crowd. */
export const MAX_INTENTS_PER_PASS = 8;

/** How many times one tick plans again when the board moved under a write (then the next tick takes over). */
const REPLANS = 3;

/** Why a write that rests on the board's counter was not made. */
const MOVED = 'the board changed under it: it is planned again next tick';

/** What one pass wrote and left: the writes accumulate over a tick's passes, the rest is the last pass's. */
interface Wrote {
  readonly stalled: Set<TaskId>;
  readonly resumed: Set<TaskId>;
  readonly intents: Map<TaskId, Pending['kind']>;
}

/** What one pass reports besides what it wrote, and whether a board that moved cut it short. */
interface Pass {
  readonly moved: boolean;
  readonly revision: number;
  readonly kept: readonly TaskId[];
  readonly refused: readonly PlanRefusal[];
}

export class WorkPlanner {
  /** Why the runs could not be read the last time: said once, not at every tick. */
  private runsUnread: string | undefined;

  constructor(private readonly ports: PlannerPorts) {}

  /**
   * Whether the plan is made FOR a dispatcher: one is wired AND `work.dispatch` is on. Off, the plan is a plain reading exactly as it was
   * before dispatch existed: nothing asks the takers, nothing is reserved for a run, nothing waits on a lead, an emergency names its victim.
   */
  private dispatchMode(): WorkDispatchMode {
    return this.ports.dispatching === true ? this.modeOf(this.ports.work()) : 'off';
  }

  /** The mode of ONE reading of the config: the plan and the mode it reports are made from the same object, so they cannot disagree. */
  private modeOf(work: WorkConfig): WorkDispatchMode {
    if (this.ports.dispatching !== true) return 'off';
    return work.dispatch === 'rounds' && this.ports.rounds === undefined ? 'off' : work.dispatch;
  }

  /**
   * Whether an order to start rounds that is out still finds its places, its share of the day's money and its turn: the SAME plan once more, for this
   * one task, as if its order were not out yet. `undefined`: it fits. It writes nothing.
   */
  async roundsRoom(id: TaskId): Promise<string | undefined> {
    const without = (task: Task): Task => {
      if (task.id !== id || !isWorkTask(task)) return task;
      const { intent: _out, ...work } = task.work;
      return { ...task, work };
    };
    const looking: Effects = { ...new Recording(), changed: () => undefined, seen: tasks => tasks.map(without) };
    const made = await this.compute(this.ports.now(), looking, id);
    if ('problem' in made) return made.problem;
    return made.pending.some(each => each.task === id && each.kind === 'rounds')
      ? undefined
      : (made.waits.find(each => each.task === id)?.why ?? 'there is no room for it now');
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
  async run(effects: Effects): Promise<WorkPlanReport> {
    const at = this.ports.now();
    const wrote: Wrote = { stalled: new Set(), resumed: new Set(), intents: new Map() };
    let computed = await this.compute(at, effects);
    if ('problem' in computed)
      return { at, plan: null, problem: computed.problem, closed: [], dispatchMode: this.dispatchMode(), ...EMPTY };
    let pass = await this.pass(computed, wrote, effects);
    let problem: string | undefined;
    for (let again = 1; pass.moved && again < REPLANS; again += 1) {
      const next = await this.compute(this.ports.now(), effects);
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
      waits: computed.waits,
      intents: [...wrote.intents].map(([task, kind]) => ({ task, kind })),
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
    // The dispatcher's decisions go in the SAME chain, after the stalls and resumes they follow from (a stalled task that fits is resumed first,
    // then given its intent): each is guarded by the counter the one before left, and the first conflict ends the chain.
    let written = 0;
    for (const each of computed.pending) {
      if (written >= MAX_INTENTS_PER_PASS) {
        refused.push({
          task: each.task,
          why: `a pass commits at most ${MAX_INTENTS_PER_PASS}: it waits for the next plan`,
        });
        continue;
      }
      const sink = new Set<TaskId>();
      await reversible(each.task, each.make, sink);
      if (sink.has(each.task)) {
        wrote.intents.set(each.task, each.kind);
        written += 1;
      }
    }
    return { moved, revision: counter.at, kept: decided.kept, refused };
  }

  /**
   * The plan, or why there is none. TOTAL: whatever it reads and cannot (the roster, the asks, the holdings, the schedule's parse)
   * is a `problem` that closes the stalls, the resumes and what would start; it never throws.
   */
  private async compute(at: string, effects: Effects, only?: TaskId): Promise<Computed | { readonly problem: string }> {
    const say = this.ports.diagnostics;
    try {
      return await this.read(at, say, effects, only);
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
    only: TaskId | undefined,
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
    const roles = board.roles ?? (await this.readRoles(live, say));
    if ('problem' in roles) return roles;
    const mode = this.modeOf(work);
    const dispatching = mode === 'on';
    if (board.dispatchMode !== undefined && mode !== 'off' && board.dispatchMode !== mode)
      return { problem: 'dispatch changed during the board read: it is planned again next tick' };
    // Whose rounds go on is asked also while dispatch is off: stalling a task between two of its ferrets ends its run.
    const active = await this.readStartFerrets(workTasks, say);
    if ('problem' in active) return active;
    const weights = mode !== 'off' ? active : new Map<TaskId, number>();
    const spent = await this.spentIn(scopes, say);
    // The ONE occupancy list: who works what, from the roster, the rounds and the OPEN intents. The plan, the resume rule, a task's
    // state and the unit steps all read it.
    const occupied = occupancyOf(tasks, roles, live);
    const digest = configDigestOf(work);
    const now = InstantSchema.parse(at);
    // The rounds of approved tasks are planned first: what they start holds its places in everything below.
    const rounds = await this.readRounds(
      { mode, tasks, occupied, weights, live, now, work, spent, digest, index, only },
      say,
    );
    const holdings = [...occupied, ...rounds.holdings];
    const held = heldTasksOf(holdings);
    const units = dispatching
      ? await this.readUnits(tasks, workTasks, holdings, live, effects, board.eligible)
      : undefined;
    const facts: PlanFacts = {
      index,
      holdings,
      startFerrets: new Map([...weights, ...rounds.weights]),
      going: new Set(active.keys()),
      ...(dispatching ? { dispatching: true } : {}),
      ...(units === undefined ? {} : { units }),
      ...(dispatching ? { cannotStart: await this.refusals(workTasks, digest, say) } : {}),
      keep: mustStayStalled(workTasks, held, work, spent.unread),
      work,
      spent: spent.spent,
    };
    const input = toScheduleInput(tasks, facts);
    if (!input.ok) return { problem: input.error };
    const closed = closedProjects(tasks, facts);
    // A project the scheduler could not be told about says so, once, naming it; every other project plans on.
    for (const [project, why] of closed) say.warn(`the planner left project ${project} alone: ${why}`);
    const byId = new Map(workTasks.map(task => [task.id, task]));
    const open = (id: TaskId): boolean => !closed.has(byId.get(id)?.projectId ?? '');
    const planned = plan(input.value, now);
    // A step the unit's own agent takes is handed over, never started: it is the plan's admission (blocks, deadline, capacity and spend judged like any card's).
    const continues = planned.assign.flatMap(each =>
      each.carrier === undefined ? [] : [{ task: each.card, ferret: each.carrier }],
    );
    const made = { ...planned, assign: planned.assign.filter(each => each.carrier === undefined) };
    // No intent is committed against a spend limit whose figure could not be read: the plan was made without it, and a ferret is never launched on the guess.
    const spendable = (id: TaskId): boolean =>
      open(id) && !limitUnread(work, byId.get(id)?.projectId ?? '', spent.unread);
    const pending = [
      ...rounds.starts.map(
        (each): Pending => ({
          task: each.task,
          kind: 'rounds',
          make: (current, when) =>
            intentWrite(current, { kind: 'rounds', version: each.version, config: digest }, when),
        }),
      ),
      ...(dispatching ? await this.pendingOf(planned.assign, byId, live, digest, spendable, say) : []),
    ];
    return {
      mode,
      pending,
      waits: rounds.waits,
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

  /** What starts its rounds by itself this pass, and why the others do not (`rounds-plan.ts`). Nothing while the switch, or the code, keeps it off. */
  private async readRounds(
    at: {
      readonly mode: WorkDispatchMode;
      readonly tasks: readonly Task[];
      readonly occupied: readonly Holding[];
      readonly weights: ReadonlyMap<TaskId, number>;
      readonly live: ReadonlySet<string>;
      readonly now: Instant;
      readonly work: WorkConfig;
      readonly spent: { readonly spent: SpentToday; readonly unread: Unread };
      readonly digest: string;
      readonly index: BoardIndex;
      readonly only: TaskId | undefined;
    },
    say: BoardDiagnostics,
  ): Promise<RoundsPlan> {
    const ports = this.ports.rounds;
    if (at.mode === 'off' || ports === undefined) return NO_ROUNDS;
    const { tasks, live, now, work, index } = at;
    const workTasks = tasks.filter(isWorkTask);
    const facts: PlanFacts = {
      index,
      holdings: at.occupied,
      startFerrets: at.weights,
      cannotStart: await this.refusals(workTasks, at.digest, say),
      work,
      spent: at.spent.spent,
    };
    const closed = closedProjects(tasks, facts);
    const projectOf = new Map(workTasks.map(task => [task.id, task.projectId]));
    const spendable = (id: TaskId): boolean => {
      const project = projectOf.get(id) ?? '';
      return !closed.has(project) && !limitUnread(work, project, at.spent.unread);
    };
    return await planRounds({ tasks, facts, live, now, work, spendable, only: at.only }, ports);
  }

  /**
   * The units of this tick (W1): W2's eligible set (the units `fy board units` shows), the units a worker holds, and the idle agent that
   * would take each ready step. An agent is kept only when it may take the step (a live helper, never the lead). A source that cannot answer
   * refuses the whole plan when W2 cannot answer.
   */
  private async readUnits(
    tasks: readonly Task[],
    workTasks: readonly WorkTask[],
    holdings: ReturnType<typeof occupancyOf>,
    live: ReadonlySet<string>,
    effects: Effects,
    snapshotEligible: readonly Task[] | undefined,
  ): Promise<{
    of: ReadonlyMap<TaskId, string>;
    order: ReadonlyMap<TaskId, number>;
    active: ReadonlySet<string>;
    carriers: ReadonlyMap<TaskId, string>;
  }> {
    // An unreadable W2 set aborts dispatch planning; no weaker open-board fallback.
    if (snapshotEligible === undefined) throw new Error('the complete W2 snapshot could not be read');
    const eligible = effects.seen(snapshotEligible);
    const parents = parentsOf(tasks);
    const held = heldTasksOf(holdings);
    const ready = workTasks.filter(task => isReadyStep(task, held, parents));
    // A carrier a hand-over to it was given up on is never offered the same step again.
    const abandoned = new Map(
      workTasks.flatMap(task => {
        const intent = task.work.intent;
        return intent?.kind === 'continue' && intent.outcome?.kind === 'gave-up' && intent.ferret !== undefined
          ? [[task.id, intent.ferret] as const]
          : [];
      }),
    );
    const steps = unitStepsOf(eligible, holdings, { all: tasks, live, abandoned });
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
    return { of: steps.units, order: steps.order, active: steps.active, carriers };
  }

  /**
   * The tasks whose start was REFUSED and whose refusal still stands, each with why: they wait and take no place, so the next startable task
   * is considered. A refusal is a fact written once (the closed intent's outcome) and read here on every tick, for a task at `work` AND for one
   * stalled on its way back to it, so a stall can never flap back into a start: it stands until the fact it names changes (a lead appears, a
   * folder is registered, start authority is granted), a person moves the task, or the work config moves.
   */
  private async refusals(
    workTasks: readonly WorkTask[],
    digest: string,
    say: BoardDiagnostics,
  ): Promise<ReadonlyMap<TaskId, string>> {
    const found = new Map<TaskId, string>();
    for (const task of workTasks) {
      const intent = task.work.intent;
      const outcome = intent?.outcome;
      if (intent === undefined || outcome?.kind !== 'refused') continue;
      if (!(task.work.stage === 'work' || (task.work.stage === 'stalled' && task.work.resumeTo === 'work'))) continue;
      if (intent.config !== digest || personMovedSince(task, outcome.after)) continue;
      if (outcome.until !== undefined && Date.parse(this.ports.now()) >= Date.parse(outcome.until)) continue;
      try {
        if (outcome.code !== 'start-refused' && (await this.ports.refusalCleared?.(task, outcome.code)) === true)
          continue;
      } catch (error) {
        say.warn(`the planner could not read whether the refusal of &${task.id} still stands: ${wordsOf(error)}`);
      }
      found.set(task.id, outcome.why);
    }
    return found;
  }

  /** The state of the ferret that holds a task: the one fact `holderAction` reads (every rule about it lives there). */
  private async holderOf(task: WorkTask, live: ReadonlySet<string>): Promise<HolderState> {
    const ferret = task.assignee;
    if (ferret === null) return { state: 'none' };
    if (live.has(ferret)) return { state: 'live', lead: ferret === (await this.ports.leadOf?.(task)) };
    return { state: 'ended', end: (await this.ports.holderEnd?.(ferret)) ?? 'crashed' };
  }

  /**
   * What the plan's assignments become for the dispatcher: an intent each (a start, a hand-over to the unit's agent, a hand-over to the lead), or,
   * when the holder rule says so (`holderAction`, the ONE decision about a holder), the hand-back of the task to its lead. Nothing here acts: these
   * are the decisions the pass commits in its reversible chain.
   */
  private async pendingOf(
    assign: readonly Assignment[],
    byId: ReadonlyMap<TaskId, WorkTask>,
    live: ReadonlySet<string>,
    config: string,
    open: (id: TaskId) => boolean,
    say: BoardDiagnostics,
  ): Promise<readonly Pending[]> {
    const out: Pending[] = [];
    const intent = (task: WorkTask, spec: IntentSpec): Pending => ({
      task: task.id,
      kind: spec.kind,
      make: (current, now) => intentWrite(current, spec, now),
    });
    const handBack = (task: WorkTask, words: string): Pending => ({
      task: task.id,
      kind: 'hand-back',
      make: (current, now) =>
        handBackWrite(
          current,
          `${words}: it is handed back to its lead, nobody holds it and nothing starts on it`,
          now,
        ),
    });
    for (const each of assign) {
      const task = byId.get(each.card);
      if (task === undefined || !open(each.card)) continue;
      try {
        if (each.to === 'lead') {
          // The same ONE rule about a holder, for the one end it has a cap for: a lead that keeps CRASHING is not resumed again and again; the task
          // is parked with a note. A lead that was stopped or finished is resumed, as before (the resume is paced by the reconciler).
          const holder = holderAction({ holder: await this.holderOf(task, live), starts: task.work.launches ?? 0 });
          if (holder.action === 'hand-to-lead' && holder.why === 'failed') {
            out.push(handBack(task, handBackWords(holder.why, task.assignee, task.work.launches ?? 0)));
            continue;
          }
          const lead = await this.ports.leadOf?.(task);
          out.push(intent(task, { kind: 'lead', ...(lead === undefined ? {} : { ferret: lead }), config }));
          continue;
        }
        // A make or watch task nobody holds is not started here: its rounds or timer are the lead's own.
        if (each.carrier === undefined && isOrderedKind(task.work.kind) && task.assignee === null) continue;
        // The ONE rule about a holder applies to a unit's next step as well as to a start: a step whose last helper finished, was stopped
        // or kept failing goes back to its lead, never to its unit's agent.
        const decision = holderAction({ holder: await this.holderOf(task, live), starts: task.work.launches ?? 0 });
        if (decision.action === 'replace') {
          out.push(
            intent(
              task,
              each.carrier === undefined
                ? { kind: 'start', config }
                : { kind: 'continue', ferret: each.carrier, config },
            ),
          );
        } else if (decision.action === 'hand-to-lead') {
          out.push(handBack(task, handBackWords(decision.why, task.assignee, task.work.launches ?? 0)));
        }
      } catch (error) {
        say.warn(`the planner could not decide what to do for &${each.card}: ${wordsOf(error)}`);
      }
    }
    return out;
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
      const read = await ask(makes);
      this.runsUnread = undefined;
      return read;
    } catch (error) {
      const why = wordsOf(error);
      if (this.runsUnread !== why) say.warn(`the planner could not read how many ferrets a task's rounds run: ${why}`);
      this.runsUnread = why;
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
