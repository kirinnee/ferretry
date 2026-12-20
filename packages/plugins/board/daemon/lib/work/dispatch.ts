/**
 * DISPATCH (Work wiring E6): the board ACTS on a plan. `plan.assign` starts work, and a task the deadline sweep failed has its work
 * stopped. This is the one place the scheduler starts ferrets, so every start is bounded here:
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
 * - What becomes of the FERRET THAT HOLDS a task is ONE decision, `holderAction` (holder-action.ts), and this class only executes it:
 *   keep, replace or hand-to-lead. No other method here holds a rule about a holder, and none reads a run's state.
 * - An end somebody CHOSE (`signal done`, the owner's stop) is handed to the lead once, never replaced; a crash is replaced at most
 *   {@link MAX_REPLACEMENTS} times. The old ferret, if revived, is no longer the assignee.
 * - A make or watch task nobody holds is not started here: its rounds or timer are the lead's own, and the plan only counts them.
 * - At most {@link MAX_STARTS_PER_PASS} starts a pass: the rest wait for the next plan, which a start itself kicks.
 *
 * DECLARED GAP, EMERGENCY PREEMPTION (follow-up E6p): the owner's model line is "may pause (never kill) one lower running task". The plan the
 * board applies does NOT pause (`preemption: false`): nothing is paused, stopped or resumed for an emergency, and an emergency waits for a
 * free slot like any task of its rank. Pausing a
 * make task is two halves (the board's helper, Loops' rounds) that are never one write, so it ships as its own change with ONE durable
 * pause record per task.
 *
 * What one pass did is a {@link DispatchReport}: `freed` says a ferret was stopped (a failed task's), so the job plans again IN THE
 * SAME TICK.
 */
import { InstantSchema, type Result } from '@ferretry/std';
import {
  CardSchema,
  type Task,
  type TaskId,
  type WorkDispatchTaker,
  type WorkOrder,
  WorkOrderAnswerSchema,
  formatTaskRef,
} from '../../../contract/index.ts';
import type { BoardDiagnostics, BoardWrite, WriteGuard } from '../board/index.ts';
import { withEvent } from '../board/task-actions.ts';
import { pastDeadline } from './deadline.ts';
import { SCHEDULER_ACTOR, handBackWrite } from './plan-writes.ts';
import type { Assignment, Plan } from './scheduler.ts';
import {
  type HandBack,
  type HolderDecision,
  type HolderEnd,
  type HolderState,
  holderAction,
  isOrderedKind,
} from './holder-action.ts';
import {
  handBackWords,
  isTerminalStart,
  leadFailedNote,
  leadHandBackNote,
  leadHandOver,
  scheduledBrief,
  scheduledTitle,
  startKeyOf,
  unitNextStep,
} from './start-scheduled.ts';
import { ACT_REVISION, ActGate, sameDispatchTask, type WorkSnapshot } from './act-gate.ts';
import { busyFerretsOf } from './unit-steps.ts';
import { startAuthorityRefusal } from './start-authority.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';

/** The most ferrets one dispatch pass starts or resumes: a plan that fits is never this large, so a bug cannot spawn a crowd. */
export const MAX_STARTS_PER_PASS = 8;

/** What a dispatch pass reads of a planning pass: only a tick's report, never a preview's. */
export interface Dispatchable {
  readonly plan: Plan | null;
  readonly [ACT_REVISION]?: number;
  readonly problem?: string | undefined;
  readonly spendUnread?: true | undefined;
  readonly kept: readonly TaskId[];
  /** The dispatch mode the plan was made under (the planner reads the config ONCE for both). Absent: on. */
  readonly dispatchMode?: 'off' | 'on' | undefined;
  /** Leaf tasks at work a live helper holds: a hand-over message sent to it is followed to its fate (E6h item 7). Absent: none. */
  readonly delivering?: readonly TaskId[] | undefined;
  /** A ready step and the idle agent of its unit that takes it (W1). Absent: none. */
  readonly continues?: readonly { readonly task: TaskId; readonly ferret: string }[] | undefined;
  readonly closed: readonly { readonly project: string; readonly why: string }[];
}

/** What became of one hand-over message, as FERRETS' own send ledger says it: `gone` is a helper that cannot be reached for good (or whose retries ran out). */
export type DeliveryFate = 'delivered' | 'pending' | 'failed' | 'gone';

