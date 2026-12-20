/**
 * DISPATCH (Work wiring E6): the board ACTS on a plan. `plan.assign` starts work, `plan.preempt` pauses a lower task for an
 * emergency, and a task the deadline sweep failed has its work stopped. This is the one place the scheduler starts ferrets, so
 * every start is bounded here:
 *
 * - A START is only ever one the PLAN made (`plan.assign`, never a task's own claim), only from a TICK (a preview never starts
 *   anything), and only from a plan the board could be read for. Nothing starts on a plan whose spend figure could not be read
 *   (`spendUnread`: the cost of a start is unknown, never zero), nothing starts on a task kept stalled for that reason (`kept`),
 *   nothing starts in a project the pass left alone (`closed`).
 * - The task is READ AGAIN at the start (the plan is a reading, the board may have moved): it must still be at `work`, not
 *   dropped, not past its deadline and not held by a live ferret.
 * - A start is NAMED (`work:<task>:<starts>`): the same name twice is one ferret, so a crash between the start and the write that
 *   records it replays as the same start. The write that hands the task over re-checks the row; a task that was closed in the
 *   meantime stops the new ferret and is refused.
 * - A HELPER always has a parent, its topic's lead (Part M's lineage reads `parent` alone). A task with no lead is refused.
 * - What becomes of the FERRET THAT HOLDS a task is ONE decision, `holderAction` (holder-action.ts), and this class only executes it: keep,
 *   pause-stop, resume, replace or hand-to-lead. No other method here holds a rule about a holder, and none reads a run's state.
 * - ONE RULE for the work of a task an emergency preempts, LEVEL-TRIGGERED (read afresh every tick, so no order of ticks, restarts or
 *   crashes can leave a state no later tick sees):
 *   1. PAUSE: while the plan preempts a task F and anything of F's work is still live, every tick the board asks the helper to
 *      `stop('polite')` and, for a make task, the round runner to stop AT THE END OF ITS ROUND (the `pause` order, then the `stop`
 *      order once the round ended). F gets `work.paused {at, for}` once. The lead session is never stopped. Nothing of F stays live
 *      once the pause completes: there is no "live helper whose rounds are stopped".
 *   2. RESUME is ONLY through `plan.assign`: a paused task is an ordinary ready task, so it resumes only when the plan gives it a slot,
 *      and the plan counts EVERY ferret the start launches (the helper, and for a make task its round roles). The dispatch then resumes
 *      the same helper (or starts a fresh one) and, for a make task, sends the taker `start`. NO start of any kind happens outside
 *      `plan.assign`.
 *   3. AN EXPLICIT STOP WINS: only a pause the scheduler ENDED (read from the run's own end row) is resumable. A run the lead, the owner
 *      or the Warden stopped answers `explicit` to the start, and the task is parked (the mark clears, nobody holds it).
 *   4. INTERRUPTED OR WITHDRAWN: a daemon that died between the mark and the stop re-sends the stop next tick while the plan still
 *      preempts F; if the plan no longer preempts F and F's work is still live (the stop never landed), the mark is cleared and nothing is
 *      stopped.
 *   The round_run_pauses statement (Loops) stays, append-only; the pause request is still recorded there, but it is no longer a cause.
 *   Declared gap: Ferrets records a stop without its actor, so the owner stopping a HELPER in the instant between the mark and the
 *   board's own polite stop reads as the scheduler's pause (a run's end carries its cause, a helper's does not).
 * - An end somebody CHOSE (`signal done`, the owner's stop) is handed to the lead once, never replaced; a crash is replaced at most
 *   {@link MAX_REPLACEMENTS} times; a refused resume is decided once. The old ferret, if revived, is no longer the assignee.
 * - An emergency waits for the ferret it pauses to be gone before its own start, so capacity is never exceeded while a polite
 *   stop is still running.
 * - At most {@link MAX_STARTS_PER_PASS} starts a pass: the rest wait for the next plan, which a start itself kicks.
 *
 * What one pass did is a {@link DispatchReport}: `freed` says a ferret was stopped, so the job plans again IN THE SAME TICK
 * (an emergency does not wait a beat behind a failed task).
 */
import { InstantSchema, type Result } from '@ferretry/std';
import {
  CardSchema,
  type Task,
  type TaskId,
  type WorkBlock,
  type WorkDispatchTaker,
  type WorkOrder,
  WorkOrderAnswerSchema,
  formatTaskRef,
} from '../../../contract/index.ts';
import type { BoardDiagnostics, BoardWrite } from '../board/index.ts';
import { withEvent } from '../board/task-actions.ts';
import { pastDeadline } from './deadline.ts';
import { SCHEDULER_ACTOR, handBackWrite } from './plan-writes.ts';
import type { Assignment, Plan, Preemption } from './scheduler.ts';
import {
  type HandBack,
  type HolderDecision,
  type HolderEnd,
  type HolderState,
  asksRounds,
  holderAction,
  isOrderedKind,
} from './holder-action.ts';
import {
  handBackWords,
  leadFailedNote,
  leadHandBackNote,
  leadHandOver,
  leadPauseNote,
  restartRefusedNote,
  resumeNote,
  scheduledBrief,
  scheduledTitle,
  startKeyOf,
} from './start-scheduled.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';

