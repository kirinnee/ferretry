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
import { InstantSchema } from '@ferretry/std';
import {
  type BoardProjectId,
  type Task,
  type TaskId,
  type WorkConfig,
  CardSchema,
  projectUsdPerDay,
} from '../../../contract/index.ts';
import type { BoardIndex } from '../board/graph.ts';
import type { BoardDiagnostics, BoardWrite } from '../board/index.ts';
import { type PlanWrite, failWrite, resumeWrite, stallWrite, standsAsPlanned } from './plan-writes.ts';
import { plan, type Plan } from './scheduler.ts';
import { isWorkTask, type PlanFacts, type SpentToday, toScheduleInput, type WorkTask } from './to-scheduler.ts';
import type { ScheduleInput } from './types.ts';

/** The scopes a spend figure is wanted for: only the ones with a limit set are read. */
export interface SpendScopes {
  readonly machine: boolean;
  readonly projects: readonly BoardProjectId[];
}

export interface PlannerPorts {
  /** The open working set of the board: the tasks and the index they sit in. */
  readonly board: () => Promise<{ readonly tasks: readonly Task[]; readonly index: BoardIndex }>;
  readonly laneSets: (projects: readonly BoardProjectId[]) => Promise<PlanFacts['laneSets']>;
  /** The ferrets that are not stopped. */
  readonly live: () => Promise<ReadonlySet<string>>;
  /** Live round roles by task id (from Loops, through the board's hook); empty while nothing runs rounds. */
  readonly roles: () => Promise<ReadonlyMap<string, number>>;
  /** The open ask of each task that has one. */
  readonly asks: () => Promise<ReadonlyMap<string, string>>;
  readonly spent: (scopes: SpendScopes) => Promise<SpentToday>;
  readonly work: () => WorkConfig;
  /** One task's read-decide-write, inside that task's serial section (`BoardStore.write`). */
  readonly write: (
    id: TaskId,
    decide: (current: Task | undefined) => Promise<BoardWrite<PlanWrite['kind']>>,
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
  readonly input: ScheduleInput;
  readonly plan: Plan;
  readonly byId: ReadonlyMap<TaskId, Task>;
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
    const tried = (list: TaskId[], id: TaskId, make: (task: WorkTask, now: string) => PlanWrite): Promise<void> =>
      this.apply(id, byId.get(id) as WorkTask, make, list, refused);

    for (const each of made.failed) await tried(failed, each.card, failWrite);
    for (const each of made.stalled) {
      await tried(stalled, each.card, (task, now) => stallWrite(task, each.why, now));
    }
    // A task still `stalled` that the plan neither stalled nor failed leaves it: it fits now, or something else holds it.
    const waiting = new Set([...made.stalled, ...made.failed].map(each => each.card));
    const kept: TaskId[] = [];
    const work = this.ports.work();
    for (const [id, task] of byId) {
      // Only a stall this job wrote (it returns to `work`) is this job's to clear; another phase's stall is theirs.
      if (task.work?.stage !== 'stalled' || task.work.resumeTo !== 'work' || waiting.has(id)) continue;
      // A spend limit that applies to this task and cannot be read keeps the LAST stall: an outage never clears a spend stall.
      if (limitUnread(work, task.projectId, computed.unread)) kept.push(id);
      else await tried(resumed, id, resumeWrite);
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
    const { tasks, index } = await this.ports.board();
    const work = this.ports.work();
    const workTasks = tasks.filter(isWorkTask);
    const projects = [...new Set(workTasks.map(task => task.projectId))];
    const scopes: SpendScopes = {
      machine: work.capacity.machine.usdPerDay !== undefined,
      projects: projects.filter(project => projectUsdPerDay(work, project) !== undefined),
    };
    const [laneSets, live, roles, asks] = await Promise.all([
      this.ports.laneSets(projects),
      this.ports.live(),
      this.ports.roles(),
      this.ports.asks(),
    ]);
    const spent = await this.spentIn(scopes);
    const input = toScheduleInput(tasks, { index, laneSets, live, roles, asks, work, spent: spent.spent });
    if (!input.ok) return { problem: input.error };
    return {
      input: input.value,
      plan: plan(input.value, InstantSchema.parse(at)),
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
   * One task's write, inside its own serial section and from its CURRENT state: the plan was made a moment ago, so the
   * write asks the rules again and stores nothing if the task has moved on. A task that cannot be written is said once and
   * left; one bad task never stops the others.
   */
  private async apply(
    id: TaskId,
    planned: WorkTask,
    make: (task: WorkTask, now: string) => PlanWrite,
    wrote: TaskId[],
    refused: PlanRefusal[],
  ): Promise<void> {
    try {
      const changed: Task[] = [];
      await this.ports.write(id, async current => {
        if (current === undefined || !isWorkTask(current) || !standsAsPlanned(planned, current)) {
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
      });
      for (const task of changed) {
        wrote.push(id);
        this.ports.changed([task]);
      }
    } catch (error) {
      this.ports.diagnostics.warn(
        `the planner could not write &${id}: ${String(error instanceof Error ? error.message : error)}`,
      );
      refused.push({ task: id, why: 'it could not be written' });
    }
  }
}