/** How a unit's next step reaches its agent: ONE durable send straight to that helper, never to its lead, followed to its fate (E6h item 7). */
export interface HandOverDelivery {
  /** Sends `message` as the one durable send `key` (the same key twice is one message). */
  readonly send: (ferret: string, message: string, key: string) => Promise<DeliveryFate>;
  /** The fate of an earlier send of `key`; `none` when none was made. */
  readonly fateOf: (ferret: string, key: string) => Promise<DeliveryFate | 'none'>;
  /** Retries a failed send of `key` once more: backed off and bounded by the adapter. */
  readonly retry: (
    ferret: string,
    key: string,
    intent?: {
      readonly message: string;
      readonly act: <T>(effect: () => Promise<T>) => Promise<T | undefined>;
    },
  ) => Promise<DeliveryFate>;
}

export interface DispatchPorts {
  readonly now: () => string;
  /** Whether dispatch is switched on (`work.dispatch` in board.yaml), read afresh each tick. Off: nothing is started, stopped or ordered. */
  readonly enabled: () => boolean;
  /** One task, read afresh (a point read: its spec text included). */
  readonly task: (id: TaskId) => Promise<Task | undefined>;
  readonly snapshot: (task: TaskId) => Promise<WorkSnapshot>;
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
     * Why a ferret that is no longer live ended: its own `signal done` or a stop (CHOSEN), or a crash (nobody's choice).
     */
    readonly endOf: (ferret: string) => Promise<HolderEnd>;
    /** Whether Ferrets' lineage proves a ferret is a HELPER (it has a parent). Anything else is never stopped for one task. */
    readonly isHelper: (ferret: string) => Promise<boolean>;
    readonly stop: (ferret: string, how: 'polite' | 'now', reason: string) => Promise<void>;
  };
  /** The hand-over of a unit's next step to its agent. Absent: the plain `told` (best effort). */
  readonly delivery?: HandOverDelivery;
  /** Says something to a ferret (best effort: never the truth, never a start). */
  readonly told: (ferret: string, message: string, key: string) => Promise<void>;
  /** Makes the ferret's focus the task. */
  readonly focus: (ferret: string, task: Task) => Promise<void>;
  /** One task's read-decide-write, inside that task's serial section. */
  readonly write: <T>(
    id: TaskId,
    decide: (current: Task | undefined) => Promise<BoardWrite<T>>,
    guard?: WriteGuard,
  ) => Promise<T>;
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
  /** The next step of a unit handed to the unit's own idle agent (W1): no new ferret. */
  readonly continued: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** A stopped lead that was resumed. */
  readonly resumed: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** Orders a taker took (the work of a make or watch task, or a pause or stop of it). */
  readonly ordered: readonly { readonly task: TaskId; readonly action: WorkOrder['action'] }[];
  readonly stopped: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** A task whose helper ended on its own choice or failed too often: it went back to its lead ONCE, and nothing starts on it. */
  readonly handedBack: readonly { readonly task: TaskId; readonly why: HandBack }[];
  readonly refused: readonly { readonly task: TaskId; readonly why: string }[];
  /** A ferret was stopped (a failed task's): the slot it held frees, so the plan is made again in the same tick. */
  readonly freed: boolean;
}

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** What a tick says when the plan was made under another mode than the one now in force (the switch moved during the tick). */
const PLANNED_OFF = 'the plan was made while dispatch was off: it is planned again next tick';

/** What a tick says when the switch is off (the one line it logs, and the report's `held`). */
const DISPATCH_OFF = 'dispatch off';

/** One line for the daemon's log: `dispatch off` while the switch is off, else what a pass started, resumed or stopped (`undefined` when it did none of them). */
export const dispatchLine = (report: DispatchReport | undefined): string | undefined =>
  report?.held === DISPATCH_OFF
    ? DISPATCH_OFF
    : report === undefined ||
        report.started.length + report.continued.length + report.resumed.length + report.stopped.length === 0
      ? undefined
      : `the work dispatch: started ${String(report.started.length)}, continued ${String(report.continued.length)}, resumed ${String(report.resumed.length)}, stopped ${String(report.stopped.length)}`;