/** The most ferrets one dispatch pass starts or resumes: a plan that fits is never this large, so a bug cannot spawn a crowd. */
export const MAX_STARTS_PER_PASS = 8;

/** What a dispatch pass reads of a planning pass: only a tick's report, never a preview's. */
export interface Dispatchable {
  readonly plan: Plan | null;
  readonly problem?: string | undefined;
  readonly spendUnread?: true | undefined;
  readonly kept: readonly TaskId[];
  readonly closed: readonly { readonly project: string; readonly why: string }[];
  /** The tasks at work that carry the scheduler's pause mark (a stop that never landed is re-sent, a mark nobody asks for is cleared). */
  readonly marked?: readonly TaskId[] | undefined;
}

export interface DispatchPorts {
  readonly now: () => string;
  /** One task, read afresh (a point read: its spec text included). */
  readonly task: (id: TaskId) => Promise<Task | undefined>;
  /** The ferrets that are not stopped. */
  readonly live: () => Promise<ReadonlySet<string>>;
  /** The lead of the topic a task belongs to (its top task's topic ferret), or `undefined` when it has none. */
  readonly leadOf: (task: Task) => Promise<string | undefined>;
  /** The folder the task's project is registered at, or `undefined` for a project with none. */
  readonly folderOf: (task: Task) => Promise<string | undefined>;
  /** Who takes the orders for work no single ferret holds (Loops, through `board.work-dispatch`), asked afresh each time. */
  readonly takers: () => readonly WorkDispatchTaker[];
  readonly ferrets: {
    readonly startHelper: (job: {
      readonly folder: string;
      readonly title: string;
      readonly prompt: string;
      readonly lead: string;
      readonly key: string;
    }) => Promise<Result<string, string>>;
    readonly resume: (ferret: string, message: string) => Promise<Result<string, string>>;
    /**
     * Why a ferret that is no longer live ended: its own `signal done` or a stop (CHOSEN), or a crash (nobody's choice). A stop does not
     * say WHO stopped it: the dispatcher knows when it was its own pause (the task carries the pause mark).
     */
    readonly endOf: (ferret: string) => Promise<HolderEnd>;
    readonly stop: (ferret: string, how: 'polite' | 'now', reason: string) => Promise<void>;
  };
  /** Whether a task's rounds have a live role ferret now (Loops, through `board.round-roles`); throws when that cannot be told. */
  readonly roundsLive: (task: TaskId) => Promise<boolean>;
  /** Says something to a ferret (best effort: never the truth, never a start). */
  readonly told: (ferret: string, message: string, key: string) => Promise<void>;
  /** Makes the ferret's focus the task. */
  readonly focus: (ferret: string, task: Task) => Promise<void>;
  /** One task's read-decide-write, inside that task's serial section. */
  readonly write: <T>(id: TaskId, decide: (current: Task | undefined) => Promise<BoardWrite<T>>) => Promise<T>;
  /** Tells the board's readers these tasks changed. */
  readonly changed: (tasks: readonly Task[]) => void;
  readonly diagnostics: BoardDiagnostics;
  /** The shipped command name, so every command a brief prints exists after a rename. */
  readonly bin: string;
}

/** What one dispatch pass did. */
export interface DispatchReport {
  /** Why no start was made this pass (the plan was not one to start on); stops and notes still happen. */
  readonly held?: string;
  readonly started: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** A paused helper, or a stopped lead, that was resumed. */
  readonly resumed: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** Orders a taker took (the work of a make or watch task, or a pause or stop of it). */
  readonly ordered: readonly { readonly task: TaskId; readonly action: WorkOrder['action'] }[];
  readonly paused: readonly { readonly task: TaskId; readonly for: TaskId }[];
  readonly stopped: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** A task whose helper ended on its own choice or failed too often: it went back to its lead ONCE, and nothing starts on it. */
  readonly handedBack: readonly { readonly task: TaskId; readonly why: HandBack }[];
  /** A task an emergency would pause whose lead holds it: the lead was told, and the emergency waits while the lead lives. */
  readonly waiting: readonly { readonly task: TaskId; readonly for: TaskId; readonly why: string }[];
  readonly refused: readonly { readonly task: TaskId; readonly why: string }[];
  /** A ferret was stopped or paused: the slot it held frees, so the plan is made again in the same tick. */
  readonly freed: boolean;
}

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** One line for the daemon's log when a pass started, resumed, paused or stopped anything (`undefined` when it did none of them). */
export const dispatchLine = (report: DispatchReport | undefined): string | undefined =>
  report === undefined ||
  report.started.length + report.resumed.length + report.paused.length + report.stopped.length === 0
    ? undefined
    : `the work dispatch: started ${String(report.started.length)}, resumed ${String(report.resumed.length)}, paused ${String(report.paused.length)}, stopped ${String(report.stopped.length)}`;

/** The one place a pass collects what it did. */
class Tally {
  held: string | undefined;
  readonly started: { task: TaskId; ferret: string }[] = [];
  readonly resumed: { task: TaskId; ferret: string }[] = [];
  readonly ordered: { task: TaskId; action: WorkOrder['action'] }[] = [];
  readonly paused: { task: TaskId; for: TaskId }[] = [];
  readonly stopped: { task: TaskId; ferret: string }[] = [];
  readonly handedBack: { task: TaskId; why: HandBack }[] = [];
  readonly waiting: { task: TaskId; for: TaskId; why: string }[] = [];
  readonly refused: { task: TaskId; why: string }[] = [];
  /** The tasks a taker took a pause for whose work still runs until its round ends (the slot is not free yet). */
  readonly running = new Set<TaskId>();
  freed = false;

  get acted(): number {
    return this.started.length + this.resumed.length + this.ordered.filter(order => order.action === 'start').length;
  }

  report(): DispatchReport {
    return {
      ...(this.held === undefined ? {} : { held: this.held }),
      started: this.started,
      resumed: this.resumed,
      ordered: this.ordered,
      paused: this.paused,
      stopped: this.stopped,
      handedBack: this.handedBack,
      waiting: this.waiting,
      refused: this.refused,
      freed: this.freed,
    };
  }
}

/** The block without its pause mark: the work goes on. */
const unpaused = ({ paused: _paused, ...rest }: WorkBlock): WorkBlock => rest;

/** The plan to start on, or why it is not one, in words: only a plan the board was read for, with every spend figure that matters. */
export const startablePlan = (report: Dispatchable): { readonly plan: Plan } | { readonly held: string } => {
  if (report.plan === null || report.problem !== undefined)
    return { held: report.problem ?? 'the board could not be read as a schedule, so nothing starts' };
  if (report.spendUnread === true)
    return {
      held: 'today’s spend could not be read where a spend limit applies, so nothing starts (a start costs money)',
    };
  return { plan: report.plan };
};

export class WorkDispatcher {
  constructor(private readonly ports: DispatchPorts) {}