/** The one place a pass collects what it did. */
class Tally {
  gate!: ActGate;
  held: string | undefined;
  readonly started: { task: TaskId; ferret: string }[] = [];
  readonly continued: { task: TaskId; ferret: string }[] = [];
  readonly resumed: { task: TaskId; ferret: string }[] = [];
  readonly ordered: { task: TaskId; action: WorkOrder['action'] }[] = [];
  readonly stopped: { task: TaskId; ferret: string }[] = [];
  readonly handedBack: { task: TaskId; why: HandBack }[] = [];
  readonly refused: { task: TaskId; why: string }[] = [];
  freed = false;

  get acted(): number {
    return this.started.length + this.resumed.length + this.continued.length;
  }

  report(): DispatchReport {
    return {
      ...(this.held === undefined ? {} : { held: this.held }),
      started: this.started,
      continued: this.continued,
      resumed: this.resumed,
      ordered: this.ordered,
      stopped: this.stopped,
      handedBack: this.handedBack,
      refused: this.refused,
      freed: this.freed,
    };
  }
}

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
    tally.gate = new ActGate(this.ports, report[ACT_REVISION], (task, why) => {
      if (why.startsWith('dispatch off')) tally.held ??= DISPATCH_OFF;
      tally.refused.push({ task, why });
    });
    if (!this.ports.enabled()) {
      // The switch is off: the plan and the deadline sweep ran as they always did, and nothing here acts on either.
      tally.held = DISPATCH_OFF;
      return tally.report();
    }
    // A plan is applied only under the mode it was made in: a switch that moved during the tick plans again next tick (E6h, r9 1).
    if (report.dispatchMode === 'off') {
      tally.held = PLANNED_OFF;
      return tally.report();
    }
    try {
      const live = await this.ports.live();
      for (const id of new Set(failed)) await this.stopFailed(id, live, tally);
      for (const id of new Set(report.delivering ?? [])) await this.followDelivery(id, live, tally);
      const startable = startablePlan(report);
      if ('held' in startable) {
        tally.held = startable.held;
        return tally.report();
      }
      if (report[ACT_REVISION] === undefined) {
        tally.held = 'the plan has no guarded revision: it is planned again next tick';
        return tally.report();
      }
      const made = startable.plan;
      // A unit's next step goes to the unit's own idle agent first: it adds no ferret, so it never waits on a place.
      for (const each of report.continues ?? []) {
        await this.continueUnit(each, report, live, tally);
      }
      for (const each of made.assign) {
        if (tally.acted >= MAX_STARTS_PER_PASS) {
          tally.refused.push({
            task: each.card,
            why: `a pass starts at most ${MAX_STARTS_PER_PASS}: it waits for the next plan`,
          });
          continue;
        }
        await this.assign(each, report, live, tally);
      }
      // A start the dispatcher was refused leaves its place free: the same tick plans again (without that task) and the next startable one goes.
      const assigned = new Set([
        ...made.assign.map(each => each.card),
        ...(report.continues ?? []).map(each => each.task),
      ]);
      if (tally.refused.some(each => assigned.has(each.task))) tally.freed = true;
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
      if (task === undefined || !isWorkTask(task) || task.work.stage !== 'failed') return;
      const ref = formatTaskRef({ id });
      if (isOrderedKind(task.work.kind)) {
        if (await this.stopOrder(task, `${ref} failed: its deadline passed`, tally)) tally.freed = true;
      }
      const holder = task.assignee;
      if (holder === null || !live.has(holder)) return;
      // A session is stopped ONLY when Ferrets' lineage proves it is a helper (it has a parent) and it is not the topic's own lead. A lead,
      // or a holder nothing can classify, is never stopped for one task: it is told, and the work is its own to set down.
      const lead = await this.ports.leadOf(task);
      if (holder === lead || !(await this.ports.ferrets.isHelper(holder))) {
        await tally.gate.act(task, () => this.say(holder, leadFailedNote(task), `work-failed:${id}`));
        return;
      }
      if (
        (await tally.gate.act(task, async () => {
          await this.ports.ferrets.stop(holder, 'polite', `${ref} failed: its deadline passed`);
          return true;
        })) !== true
      )
        return;
      tally.stopped.push({ task: id, ferret: holder });
      tally.freed = true;
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not stop the work of &${id}: ${wordsOf(error)}`);
      tally.refused.push({ task: id, why: `its work could not be stopped: ${wordsOf(error)}` });
    }
  }

  /** A ready step of a unit goes to the unit's own idle agent (W1): one write, one word to it, and no new ferret. */
  private async continueUnit(
    each: { readonly task: TaskId; readonly ferret: string },
    report: Dispatchable,
    live: ReadonlySet<string>,
    tally: Tally,
  ): Promise<void> {
    try {
      const task = await this.ports.task(each.task);
      const refusal = this.ineligible(task, report);
      if (refusal !== undefined || task === undefined || !isWorkTask(task)) {
        tally.refused.push({ task: each.task, why: refusal ?? 'it is gone, or no longer a Work task' });
        return;
      }
      // What becomes of the step's CURRENT holder is the same ONE decision as for any start (E6h, W1 r1 3): a chosen end (its own `signal done`, the
      // owner's stop) or an exhausted replacement cap goes to the lead, never to a new ferret; only a replacement the rule allows is handed over.
      const decision = holderAction({
        holder: await this.holderOf(task, live),
        starts: task.work.launches ?? task.work.starts ?? 0,
      });
      if (decision.action === 'keep') return;
      if (decision.action === 'hand-to-lead') return await this.handToLead(task, decision.why, tally);
      if (
        !live.has(each.ferret) ||
        each.ferret === (await this.ports.leadOf(task)) ||
        !(await this.ports.ferrets.isHelper(each.ferret))
      ) {
        tally.refused.push({
          task: each.task,
          why: `its unit's agent ${each.ferret} is no live helper: nothing starts on it`,
        });
        return;
      }
      // The assignment stores the stable delivery identity and pending intent BEFORE any send or starts change.
      const key = `work-next:${startKeyOf(task)}`;
      const intent = {
        key,
        ferret: each.ferret,
        message: unitNextStep(task),
        retries: 0,
        attemptedAt: this.ports.now(),
      };
      const handed = await this.handOver(task, each.ferret, tally, undefined, intent);
      if (!handed) {
        tally.refused.push({ task: each.task, why: 'it changed before its unit’s agent was given it' });
        return;
      }
      const fate = await tally.gate.act(handed, () => this.deliverNext(each.ferret, handed, key));
      if (fate === 'gone') {
        await this.releaseDelivery(handed, tally);
        tally.freed = true;
        return;
      }
      await tally.gate.act(handed, () =>
        this.ports.focus(each.ferret, handed).catch(error => {
          this.ports.diagnostics.warn(`could not focus ${each.ferret} on &${task.id}: ${wordsOf(error)}`);
        }),
      );
      tally.continued.push({ task: task.id, ferret: each.ferret });
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not continue &${each.task}: ${wordsOf(error)}`);
      tally.refused.push({ task: each.task, why: `it could not be continued: ${wordsOf(error)}` });
    }
  }

  /** Sends the next-step message to the unit's agent: through the durable delivery when it is wired, else the plain told. */
  private async deliverNext(ferret: string, task: WorkTask, key: string): Promise<DeliveryFate> {
    const delivery = this.ports.delivery;
    if (delivery === undefined) {
      await this.say(ferret, unitNextStep(task), key);
      return 'pending';
    }
    try {
      return await delivery.send(ferret, unitNextStep(task), key);
    } catch (error) {
      this.ports.diagnostics.warn(`could not hand &${task.id} over to ${ferret}: ${wordsOf(error)}`);
      return 'failed';
    }
  }

  /**
   * Follow the assignment's durable delivery identity. Failed or missing Mailbox records are retried with persisted backoff;
   * pending and delivered records are left alone. Exhaustion releases the unreachable carrier and plans a new helper.
   */
  private async followDelivery(id: TaskId, live: ReadonlySet<string>, tally: Tally): Promise<void> {
    const delivery = this.ports.delivery;
    if (delivery === undefined) return;
    try {
      const task = await this.ports.task(id);
      if (task === undefined || !isWorkTask(task) || task.assignee === null || !live.has(task.assignee)) return;
      const intent = task.work.delivery;
      if (intent === undefined || intent.ferret !== task.assignee) return;
      const fate = await delivery.fateOf(task.assignee, intent.key);
      if (fate !== 'failed' && fate !== 'none') return;
      if (intent.retries >= 4) return await this.releaseDelivery(task, tally);
      if (Date.parse(this.ports.now()) < Date.parse(intent.attemptedAt) + 60_000 * 2 ** intent.retries) return;
      // Persist the attempt before invoking the sender, including an attempt made while Conversation is off.
      const next = {
        ...task,
        work: {
          ...task.work,
          delivery: {
            ...intent,
            retries: intent.retries + 1,
            attemptedAt: this.ports.now(),
          },
        },
      };
      if (!(await this.write(task, () => next, tally))) return;
      const result = await tally.gate.act(next, () =>
        delivery.retry(intent.ferret, intent.key, {
          message: intent.message,
          // retry() awaits Mailbox's record; the SAME gate runs immediately before its actual retrySend/send.
          act: async effect => await tally.gate.act(next, effect),
        }),
      );
      if (result === 'gone') await this.releaseDelivery(next, tally);
    } catch (error) {
      this.ports.diagnostics.warn(`could not follow the hand-over of &${id}: ${wordsOf(error)}`);
    }
  }

  /** An unreachable carrier is released durably; the next plan starts a helper through the ordinary replacement rule. */
  private async releaseDelivery(task: WorkTask, tally: Tally): Promise<void> {
    const carrier = task.assignee;
    if (
      carrier !== null &&
      carrier !== (await this.ports.leadOf(task)) &&
      (await this.ports.ferrets.isHelper(carrier))
    ) {
      // An unreachable idle carrier must release its slot too, or a one-slot unit could never start the replacement.
      const stopped = await tally.gate.act(task, async snapshot => {
        const busy = busyFerretsOf(
          snapshot.tasks.filter(each => each.id !== task.id),
          (snapshot.roles ?? []).filter(each => each.task !== task.id),
          snapshot.live ?? new Set(),
        );
        if (busy.has(carrier)) return false;
        await this.ports.ferrets.stop(carrier, 'polite', 'the unit hand-over could not be delivered after retries');
        return true;
      });
      if (stopped === undefined) return;
      if (stopped) tally.stopped.push({ task: task.id, ferret: carrier });
    }
    if (
      await this.write(
        task,
        current => {
          return {
            ...current,
            assignee: null,
            work: {
              ...current.work,
              delivery: current.work.delivery === undefined ? undefined : { ...current.work.delivery, abandoned: true },
            },
          };
        },
        tally,
      )
    ) {
      tally.freed = true;
      this.ports.diagnostics.warn(
        `the hand-over of &${task.id} could not be delivered after retries: a new helper is planned`,
      );
    }
  }

  /** The state of the ferret that holds a task: the one fact `holderAction` reads (every rule about it lives there). */
  private async holderOf(task: WorkTask, live: ReadonlySet<string>): Promise<HolderState> {
    const ferret = task.assignee;
    if (ferret === null) return { state: 'none' };
    if (live.has(ferret)) return { state: 'live', lead: ferret === (await this.ports.leadOf(task)) };
    return { state: 'ended', end: await this.ports.ferrets.endOf(ferret) };
  }

  // ── start: the plan's assignments ────────────────────────────────────────────────────────────────────────────────
  private async assign(each: Assignment, report: Dispatchable, live: ReadonlySet<string>, tally: Tally): Promise<void> {
    const id = each.card;
    try {
      const task = await this.ports.task(id);
      const refusal = this.ineligible(task, report);
      if (refusal !== undefined || task === undefined || !isWorkTask(task)) {
        tally.refused.push({ task: id, why: refusal ?? 'it is gone, or no longer a Work task' });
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
    const unauthorized = startAuthorityRefusal(task);
    if (unauthorized !== undefined) return unauthorized;
    const closed = report.closed.find(each => each.project === task.projectId);
    if (closed !== undefined) return `its project is left alone this pass (${closed.why})`;
    if (pastDeadline(task, InstantSchema.parse(this.ports.now())))
      return 'its deadline passed: the deadline sweep fails it';
    return undefined;
  }

  /** What the plan's assignment of a task whose holder is a helper comes to: ONE decision (`holderAction`), executed here. */
  private async runHelper(task: WorkTask, live: ReadonlySet<string>, tally: Tally): Promise<void> {
    const holder = await this.holderOf(task, live);
    const decision = holderAction({ holder, starts: task.work.launches ?? task.work.starts ?? 0 });
    await this.execute(task, decision, tally);
  }

  private async execute(task: WorkTask, decision: HolderDecision, tally: Tally): Promise<void> {
    switch (decision.action) {
      case 'keep':
        return;
      case 'hand-to-lead':
        return await this.handToLead(task, decision.why, tally);
      case 'replace':
        // A make or watch task nobody holds is not started here: its rounds or timer are the lead's own.
        if (isOrderedKind(task.work.kind) && task.assignee === null) return;
        return await this.startHelper(task, tally);
    }
  }

  private async startHelper(task: WorkTask, tally: Tally): Promise<void> {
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
    const started = await tally.gate.act(
      task,
      () =>
        this.ports.ferrets.startHelper({
          folder,
          title: scheduledTitle(task),
          prompt: scheduledBrief(task, this.ports.bin),
          lead,
          key: startKeyOf(task),
        }),
      undefined,
      true,
    );
    if (started === undefined) return;
    if (!started.ok) {
      // A start key Ferrets will never run again is spent: the next start takes a fresh one, so one dead key never blocks the task for ever (E6h, r8 4).
      if (isTerminalStart(started.error)) await this.retireKey(task, tally);
      tally.refused.push({ task: task.id, why: `no ferret was started: ${started.error}` });
      return;
    }
    const ferret = started.value;
    if (ferret === previous) {
      // The key was already used by the very ferret that stopped: the next start takes a fresh key.
      await this.retireKey(task, tally);
      tally.refused.push({
        task: task.id,
        why: `its start key named ${ferret}, which is stopped: a fresh key is used next`,
      });
      return;
    }
    const replaced =
      previous === null ? undefined : `${previous} ended without anyone choosing it; ${ferret} took the task`;
    const handed = await this.handOver(task, ferret, tally, replaced, undefined, true);
    if (!handed) {
      // A close that raced the start wins: the new ferret is stopped, and the task stays as the close left it. The key is spent
      // (a replay would hand back the stopped ferret), so the next start takes a fresh one.
      const current = await this.ports.task(task.id);
      if (current !== undefined)
        await tally.gate.act(current, async () => {
          await this.ports.ferrets.stop(
            ferret,
            'now',
            `${formatTaskRef({ id: task.id })} changed while the ferret started on it`,
          );
        });
      await this.retireKey(task, tally);
      tally.refused.push({ task: task.id, why: 'it changed while the ferret started, so the ferret was stopped' });
      return;
    }
    await tally.gate.act(handed, () =>
      this.ports.focus(ferret, handed).catch(error => {
        this.ports.diagnostics.warn(`could not focus ${ferret} on &${task.id}: ${wordsOf(error)}`);
      }),
    );
    tally.started.push({ task: task.id, ferret });
  }

  private async handToLead(task: WorkTask, why: HandBack, tally: Tally): Promise<void> {
    const words = handBackWords(why, task.assignee, task.work.launches ?? task.work.starts ?? 0);
    const now = this.ports.now();
    let refused: string | undefined;
    const handed = await this.write(
      task,
      current => {
        const write = handBackWrite(
          current,
          `${words}: it is handed back to its lead, nobody holds it and nothing starts on it`,
          now,
        );
        if (write.kind === 'write') return write.task;
        refused = write.kind === 'refused' ? write.why : undefined;
        return undefined;
      },
      tally,
    );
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
    const current = await this.ports.task(task.id);
    if (lead !== undefined && current !== undefined)
      await tally.gate.act(current, () =>
        this.say(lead, leadHandBackNote(task, words), `work-handed:${task.id}:${task.work.starts ?? 0}`),
      );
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
      const resumed = await tally.gate.act(task, () => this.ports.ferrets.resume(lead, message));
      if (resumed === undefined) return;
      if (!resumed.ok) {
        tally.refused.push({ task: task.id, why: `its lead ${lead} could not be resumed: ${resumed.error}` });
        return;
      }
      tally.resumed.push({ task: task.id, ferret: lead });
    } else if (task.assignee !== lead)
      await tally.gate.act(task, () => this.say(lead, message, `work-lead:${startKeyOf(task)}`));
    if (task.assignee === lead) return;
    if (!(await this.handOver(task, lead, tally)))
      tally.refused.push({ task: task.id, why: 'it changed before the lead was given it' });
  }

  // ── writes and orders ────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * Gives the task to a ferret in one write, from the row as it is read THERE: still at work, not dropped, not past its deadline,
   * held as the plan read it and at the same start count. `false`: the row moved, and nothing was written.
   */
  private async handOver(
    task: WorkTask,
    ferret: string,
    tally: Tally,
    replaced?: string,
    delivery?: NonNullable<WorkTask['work']['delivery']>,
    launched = false,
  ): Promise<WorkTask | undefined> {
    const now = this.ports.now();
    let result: WorkTask | undefined;
    const wrote = await this.write(
      task,
      current => {
        const handed = withEvent(
          {
            ...current,
            assignee: ferret,
            work: {
              ...current.work,
              starts: (current.work.starts ?? 0) + 1,
              startGeneration: (current.work.startGeneration ?? current.work.starts ?? 0) + 1,
              launches: (current.work.launches ?? current.work.starts ?? 0) + (launched ? 1 : 0),
              delivery,
            },
          },
          { type: 'assigned', from: current.assignee, to: ferret },
          { now, actor: SCHEDULER_ACTOR },
        );
        // One note for the lead when a helper that ended is replaced.
        result = (
          current.assignee === null || replaced === undefined
            ? handed
            : withEvent(handed, { type: 'note', text: replaced }, { now, actor: SCHEDULER_ACTOR })
        ) as WorkTask;
        return result;
      },
      tally,
      delivery?.ferret,
      true,
    );
    return wrote ? result : undefined;
  }

  /** Spends the task's current start key: the next start is named by a fresh one (never replays into a stopped ferret). */
  private async retireKey(task: WorkTask, tally: Tally): Promise<void> {
    await this.write(
      task,
      current => ({
        ...current,
        work: { ...current.work, startGeneration: (current.work.startGeneration ?? current.work.starts ?? 0) + 1 },
      }),
      tally,
    );
  }

  /** One Work task's write: `make` returns the new row, or `undefined` when the row moved (nothing is written). */
  private async write(
    expected: WorkTask,
    make: (current: WorkTask) => Task | undefined,
    tally: Tally,
    carrier?: string,
    starting = false,
  ): Promise<boolean> {
    const changed: Task[] = [];
    const wrote = await tally.gate.act(
      expected,
      () =>
        this.ports.write<boolean>(
          expected.id,
          async current => {
            if (current === undefined || !isWorkTask(current) || !sameDispatchTask(current, expected))
              return { task: null, result: false };
            const next = make(current);
            if (next === undefined) return { task: null, result: false };
            const task = CardSchema.parse(next) as Task;
            changed.push(task);
            return { task, result: true };
          },
          tally.gate.guard,
        ),
      carrier,
      starting,
    );
    if (wrote === true && changed.length > 0) this.ports.changed(changed);
    return wrote === true;
  }

  /** Asks whoever runs the task's rounds or timer to stop its work (a failed task's). `true`: a taker took it; nobody to ask is not an error. */
  private async stopOrder(task: WorkTask, why: string, tally: Tally): Promise<boolean> {
    const order: WorkOrder = {
      action: 'stop',
      task: task.id,
      project: task.projectId,
      as: 'helper',
      kind: task.work.kind,
      key: startKeyOf(task),
      why,
    };
    for (const taker of this.ports.takers()) {
      try {
        const answer = await tally.gate.act(task, () => taker.dispatch(order));
        if (answer === undefined) return false;
        if (WorkOrderAnswerSchema.parse(answer).taken) {
          tally.ordered.push({ task: task.id, action: 'stop' });
          return true;
        }
      } catch (error) {
        this.ports.diagnostics.warn(`a taker could not stop the work of &${task.id}: ${wordsOf(error)}`);
      }
    }
    return false;
  }

  private async say(ferret: string, message: string, key: string): Promise<void> {
    try {
      await this.ports.told(ferret, message, key);
    } catch (error) {
      this.ports.diagnostics.warn(`could not tell ${ferret}: ${wordsOf(error)}`);
    }
  }
}