  /**
   * Acts on one tick's report. `failed` are the tasks the deadline sweep failed THIS tick: their work is stopped. Total: whatever
   * one task or one port does, it is said in the report and never stops the other tasks, and nothing here throws.
   */
  async run(report: Dispatchable, failed: readonly TaskId[]): Promise<DispatchReport> {
    const tally = new Tally();
    try {
      let live = await this.ports.live();
      for (const id of new Set(failed)) await this.stopFailed(id, live, tally);
      const startable = startablePlan(report);
      if ('held' in startable) {
        tally.held = startable.held;
        return tally.report();
      }
      const made = startable.plan;
      for (const each of made.preempt) await this.pause(each, live, tally);
      // The roster as the stops and pauses left it: what an emergency waits on is read from it.
      if (tally.freed) live = await this.ports.live();
      const waiting = new Map(made.preempt.map(each => [each.for, each.pause] as const));
      for (const each of made.assign) {
        if (tally.acted >= MAX_STARTS_PER_PASS) {
          tally.refused.push({
            task: each.card,
            why: `a pass starts at most ${MAX_STARTS_PER_PASS}: it waits for the next plan`,
          });
          continue;
        }
        await this.assign(each, report, live, waiting.get(each.card), tally);
      }
      // A pause nobody asks for any more (and whose stop never landed) is taken back: nothing is stopped.
      const preempted = new Set(made.preempt.map(each => each.pause));
      for (const id of new Set(report.marked ?? [])) await this.withdraw(id, preempted, tally);
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not finish: ${wordsOf(error)}`);
      tally.held ??= `the dispatch could not finish: ${wordsOf(error)}`;
    }
    return tally.report();
  }

  // ── stop: a task that failed ─────────────────────────────────────────────────────────────────────────────────────
  private async stopFailed(id: TaskId, live: ReadonlySet<string>, tally: Tally): Promise<void> {
    try {
      const task = await this.ports.task(id);
      if (task === undefined || !isWorkTask(task)) return;
      const ref = formatTaskRef({ id });
      if (isOrderedKind(task.work.kind)) {
        const order = await this.order(task, 'helper', 'stop', `${ref} failed: its deadline passed`, undefined, tally);
        if (order.kind === 'taken') tally.freed = true;
      }
      const holder = task.assignee;
      if (holder === null || !live.has(holder)) return;
      const lead = await this.ports.leadOf(task);
      // A lead's session is never stopped for one task of its topic: it is told, and the work is the lead's to set down.
      if (holder === lead) {
        await this.say(holder, leadFailedNote(task), `work-failed:${id}`);
        return;
      }
      await this.ports.ferrets.stop(holder, 'polite', `${ref} failed: its deadline passed`);
      tally.stopped.push({ task: id, ferret: holder });
      tally.freed = true;
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not stop the work of &${id}: ${wordsOf(error)}`);
      tally.refused.push({ task: id, why: `its work could not be stopped: ${wordsOf(error)}` });
    }
  }

  // ── pause: an emergency takes a slot ─────────────────────────────────────────────────────────────────────────────
  /**
   * ONE tick of the pause rule for one preempted task (level-triggered: it is asked again every tick while the plan preempts the task
   * and any of its work lives, and every order here is idempotent). The task's WHOLE work ends politely: its rounds stop at the end of
   * the round in progress and a run whose round ended is stopped (never kept held), and its helper is stopped politely at once, the mark
   * written first and once. A lead's session is never stopped: the lead is told, once.
   */
  private async pause(each: Preemption, live: ReadonlySet<string>, tally: Tally): Promise<void> {
    const id = each.pause;
    try {
      const task = await this.ports.task(id);
      if (task === undefined || !isWorkTask(task) || task.work.stage !== 'work') {
        tally.refused.push({ task: id, why: 'it is no longer a task at work, so there is nothing to pause' });
        return;
      }
      const why = `paused for the emergency ${formatTaskRef({ id: each.for })}`;
      const holder = await this.holderOf(task, live);
      // The rounds of a make or watch task are asked, never those of a task a live lead holds. The pause order is idempotent: its answer
      // says whether the round is still running (the emergency waits, the slot is not free yet) or has ended, and a run whose round has
      // ended is STOPPED here with the emergency named (the scheduler's own end), never kept held.
      let ended = false;
      let running = false;
      if (isOrderedKind(task.work.kind) && asksRounds(holder)) {
        const answer = await this.order(task, 'helper', 'pause', why, each.for, tally);
        if (answer.kind === 'taken' && answer.running) {
          tally.running.add(id);
          running = true;
        } else if (answer.kind === 'taken') {
          await this.order(task, 'helper', 'stop', `${why}: its round ended, so its run stops`, each.for, tally);
          ended = true;
        }
      }
      const decision = holderAction({ want: 'pause', holder, starts: task.work.starts ?? 0 });
      // Its holder is stopped politely as well, the same tick, and the pause mark says it goes on only when the plan gives it a slot.
      if (decision.action === 'pause-stop')
        return await this.stopHelper(task, task.assignee as string, each.for, why, tally);
      return await this.keepPaused(task, holder, ended || running, each.for, tally);
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not pause &${id}: ${wordsOf(error)}`);
      tally.refused.push({ task: id, why: `it could not be paused: ${wordsOf(error)}` });
    }
  }

  /** The state of the ferret that holds a task: the one fact `holderAction` reads (every rule about it lives there). */
  private async holderOf(task: WorkTask, live: ReadonlySet<string>): Promise<HolderState> {
    const ferret = task.assignee;
    if (ferret === null) return { state: 'none' };
    if (live.has(ferret)) return { state: 'live', lead: ferret === (await this.ports.leadOf(task)) };
    if (task.work.paused !== undefined) return { state: 'paused', refused: false };
    return { state: 'ended', end: await this.ports.ferrets.endOf(ferret) };
  }

  /** A pause that changes nothing to stop: a lead is only told, a run just stopped or ending has its slot free or coming, and nothing running is no pause. */
  private async keepPaused(
    task: WorkTask,
    holder: HolderState,
    ordered: boolean,
    emergency: TaskId,
    tally: Tally,
  ): Promise<void> {
    if (!asksRounds(holder)) {
      // The lead's session is never stopped: the lead is told to set the task down, and the emergency waits for it.
      await this.say(task.assignee as string, leadPauseNote(task, emergency), `work-pause:${task.id}:${emergency}`);
      tally.waiting.push({ task: task.id, for: emergency, why: 'waiting on lead' });
    } else if (ordered) tally.paused.push({ task: task.id, for: emergency });
    else if (task.work.paused === undefined)
      tally.refused.push({ task: task.id, why: 'no ferret of it is running, so there is nothing to pause' });
  }

  /**
   * Marks the task paused ONCE, THEN stops its helper politely (again every tick while it lives and the plan still preempts the task: a
   * daemon that died between the mark and the stop is finished by the next tick). A stop that fails takes back a mark THIS call wrote
   * (the ferret still runs); a mark already there stays, and the stop is tried again next tick.
   */
  private async stopHelper(
    task: WorkTask,
    holder: string,
    emergency: TaskId,
    why: string,
    tally: Tally,
  ): Promise<void> {
    const fresh = task.work.paused === undefined;
    if (fresh) {
      const now = this.ports.now();
      const marked = await this.write(task.id, current =>
        current.assignee !== holder || current.work.stage !== 'work'
          ? undefined
          : withEvent(
              { ...current, work: { ...current.work, paused: { at: now, for: emergency } } },
              { type: 'note', text: `${why}: its ferret stops politely and goes on when the plan gives it a slot` },
              { now, actor: SCHEDULER_ACTOR },
            ),
      );
      if (!marked) {
        tally.refused.push({ task: task.id, why: 'it changed hands before it could be paused' });
        return;
      }
    }
    try {
      await this.ports.ferrets.stop(holder, 'polite', `${why}: ${formatTaskRef({ id: task.id })}`);
    } catch (error) {
      if (fresh)
        await this.write(task.id, current =>
          current.work.paused === undefined ? undefined : { ...current, work: unpaused(current.work) },
        ).catch(() => false);
      throw error;
    }
    if (!fresh) return;
    tally.paused.push({ task: task.id, for: emergency });
    tally.freed = true;
  }

  /**
   * The plan no longer preempts a task that carries the pause mark: if its ferret is STILL LIVE (the polite stop never landed) the mark is
   * cleared and nothing is stopped; with nobody live, the task is an ordinary ready task and only `plan.assign` resumes it.
   */
  private async withdraw(id: TaskId, preempted: ReadonlySet<TaskId>, tally: Tally): Promise<void> {
    if (preempted.has(id)) return;
    try {
      const task = await this.ports.task(id);
      if (task === undefined || !isWorkTask(task) || task.work.paused === undefined || task.assignee === null) return;
      if (!(await this.ports.live()).has(task.assignee)) return;
      const ferret = task.assignee;
      const now = this.ports.now();
      await this.write(id, current =>
        current.assignee !== ferret || current.work.paused === undefined
          ? undefined
          : withEvent(
              { ...current, work: unpaused(current.work) },
              { type: 'note', text: 'the emergency it was paused for is over, and its ferret still runs: it goes on' },
              { now, actor: SCHEDULER_ACTOR },
            ),
      );
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not clear the pause of &${id}: ${wordsOf(error)}`);
      tally.refused.push({ task: id, why: `its pause could not be cleared: ${wordsOf(error)}` });
    }
  }

  // ── start: the plan's assignments ────────────────────────────────────────────────────────────────────────────────
  private async assign(
    each: Assignment,
    report: Dispatchable,
    live: ReadonlySet<string>,
    victim: TaskId | undefined,
    tally: Tally,
  ): Promise<void> {
    const id = each.card;
    try {
      const task = await this.ports.task(id);
      const refusal = this.ineligible(task, report);
      if (refusal !== undefined || task === undefined || !isWorkTask(task)) {
        tally.refused.push({ task: id, why: refusal ?? 'it is gone, or no longer a Work task' });
        return;
      }
      if (victim !== undefined && (await this.stillRuns(victim, tally))) {
        tally.refused.push({ task: id, why: `it waits for ${formatTaskRef({ id: victim })}, paused for it, to stop` });
        return;
      }
      if (each.to === 'lead') return await this.startLead(task, live, tally);
      // What becomes of the task's holder is ONE decision (a make or watch task nobody holds is asked of the one who runs its rounds).
      return await this.runHelper(task, live, tally);
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not start &${id}: ${wordsOf(error)}`);
      tally.refused.push({ task: id, why: `it could not be started: ${wordsOf(error)}` });
    }
  }

  /** The words for why a plan's assignment is not acted on from the row as it is NOW, else `undefined`. */
  private ineligible(task: Task | undefined, report: Dispatchable): string | undefined {
    if (task === undefined || !isWorkTask(task)) return 'it is gone, or no longer a Work task';
    if (task.dropped !== null) return 'it was dropped';
    if (task.work.stage !== 'work') return `it is at ${task.work.stage} now, not at work`;
    if (report.kept.includes(task.id)) return 'its spend limit cannot be read, so it stays stalled';
    const closed = report.closed.find(each => each.project === task.projectId);
    if (closed !== undefined) return `its project is left alone this pass (${closed.why})`;
    if (pastDeadline(task, InstantSchema.parse(this.ports.now())))
      return 'its deadline passed: the deadline sweep fails it';
    return undefined;
  }

  /** Whether a task an emergency paused still has work running (a stopped helper, or rounds that end only with their round). */
  private async stillRuns(victim: TaskId, tally: Tally): Promise<boolean> {
    // A taker took the pause and its round has not ended.
    if (tally.running.has(victim)) return true;
    const task = await this.ports.task(victim);
    if (task === undefined || !isWorkTask(task)) return false;
    if (task.assignee !== null && (await this.ports.live()).has(task.assignee)) return true;
    // Never "true" for the kind alone: only while a role of its rounds is live.
    return isOrderedKind(task.work.kind) && (await this.ports.roundsLive(victim));
  }

  /** What the plan's assignment of a task whose holder is a helper comes to: ONE decision (`holderAction`), executed here. */
  private async runHelper(task: WorkTask, live: ReadonlySet<string>, tally: Tally): Promise<void> {
    const holder = await this.holderOf(task, live);
    const decision = holderAction({ want: 'run', holder, starts: task.work.starts ?? 0 });
    await this.execute(task, decision, undefined, tally);
  }

  private async execute(
    task: WorkTask,
    decision: HolderDecision,
    refusal: string | undefined,
    tally: Tally,
  ): Promise<void> {
    switch (decision.action) {
      case 'keep':
      case 'pause-stop':
        return;
      case 'resume':
        return await this.resumePaused(task, tally);
      case 'hand-to-lead':
        return await this.handToLead(task, decision.why, refusal, tally);
      case 'replace':
        // A make or watch task nobody holds is asked of the one who runs its rounds or timer.
        if (isOrderedKind(task.work.kind) && task.assignee === null) return await this.startOrdered(task, tally);
        return await this.startHelper(task, refusal, tally);
    }
  }

  private async startHelper(task: WorkTask, refusal: string | undefined, tally: Tally): Promise<void> {
    const previous = task.assignee;
    const lead = await this.ports.leadOf(task);
    if (lead === undefined) {
      tally.refused.push({
        task: task.id,
        why: 'it has no topic lead, and a helper always has a parent: nothing starts on it',
      });
      return;
    }
    const folder = await this.ports.folderOf(task);
    if (folder === undefined) {
      tally.refused.push({
        task: task.id,
        why: 'it is not filed under a project folder on this machine, so there is nowhere to start a ferret',
      });
      return;
    }
    const started = await this.ports.ferrets.startHelper({
      folder,
      title: scheduledTitle(task),
      prompt: scheduledBrief(task, this.ports.bin),
      lead,
      key: startKeyOf(task),
    });
    if (!started.ok) {
      tally.refused.push({ task: task.id, why: `no ferret was started: ${started.error}` });
      return;
    }
    const ferret = started.value;
    if (ferret === previous) {
      // The key was already used by the very ferret that stopped: the next start takes a fresh key.
      await this.retireKey(task);
      tally.refused.push({
        task: task.id,
        why: `its start key named ${ferret}, which is stopped: a fresh key is used next`,
      });
      return;
    }
    const replaced =
      previous === null
        ? undefined
        : `${previous} ${refusal === undefined ? 'ended without anyone choosing it' : `could not be resumed (${refusal})`}; ${ferret} took the task`;
    if (!(await this.handOver(task, ferret, replaced))) {
      // A close that raced the start wins: the new ferret is stopped, and the task stays as the close left it. The key is spent
      // (a replay would hand back the stopped ferret), so the next start takes a fresh one.
      await this.ports.ferrets.stop(
        ferret,
        'now',
        `${formatTaskRef({ id: task.id })} changed while the ferret started on it`,
      );
      await this.retireKey(task);
      tally.refused.push({ task: task.id, why: 'it changed while the ferret started, so the ferret was stopped' });
      return;
    }
    await this.ports.focus(ferret, task).catch(error => {
      this.ports.diagnostics.warn(`could not focus ${ferret} on &${task.id}: ${wordsOf(error)}`);
    });
    tally.started.push({ task: task.id, ferret });
  }

  /**
   * A paused task goes on, only because the PLAN assigned it a slot (the plan counted every ferret the start launches). A make task's
   * rounds are asked FIRST, as an ordinary `start` (a fresh run reading the kept ledger), so nothing is paid for before the answer:
   *
   * - taken: the run is going, and the SAME helper is resumed, never a new one (a resume that is refused is decided once, below);
   * - `explicit`: the run was ended by someone's own stop (the lead, the owner, the Warden), so the scheduler never undoes it: the task
   *   is parked, handed back to its lead with the words, the mark cleared and nobody woken;
   * - refused for now (the rounds are still ending, the spend gate, a changed config): nothing is resumed and the mark stays; the lead is
   *   told once per reason and the next tick asks again while the plan still assigns the task;
   * - idle (no run to start, nothing running a watch): the helper is resumed alone, and starts rounds when it chooses.
   *
   * A resume that is REFUSED is decided here, once: the pause clears and the end's own rule applies (a chosen end goes to the lead, a
   * crash is replaced); the scheduler's own stop that could not be resumed goes to the lead saying so. A run this tick started is
   * stopped again then (a run with no holder is never kept). It is never left for the next tick to refuse again.
   */
  private async resumePaused(task: WorkTask, tally: Tally): Promise<void> {
    const ferret = task.assignee as string;
    let started = false;
    if (isOrderedKind(task.work.kind)) {
      const answer = await this.order(
        task,
        'helper',
        'start',
        `a slot is free for ${formatTaskRef({ id: task.id })}`,
        undefined,
        tally,
      );
      if (answer.kind === 'refused' && answer.explicit)
        return await this.handToLead(task, 'rounds-stopped', answer.why, tally);
      if (answer.kind === 'refused' && !answer.idle) {
        tally.refused.push({ task: task.id, why: answer.why });
        const lead = await this.ports.leadOf(task);
        if (lead !== undefined)
          await this.say(lead, restartRefusedNote(task, answer.why), `work-restart:${task.id}:${answer.why}`);
        return;
      }
      started = answer.kind === 'taken';
    }
    const resumed = await this.ports.ferrets.resume(ferret, resumeNote(task));
    if (!resumed.ok) {
      tally.refused.push({ task: task.id, why: `its paused ferret could not be resumed: ${resumed.error}` });
      if (started)
        await this.order(
          task,
          'helper',
          'stop',
          `its paused ferret could not be resumed (${resumed.error}), so its rounds stop`,
          undefined,
          tally,
        );
      const end = await this.ports.ferrets.endOf(ferret);
      // The task carries the pause mark: a stop that left no other cause is the scheduler's own pause, not a choice of the owner.
      const decision = holderAction({
        want: 'run',
        holder: { state: 'paused', refused: true, end: end === 'stopped' ? 'scheduler' : end },
        starts: task.work.starts ?? 0,
      });
      return await this.execute(task, decision, resumed.error, tally);
    }
    const now = this.ports.now();
    await this.write(task.id, current =>
      current.assignee !== ferret || current.work.paused === undefined
        ? undefined
        : withEvent(
            { ...current, work: unpaused(current.work) },
            { type: 'note', text: 'the plan gave it a slot: its paused ferret goes on' },
            { now, actor: SCHEDULER_ACTOR },
          ),
    );
    tally.resumed.push({ task: task.id, ferret });
  }

  /**
   * The task goes back to its lead, ONCE: it is PARKED through Part A's `moveTo` (returning to the stage it left, so no plan reads it
   * as one that waits for a slot), NOBODY holds it, its pause mark clears, and the lead is told why in one message. It has no run (a
   * run stopped at its holder's end, and a lead starts rounds when it chooses); nothing is started on it again until the lead moves it
   * back to `work` or assigns a helper.
   */
  private async handToLead(task: WorkTask, why: HandBack, refusal: string | undefined, tally: Tally): Promise<void> {
    const words = handBackWords(why, task.assignee, task.work.starts ?? 0, refusal);
    const now = this.ports.now();
    let refused: string | undefined;
    const handed = await this.write(task.id, current => {
      if (
        current.dropped !== null ||
        current.work.stage !== 'work' ||
        current.assignee !== task.assignee ||
        (current.work.starts ?? 0) !== (task.work.starts ?? 0)
      )
        return undefined;
      const write = handBackWrite(
        current,
        `${words}: it is handed back to its lead, nobody holds it and nothing starts on it`,
        now,
      );
      if (write.kind === 'write') return write.task;
      refused = write.kind === 'refused' ? write.why : undefined;
      return undefined;
    });
    if (!handed) {
      tally.refused.push({
        task: task.id,
        why:
          refused === undefined
            ? 'it changed before it could be handed back to its lead'
            : `it could not be handed back to its lead: ${refused}`,
      });
      return;
    }
    tally.handedBack.push({ task: task.id, why });
    const lead = await this.ports.leadOf(task);
    if (lead !== undefined)
      await this.say(lead, leadHandBackNote(task, words), `work-handed:${task.id}:${task.work.starts ?? 0}`);
  }

  /** A make or watch task: the one who runs rounds or a timer takes the start, named by the task's start key. */
  private async startOrdered(task: WorkTask, tally: Tally): Promise<void> {
    const answer = await this.order(
      task,
      'helper',
      'start',
      `the scheduler started ${formatTaskRef({ id: task.id })}`,
      undefined,
      tally,
    );
    if (answer.kind === 'refused') tally.refused.push({ task: task.id, why: answer.why });
  }

  /** A parent task goes to its topic's lead; a stopped lead is resumed first. The session is the lead's own, never started anew. */
  private async startLead(task: WorkTask, live: ReadonlySet<string>, tally: Tally): Promise<void> {
    const lead = await this.ports.leadOf(task);
    if (lead === undefined) {
      tally.refused.push({ task: task.id, why: 'it has no topic lead to hold it: nothing starts on it' });
      return;
    }
    const message = leadHandOver(task);
    if (!live.has(lead)) {
      const resumed = await this.ports.ferrets.resume(lead, message);
      if (!resumed.ok) {
        tally.refused.push({ task: task.id, why: `its lead ${lead} could not be resumed: ${resumed.error}` });
        return;
      }
      tally.resumed.push({ task: task.id, ferret: lead });
    } else if (task.assignee !== lead) await this.say(lead, message, `work-lead:${startKeyOf(task)}`);
    if (task.assignee === lead) return;
    if (!(await this.handOver(task, lead)))
      tally.refused.push({ task: task.id, why: 'it changed before the lead was given it' });
  }

  // ── writes and orders ────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * Gives the task to a ferret in one write, from the row as it is read THERE: still at work, not dropped, not past its deadline,
   * held as the plan read it and at the same start count. `false`: the row moved, and nothing was written.
   */
  private async handOver(task: WorkTask, ferret: string, replaced?: string): Promise<boolean> {
    const now = this.ports.now();
    const at = InstantSchema.parse(now);
    return await this.write(task.id, current => {
      if (
        current.dropped !== null ||
        current.work.stage !== 'work' ||
        current.assignee !== task.assignee ||
        (current.work.starts ?? 0) !== (task.work.starts ?? 0) ||
        pastDeadline(current, at)
      )
        return undefined;
      const rest = unpaused(current.work);
      const handed = withEvent(
        { ...current, assignee: ferret, work: { ...rest, starts: (rest.starts ?? 0) + 1 } },
        { type: 'assigned', from: current.assignee, to: ferret },
        { now, actor: SCHEDULER_ACTOR },
      );
      // One note for the lead when a helper that ended is replaced.
      return current.assignee === null || replaced === undefined
        ? handed
        : withEvent(handed, { type: 'note', text: replaced }, { now, actor: SCHEDULER_ACTOR });
    });
  }

  /** Spends the task's current start key: the next start is named by a fresh one (never replays into a stopped ferret). */
  private async retireKey(task: WorkTask): Promise<void> {
    await this.write(task.id, current =>
      current.work.stage !== 'work' || (current.work.starts ?? 0) !== (task.work.starts ?? 0)
        ? undefined
        : { ...current, work: { ...current.work, starts: (current.work.starts ?? 0) + 1 } },
    );
  }

  /** One Work task's write: `make` returns the new row, or `undefined` when the row moved (nothing is written). */
  private async write(id: TaskId, make: (current: WorkTask) => Task | undefined): Promise<boolean> {
    const changed: Task[] = [];
    const wrote = await this.ports.write<boolean>(id, async current => {
      if (current === undefined || !isWorkTask(current)) return { task: null, result: false };
      const next = make(current);
      if (next === undefined) return { task: null, result: false };
      const task = CardSchema.parse(next) as Task;
      changed.push(task);
      return { task, result: true };
    });
    if (changed.length > 0) this.ports.changed(changed);
    return wrote;
  }

  private async order(
    task: WorkTask,
    as: WorkOrder['as'],
    action: WorkOrder['action'],
    why: string,
    emergency: TaskId | undefined,
    tally: Tally,
  ): Promise<
    | { readonly kind: 'taken'; readonly running: boolean }
    | { readonly kind: 'none' }
    | { readonly kind: 'refused'; readonly why: string; readonly idle: boolean; readonly explicit: boolean }
  > {
    const takers = this.ports.takers();
    // Nobody runs rounds or timers yet: a stop or a pause has nothing to reach, and a start is told so.
    if (takers.length === 0)
      return action === 'start'
        ? {
            kind: 'refused',
            why: `no one runs ${task.work.kind} work on this machine yet, so it is not started`,
            idle: true,
            explicit: false,
          }
        : { kind: 'none' };
    const order: WorkOrder = {
      action,
      task: task.id,
      project: task.projectId,
      as,
      kind: task.work.kind,
      key: startKeyOf(task),
      ...(emergency === undefined ? {} : { for: emergency }),
      why,
    };
    const said: string[] = [];
    // Idle only when EVERY taker said there was nothing to do (an error or a refusal is never idle).
    let idle = true;
    let explicit = false;
    for (const taker of takers) {
      try {
        const answer = WorkOrderAnswerSchema.parse(await taker.dispatch(order));
        if (answer.taken) {
          tally.ordered.push({ task: task.id, action });
          return { kind: 'taken', running: answer.running === true };
        }
        said.push(answer.why);
        if (answer.idle !== true) idle = false;
        if (answer.explicit === true) explicit = true;
      } catch (error) {
        said.push(wordsOf(error));
        idle = false;
      }
    }
    return action === 'start'
      ? { kind: 'refused', why: `no taker took it: ${said.join('; ')}`, idle, explicit }
      : { kind: 'none' };
  }

  private async say(ferret: string, message: string, key: string): Promise<void> {
    try {
      await this.ports.told(ferret, message, key);
    } catch (error) {
      this.ports.diagnostics.warn(`could not tell ${ferret}: ${wordsOf(error)}`);
    }
  }
}
