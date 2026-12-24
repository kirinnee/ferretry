/**
 * THE RECONCILER (Work dispatch E6h-v2): the one place the board ACTS on what the planner decided. It replaces the imperative executor
 * (`dispatch.ts`) and its act gate. It holds no rule of its own.
 *
 * Every tick it reads the OPEN INTENTS from the store (the planner committed each one in its revision-guarded write, the deadline sweep wrote a
 * failed task's stop in the same write that failed it), and for each one it reads FRESH FACTS (the task row, the roster, the Ferrets reservation of the
 * intent's key, the Mailbox ledger, the taker) and executes ONE step of the pure {@link nextStep}: launch, commit, send, retry, resume, stop, order,
 * undo, or close with an outcome. It repeats (at most {@link STEP_LIMIT} steps an intent a tick) until the intent waits or ends. Retry, undo
 * and give-up are all that one function, so undo is never "gated away": it is the only step allowed while the switch is off.
 *
 * - NO EFFECT WITHOUT ITS INTENT. A start, a send, a retry, a resume, a stop and an order are all made from an intent read out of the store, under
 *   the intent's key. A crash at any point is a fresh reconciler built from the store alone: the same key is the same ferret and the same
 *   message, so a replay is the same effect.
 * - THE ORPHAN SWEEP is the backstop for "no ferret the scheduler launched lives unless an intent or an assignee names it". It reads the board
 *   plugin's own start reservations (`work:` request ids: a request id is a namespace per plugin principal, `by: 'board'` is the board's alone, and
 *   only {@link startKeyOf} spells the prefix, so a ferret a person or a lead started can never carry it) and stops a live one nothing names.
 *   It is the only thing besides an intent's own undo that runs while the switch is off.
 * - A REFUSAL IS A FACT, written once as the closed intent's outcome and read by the planner as a wait that takes no place.
 */
import { InstantSchema } from '@ferretry/std';
import {
  CardSchema,
  type Task,
  type TaskId,
  type WorkConfig,
  type WorkDispatchTaker,
  type WorkIntent,
  type WorkIntentOutcome,
  type WorkOrder,
  WorkOrderAnswerSchema,
  formatTaskRef,
  openNonCardBlocks,
} from '../../../contract/index.ts';
import type { BoardDiagnostics, BoardWrite } from '../board/index.ts';
import { withEvent } from '../board/task-actions.ts';
import { pastDeadline } from './deadline.ts';
import { type HolderEnd, holderAction, isOrderedKind } from './holder-action.ts';
import {
  type Blocker,
  type Delivery,
  type Facts,
  type HandOver,
  type KeyedFerret,
  type Step,
  START_KEY_PREFIX,
  backoffMs,
  MAX_ATTEMPTS,
  configDigestOf,
  isOpen,
  nextStep,
} from './intent.ts';
import { SCHEDULER_ACTOR } from './plan-writes.ts';
import type { RoundsOrders } from './rounds-orders.ts';
import { scheduledBrief, scheduledTitle, leadFailedNote, leadHandOver, unitNextStep } from './start-scheduled.ts';
import { startAuthorityRefusal } from './start-authority.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';

/** The most steps one intent takes in one tick (a start is launch → commit): a bug cannot spin. */
const STEP_LIMIT = 4;

/** The most launched helpers one task's record keeps (the record only matters while a ferret lives). */
const MAX_HELPERS = 16;

/** The most orphans one pass stops: a plan that fits never leaves this many, so a bug cannot stop a crowd. */
const MAX_ORPHANS_PER_PASS = 8;

/** The steps that may run with the switch off: they only take back what the scheduler already did (or do nothing). */
const UNGATED: ReadonlySet<Step['step']> = new Set(['wait', 'undo', 'cancel']);

/** What {@link ReconcilerPorts.carrier} saw. */
type CarrierView =
  | { readonly kind: 'idle'; readonly task: Task | undefined }
  | { readonly kind: 'busy' }
  | { readonly kind: 'churn' };

/** What the Ferrets reservation of a key says (a slice of Ferrets' `reservationOf`). */
interface KeyHeld {
  readonly requestId: string;
  readonly ferret: string;
  readonly state: 'reserved' | 'launched' | 'gone' | 'failed';
}

export interface ReconcilerPorts {
  readonly now: () => string;
  /** Whether dispatch is switched on (`work.dispatch` in board.yaml), read afresh at every decision. */
  readonly enabled: () => boolean;
  /** The work config in force now: its digest is what an intent was decided against. */
  readonly work: () => WorkConfig;
  /** Every Work task that holds an OPEN intent or a record of a helper the scheduler launched, dropped and archived ones included. */
  readonly intents: () => Promise<readonly Task[]>;
  /** One task, read afresh. */
  readonly task: (id: TaskId) => Promise<Task | undefined>;
  /** The ferrets that are not stopped. */
  readonly live: () => Promise<ReadonlySet<string>>;
  /** The lead of the topic a task belongs to, or `undefined` when it has none. */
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
    }) => Promise<{ readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string }>;
    readonly resume: (
      ferret: string,
      message: string,
    ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }>;
    /** Why a ferret that is no longer live ended. */
    readonly endOf: (ferret: string) => Promise<HolderEnd>;
    /** Whether Ferrets' lineage proves a ferret is a HELPER (it has a parent). Anything else is never stopped for one task. */
    readonly isHelper: (ferret: string) => Promise<boolean>;
    readonly stop: (ferret: string, how: 'polite' | 'now', reason: string) => Promise<void>;
    /** READ-ONLY: what a start key holds; rejects when the reservations cannot be read. */
    readonly reservationOf: (key: string) => Promise<KeyHeld | undefined>;
    /** READ-ONLY: every start key of the board that starts with `prefix`. */
    readonly reservationsWith: (prefix: string) => Promise<readonly KeyHeld[]>;
  };
  /** Carries out the orders to start rounds (`rounds-orders.ts`). Absent: none is ever carried out. */
  readonly rounds?: RoundsOrders;
  /** The hand-over of a unit's next step to its agent (the Mailbox's ledger). Absent: it cannot be delivered, so it waits. */
  readonly handOver?: HandOver;
  /** Says something to a ferret (best effort: never the truth, never a start). */
  readonly told: (ferret: string, message: string, key: string) => Promise<void>;
  /** Makes the ferret's focus the task. */
  readonly focus: (ferret: string, task: Task) => Promise<void>;
  /**
   * ONE observation of a carrier and of the task a hand-over (or a release) is about: the task read afresh AND every Work task the ferret holds
   * (every page of it), at ONE stable Board revision, with the carrier's live round roles read before and again after it. `idle`: it holds no
   * step of any task except finished ones (and `except`, the task itself), no live round role, and the task is handed back; `busy`: it does
   * not; `churn`: the board kept changing while it was read, so nothing is known and the effect is not made now.
   */
  readonly carrier: (ferret: string, except: TaskId) => Promise<CarrierView>;
  /** Which of these ferrets any Work task names as its assignee (closed, dropped and archived tasks included). */
  readonly assigned: (ferrets: readonly string[]) => Promise<ReadonlySet<string>>;
  /** One Work task's read-decide-write, inside that task's serial section. */
  readonly write: <T>(id: TaskId, decide: (current: Task | undefined) => Promise<BoardWrite<T>>) => Promise<T>;
  /** Tells the board's readers these tasks changed. */
  readonly changed: (tasks: readonly Task[]) => void;
  readonly diagnostics: BoardDiagnostics;
  /** The shipped command name, so every command a brief prints exists after a rename. */
  readonly bin: string;
}

/** What one reconcile pass did. */
export interface ReconcileReport {
  /** Why nothing was done at all (the open intents could not be read). */
  readonly held?: string;
  readonly started: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** The next step of a unit handed to the unit's own idle agent (W1): no new ferret. */
  readonly continued: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** A lead that was resumed for a parent task. */
  readonly resumed: readonly { readonly task: TaskId; readonly ferret: string }[];
  /** Orders a taker took (a failed make or watch task's stop). */
  readonly ordered: readonly { readonly task: TaskId }[];
  /** Ferrets stopped: a failed task's helper, an undone launch, an unreachable carrier, an orphan. */
  readonly stopped: readonly { readonly task: TaskId | null; readonly ferret: string; readonly why: string }[];
  /** Intents closed without being done: the outcome is on the task. */
  readonly closed: readonly {
    readonly task: TaskId;
    readonly outcome: WorkIntentOutcome['kind'];
    readonly why: string;
  }[];
  /** A place was freed (a ferret was stopped, an intent was refused or given up): the plan is made again in the same tick. */
  readonly freed: boolean;
}

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** One line for the daemon's log: what a pass started, continued, resumed or stopped, or `undefined` when it did none of them. */
export const dispatchLine = (report: ReconcileReport | undefined): string | undefined =>
  report === undefined ||
  report.started.length + report.continued.length + report.resumed.length + report.stopped.length === 0
    ? undefined
    : `the work dispatch: started ${String(report.started.length)}, continued ${String(report.continued.length)}, resumed ${String(report.resumed.length)}, stopped ${String(report.stopped.length)}`;

class Tally {
  held: string | undefined;
  readonly started: { task: TaskId; ferret: string }[] = [];
  readonly continued: { task: TaskId; ferret: string }[] = [];
  readonly resumed: { task: TaskId; ferret: string }[] = [];
  readonly ordered: { task: TaskId }[] = [];
  readonly stopped: { task: TaskId | null; ferret: string; why: string }[] = [];
  readonly closed: { task: TaskId; outcome: WorkIntentOutcome['kind']; why: string }[] = [];
  freed = false;

  report(): ReconcileReport {
    return {
      ...(this.held === undefined ? {} : { held: this.held }),
      started: this.started,
      continued: this.continued,
      resumed: this.resumed,
      ordered: this.ordered,
      stopped: this.stopped,
      closed: this.closed,
      freed: this.freed,
    };
  }
}

/** The order that ends a failed task's rounds or timer. */
const stopOrder = (task: WorkTask, intent: WorkIntent): WorkOrder => ({
  action: 'stop',
  task: task.id,
  project: task.projectId,
  as: 'helper',
  kind: task.work.kind,
  key: intent.key,
  why: `${formatTaskRef({ id: task.id })} failed: its deadline passed`,
});

/** How one step ended: take another from fresh facts, or leave the intent until the next tick. */
type Went = 'again' | 'stop';

export class Reconciler {
  constructor(private readonly ports: ReconcilerPorts) {}

  /** One pass over every open intent, then the orphan sweep. Total: whatever one task or one port does is said in the report and never stops the others. */
  async run(): Promise<ReconcileReport> {
    const tally = new Tally();
    let rows: readonly Task[];
    try {
      rows = await this.ports.intents();
    } catch (error) {
      this.ports.diagnostics.warn(`the dispatch could not read its open intents: ${wordsOf(error)}`);
      tally.held = `the open intents could not be read: ${wordsOf(error)}`;
      return tally.report();
    }
    await this.ports.rounds?.follow().catch((error: unknown) => {
      this.ports.diagnostics.warn(
        `the switch of the rounds, or the questions about them, could not be kept: ${wordsOf(error)}`,
      );
    });
    for (const row of [...rows].sort((left, right) => left.id.localeCompare(right.id))) {
      if (!isWorkTask(row) || !isOpen(row.work.intent)) continue;
      try {
        await this.drive(row.id, tally);
      } catch (error) {
        this.ports.diagnostics.warn(`the dispatch could not drive the intent of &${row.id}: ${wordsOf(error)}`);
      }
    }
    try {
      await this.sweepOrphans(rows, tally);
    } catch (error) {
      this.ports.diagnostics.warn(`the orphan sweep could not finish: ${wordsOf(error)}`);
    }
    return tally.report();
  }

  // ── one intent ────────────────────────────────────────────────────────────────────────────────────────────────────
  private async drive(id: TaskId, tally: Tally): Promise<void> {
    for (let steps = 0; steps < STEP_LIMIT; steps += 1) {
      const task = await this.ports.task(id);
      if (task === undefined || !isWorkTask(task)) return;
      const intent = task.work.intent;
      if (!isOpen(intent)) return;
      if (intent.kind === 'rounds') return await this.orderRounds(task, intent, tally);
      if (intent.kind === 'stop' && !this.ports.enabled() && this.ports.rounds?.enabled() === true)
        return await this.endRounds(task, intent, tally);
      const live = await this.ports.live();
      const facts = await this.factsOf(task, { ...intent, kind: intent.kind }, live);
      const step = nextStep(intent, facts);
      if ((await this.execute(task, intent, step, facts, live, tally)) === 'stop') return;
    }
  }

  /** An order to start rounds: one step, with this class's own guarded writes. */
  private async orderRounds(task: WorkTask, intent: WorkIntent, tally: Tally): Promise<void> {
    const orders = this.ports.rounds;
    if (orders === undefined) {
      await this.close(task, intent, { kind: 'cancelled', why: 'the board starts no rounds by itself' }, tally);
      return;
    }
    const open = (current: WorkTask): boolean =>
      current.work.intent?.id === intent.id && current.work.intent.outcome === undefined;
    const done = await orders.drive(task, intent, {
      admit: async () => await this.admit(task, intent, { step: 'launch' }, task.assignee),
      write: async make => await this.write(task.id, current => (open(current) ? make(current) : undefined)),
      close: async (outcome, also) => await this.close(task, intent, outcome, tally, also),
      tried: async () =>
        !(await this.paced(task, intent)) ? 'moved' : intent.attempt + 1 < MAX_ATTEMPTS ? 'again' : 'last',
      spent: intent.attempt >= MAX_ATTEMPTS,
    });
    if (done === 'started') tally.ordered.push({ task: task.id });
  }

  /**
   * The stop a failed make task is owed while the board starts rounds and nothing else: its rounds end, and no ferret that holds a task is
   * touched. A taker that cannot be reached throws; the try is counted, and it is asked again until its rounds are over.
   */
  private async endRounds(task: WorkTask, intent: WorkIntent, tally: Tally): Promise<void> {
    if (task.work.stage !== 'failed') {
      await this.close(task, intent, { kind: 'cancelled', why: 'it is not failed any more' }, tally);
      return;
    }
    if (intent.nextAt !== undefined && Date.parse(this.ports.now()) < Date.parse(intent.nextAt)) return;
    if (!(await this.paced(task, intent))) return;
    for (const taker of this.ports.takers()) {
      if (this.ports.rounds?.enabled() !== true) return;
      if (!WorkOrderAnswerSchema.parse(await taker.dispatch(stopOrder(task, intent))).taken) continue;
      tally.ordered.push({ task: task.id });
      tally.freed = true;
      break;
    }
    await this.close(task, intent, { kind: 'done' }, tally);
  }

  /** The fresh facts of one intent: everything `nextStep` reads, and nothing it decides. */
  private async factsOf(
    task: WorkTask,
    intent: WorkIntent & { readonly kind: Exclude<WorkIntent['kind'], 'rounds'> },
    live: ReadonlySet<string>,
  ): Promise<Facts> {
    const common = {
      now: Date.parse(this.ports.now()),
      switchOn: this.ports.enabled(),
      config: configDigestOf(this.ports.work()),
    };
    switch (intent.kind) {
      case 'start': {
        const held = await this.keyedHeld(task, intent, live);
        const ferret = this.keyedOf(held);
        const blocker = ferret === 'none' || ferret === 'reserved' ? await this.blockerOf(task) : undefined;
        // A helper that took the task itself before the commit landed already holds it: the start is committed, never undone.
        const taken = ferret === 'live' && held !== 'unknown' && held?.ferret === task.assignee && this.readyRow(task);
        return {
          ...common,
          kind: 'start',
          wanted: taken || (await this.wantsReplacement(task, live)),
          ferret,
          blocker,
          taken,
        };
      }
      case 'continue': {
        const carrier = intent.ferret;
        const ok =
          carrier !== undefined &&
          live.has(carrier) &&
          carrier !== (await this.ports.leadOf(task)) &&
          (await this.ports.ferrets.isHelper(carrier));
        const delivery: Delivery =
          carrier === undefined || this.ports.handOver === undefined
            ? { fate: 'unknown' }
            : await this.ports.handOver.record(carrier, intent.key);
        const authority = delivery.fate === 'none' ? startAuthorityRefusal(task) : undefined;
        const blocker: Blocker | undefined =
          authority === undefined ? undefined : { code: 'no-authority', why: authority };
        return {
          ...common,
          kind: 'continue',
          wanted: await this.wantsReplacement(task, live),
          carrier: ok,
          delivery,
          blocker,
        };
      }
      case 'lead': {
        const lead = intent.ferret ?? (await this.ports.leadOf(task));
        const authority = startAuthorityRefusal(task);
        return {
          ...common,
          kind: 'lead',
          wanted: this.wantsLead(task, lead, live),
          lead: lead === undefined ? 'none' : live.has(lead) ? 'live' : 'down',
          blocker: authority === undefined ? undefined : { code: 'no-authority', why: authority },
        };
      }
      case 'stop': {
        const holder = task.assignee;
        const kind =
          holder === null || !live.has(holder)
            ? 'none'
            : holder === (await this.ports.leadOf(task)) || !(await this.ports.ferrets.isHelper(holder))
              ? 'other'
              : 'helper';
        return {
          ...common,
          kind: 'stop',
          wanted: task.work.stage === 'failed',
          holder: kind,
          order: isOrderedKind(task.work.kind) && this.ports.takers().length > 0 ? 'owed' : 'clear',
        };
      }
    }
  }

  /**
   * What a start key holds: Ferrets' reservation, or (once Ferrets has swept it, which it does by age while the helper lives on) the launch the
   * board itself recorded under the key, for as long as that ferret is live. A reservation that cannot be read is `unknown`, never "none".
   */
  private async keyedHeld(
    task: WorkTask,
    intent: WorkIntent,
    live: ReadonlySet<string>,
  ): Promise<KeyHeld | undefined | 'unknown'> {
    try {
      return (await this.ports.ferrets.reservationOf(intent.key)) ?? recordedLaunch(task, intent, live);
    } catch (error) {
      this.ports.diagnostics.warn(`the reservation of ${intent.key} could not be read: ${wordsOf(error)}`);
      return 'unknown';
    }
  }

  /** The same, for a step that lets a failed read reject (a commit and an undo are paced by the caller's own catch). */
  private async keyHeld(task: WorkTask, intent: WorkIntent): Promise<KeyHeld | undefined> {
    return (
      (await this.ports.ferrets.reservationOf(intent.key)) ?? recordedLaunch(task, intent, await this.ports.live())
    );
  }

  private keyedOf(held: KeyHeld | undefined | 'unknown'): KeyedFerret {
    if (held === 'unknown') return 'unknown';
    if (held === undefined) return 'none';
    return held.state === 'launched' ? 'live' : held.state;
  }

  /** The preflight refusal of a start: a fact it needs and the board cannot find. */
  private async blockerOf(task: WorkTask): Promise<Blocker | undefined> {
    const unauthorized = startAuthorityRefusal(task);
    if (unauthorized !== undefined) return { code: 'no-authority', why: unauthorized };
    if ((await this.ports.leadOf(task)) === undefined)
      return { code: 'no-lead', why: 'it has no topic lead, and a helper always has a parent: nothing starts on it' };
    if ((await this.ports.folderOf(task)) === undefined)
      return {
        code: 'no-folder',
        why: 'it is not filed under a project folder on this machine, so there is nowhere to start a ferret',
      };
    return undefined;
  }

  /** Whether the row, as it is now, still wants a helper started or a step handed over: at work, open, due, and the holder rule says replace. */
  private async wantsReplacement(task: WorkTask, live: ReadonlySet<string>): Promise<boolean> {
    if (!this.readyRow(task)) return false;
    if (isOrderedKind(task.work.kind) && task.assignee === null) return false;
    const holder = task.assignee;
    const state =
      holder === null
        ? ({ state: 'none' } as const)
        : live.has(holder)
          ? ({ state: 'live', lead: holder === (await this.ports.leadOf(task)) } as const)
          : ({ state: 'ended', end: await this.ports.ferrets.endOf(holder) } as const);
    return holderAction({ holder: state, starts: task.work.launches ?? 0 }).action === 'replace';
  }

  /** Whether the row still wants its lead to take it: at work, open, due and not already the live lead's. */
  private wantsLead(task: WorkTask, lead: string | undefined, live: ReadonlySet<string>): boolean {
    if (!this.readyRow(task)) return false;
    return !(task.assignee !== null && task.assignee === lead && live.has(lead));
  }

  /** The row-level facts every start-like intent needs: not dropped, at work, no open block, not past its deadline. */
  private readyRow(task: WorkTask): boolean {
    return (
      task.dropped === null &&
      task.work.stage === 'work' &&
      openNonCardBlocks(task).length === 0 &&
      !pastDeadline(task, InstantSchema.parse(this.ports.now()))
    );
  }

  // ── the one step ──────────────────────────────────────────────────────────────────────────────────────────────────
  private async execute(
    task: WorkTask,
    intent: WorkIntent,
    step: Step,
    facts: Facts,
    live: ReadonlySet<string>,
    tally: Tally,
  ): Promise<Went> {
    // Only an undo and a cancel (and a wait, which does nothing) may run with the switch off. The switch is read again, and everything else the
    // step stands on, by `admit` right before the effect itself (after the last await its own reads take).
    if (!UNGATED.has(step.step) && !this.ports.enabled()) return 'stop';
    try {
      switch (step.step) {
        case 'wait':
          return 'stop';
        case 'launch':
          return await this.launch(task, intent, step);
        case 'commit':
          return await this.commit(task, intent, tally);
        case 'send':
          return await this.send(task, intent, step, false);
        case 'retry':
          return await this.send(task, intent, step, true);
        case 'resume':
          return await this.resumeLead(task, intent, step, tally);
        case 'stopFerret':
          return await this.stopHolder(task, intent, step, live, tally);
        case 'order':
          return await this.order(task, intent, step, tally, true, facts.kind === 'stop' && facts.holder === 'other');
        case 'notify':
          if (!(await this.admit(task, intent, step))) return 'stop';
          await this.notify(task, intent);
          await this.close(task, intent, { kind: 'done' }, tally);
          return 'stop';
        case 'undo':
          return await this.undo(task, intent, tally);
        case 'cancel':
          await this.close(task, intent, { kind: 'cancelled', why: step.why }, tally);
          return 'stop';
        case 'refuse':
          await this.close(task, intent, { kind: 'refused', code: step.code, why: step.why, after: 0 }, tally);
          return 'stop';
        case 'giveUp':
          // a release the switch (or a board that kept changing) held back keeps the intent open: it is made, then the intent closes, once it can be
          if (intent.kind === 'continue' && (await this.release(task, intent, tally)) === 'held') return 'stop';
          await this.close(task, intent, { kind: 'gave-up', why: step.why }, tally);
          return 'stop';
        case 'close':
          await this.close(task, intent, { kind: 'done' }, tally);
          return 'stop';
      }
    } catch (error) {
      // The effect threw: it is one paced attempt, and the intent stays open for the next tick (nextStep gives up after MAX_ATTEMPTS).
      this.ports.diagnostics.warn(`the dispatch step ${step.step} of &${task.id} failed: ${wordsOf(error)}`);
      await this.paced(task, intent);
      return 'stop';
    }
  }

  /**
   * Whether an effect may still run, decided from what the task and the world are RIGHT NOW. The facts a step was chosen from were read across
   * several awaits, so this reads the carrier first (live and holding nothing else) and the TASK LAST, after every other await (the same open
   * intent, still at work or failed as the step needs, no block, not past its deadline, and still held by the ferret it was driven from: a person
   * who took the task, or a block an owner added, while the carrier was read is seen), and then, with no await left, the switch and the work
   * config. The effect is the very next thing the caller does. An undo and a cancel never come here: they only take back.
   *
   * `holder` is who held the task when the step was driven (`null` for nobody): a start or a stop of a holder is admitted only while the task
   * is still held by exactly that one. `undefined` makes no such demand.
   */
  private async admit(task: WorkTask, intent: WorkIntent, step: Step, holder?: string | null): Promise<boolean> {
    let seen: Task | undefined;
    if (step.step === 'send' || step.step === 'retry') {
      const carrier = intent.ferret;
      if (carrier === undefined || !(await this.ports.live()).has(carrier)) return false;
      // the carrier's whole holding and the task are ONE observation (the same one a release makes); anything but idle makes no effect now
      const view = await this.ports.carrier(carrier, task.id);
      if (view.kind !== 'idle') return false;
      seen = view.task;
    } else seen = await this.ports.task(task.id);
    const fresh = seen;
    if (fresh === undefined || !isWorkTask(fresh)) return false;
    const held = fresh.work.intent;
    if (held === undefined || held.id !== intent.id || held.outcome !== undefined) return false;
    if (holder !== undefined && fresh.assignee !== holder) return false;
    if (intent.kind === 'stop' ? fresh.work.stage !== 'failed' : !this.readyRow(fresh)) return false;
    const on = intent.kind === 'rounds' ? this.ports.rounds?.enabled() === true : this.ports.enabled();
    return on && (intent.kind === 'stop' || configDigestOf(this.ports.work()) === intent.config);
  }

  /** Records the ferret a launch named in the task's own durable record of what the scheduler launched, while the start's intent is still the open one. */
  private async remember(task: WorkTask, intent: WorkIntent, ferret: string): Promise<void> {
    await this.write(task.id, current => {
      const held = current.work.intent;
      if (held === undefined || held.id !== intent.id || held.outcome !== undefined) return undefined;
      return {
        ...current,
        work: { ...current.work, helpers: withHelper(current.work.helpers, intent.key, ferret) },
      } as WorkTask;
    });
  }

  /** `startHelper(key)`: idempotent by key, so a replay after a crash is the same ferret. */
  private async launch(task: WorkTask, intent: WorkIntent, step: Step): Promise<Went> {
    const lead = await this.ports.leadOf(task);
    const folder = await this.ports.folderOf(task);
    if (lead === undefined || folder === undefined) return 'stop';
    // a person who took the task since the step was chosen gets no helper: the holder is compared on the task read LAST
    if (!(await this.admit(task, intent, step, task.assignee))) return 'stop';
    const started = await this.ports.ferrets.startHelper({
      folder,
      title: scheduledTitle(task),
      prompt: scheduledBrief(task, this.ports.bin),
      lead,
      key: intent.key,
    });
    if (started.ok) {
      // The launch is durable from here: the board's own record names the ferret before the commit, so a crash between the two still names it
      // beyond the seven days Ferrets keeps the reservation.
      await this.remember(task, intent, started.value);
      return 'again';
    }
    this.ports.diagnostics.warn(`no ferret was started for &${task.id}: ${started.error}`);
    await this.paced(task, intent);
    return 'stop';
  }

  /**
   * Assigns the task and closes the intent in ONE write, from the row as it is read THERE: the task must still be at work, open and not past its
   * deadline, and still held as it was when the step was chosen (or already by the very ferret being given it). A row a person moved meanwhile
   * writes nothing, and the next look undoes or cancels the intent.
   */
  private async commit(task: WorkTask, intent: WorkIntent, tally: Tally): Promise<Went> {
    const ferret = await this.assignee(task, intent);
    if (ferret === undefined) return 'stop';
    const now = this.ports.now();
    const previous = task.assignee;
    let result: WorkTask | undefined;
    const wrote = await this.write(task.id, current => {
      const held = current.work.intent;
      if (held === undefined || held.id !== intent.id || held.outcome !== undefined) return undefined;
      if (!this.readyRow(current)) return undefined;
      if (current.assignee !== previous && current.assignee !== ferret) return undefined;
      const launched = intent.kind === 'start' ? 1 : 0;
      const helpers = intent.kind === 'start' ? withHelper(current.work.helpers, intent.key, ferret) : undefined;
      const handed = withEvent(
        {
          ...current,
          assignee: ferret,
          work: {
            ...current.work,
            launches: (current.work.launches ?? 0) + launched + (intent.kind === 'lead' ? 1 : 0),
            ...(helpers === undefined ? {} : { helpers }),
            intent: { ...held, outcome: { kind: 'done' as const } },
          },
        },
        { type: 'assigned', from: current.assignee, to: ferret },
        { now, actor: SCHEDULER_ACTOR },
      );
      // One note for the lead when a helper that ended is replaced.
      result = (
        intent.kind !== 'start' || previous === null || previous === ferret
          ? handed
          : withEvent(
              handed,
              { type: 'note', text: `${previous} ended without anyone choosing it; ${ferret} took the task` },
              { now, actor: SCHEDULER_ACTOR },
            )
      ) as WorkTask;
      return result;
    });
    if (!wrote || result === undefined) return 'again';
    const assigned = result;
    if (intent.kind === 'start') tally.started.push({ task: task.id, ferret });
    else if (intent.kind === 'continue') tally.continued.push({ task: task.id, ferret });
    if (intent.kind === 'lead' && previous !== ferret) {
      this.ports.told(ferret, leadHandOver(task), intent.key).catch((error: unknown) => {
        this.ports.diagnostics.warn(`could not tell ${ferret}: ${wordsOf(error)}`);
      });
    }
    await this.ports.focus(ferret, assigned).catch((error: unknown) => {
      this.ports.diagnostics.warn(`could not focus ${ferret} on &${task.id}: ${wordsOf(error)}`);
    });
    return 'stop';
  }

  /** The ferret a commit gives the task to: the start key's, the carrier or the lead. */
  private async assignee(task: WorkTask, intent: WorkIntent): Promise<string | undefined> {
    if (intent.kind === 'start') return (await this.keyHeld(task, intent))?.ferret;
    return intent.ferret ?? (intent.kind === 'lead' ? await this.ports.leadOf(task) : undefined);
  }

  /** The first send, or the Mailbox's own retry, of the hand-over under the intent's key. */
  private async send(task: WorkTask, intent: WorkIntent, step: Step, retry: boolean): Promise<Went> {
    const carrier = intent.ferret;
    const handOver = this.ports.handOver;
    if (carrier === undefined || handOver === undefined) return 'stop';
    if (!(await this.admit(task, intent, step))) return 'stop';
    const after = retry
      ? await handOver.retrySend(carrier, intent.key)
      : await handOver.send(carrier, unitNextStep(task), intent.key);
    // The send's own attempts live in the ledger; only a send that left NO record is a paced attempt of this intent.
    if (after.fate === 'none') {
      await this.paced(task, intent);
      return 'stop';
    }
    return after.fate === 'delivered' ? 'again' : 'stop';
  }

  /** Resumes a stopped lead with the hand-over, and paces the next look: a lead that dies again is not resumed again in the same tick. */
  private async resumeLead(task: WorkTask, intent: WorkIntent, step: Step, tally: Tally): Promise<Went> {
    const lead = intent.ferret ?? (await this.ports.leadOf(task));
    if (lead === undefined) return 'stop';
    if (!(await this.admit(task, intent, step))) return 'stop';
    // WRITE-AHEAD: the try is counted and the next one paced BEFORE the resume, so a crash after it, and a lead that ends again, is one resume
    // within the window, never two (Ferrets' resume takes no request id; a resume of a lead that is already running relaunches nothing).
    if (!(await this.paced(task, intent))) return 'stop';
    const resumed = await this.ports.ferrets.resume(lead, leadHandOver(task));
    if (!resumed.ok)
      this.ports.diagnostics.warn(`the lead ${lead} of &${task.id} could not be resumed: ${resumed.error}`);
    else tally.resumed.push({ task: task.id, ferret: lead });
    return 'stop';
  }

  /** Stops a failed task's live helper, politely, and paces the next look (the stop is asynchronous). */
  private async stopHolder(
    task: WorkTask,
    intent: WorkIntent,
    step: Step,
    live: ReadonlySet<string>,
    tally: Tally,
  ): Promise<Went> {
    const holder = task.assignee;
    if (holder === null || !live.has(holder)) return 'again';
    // The rounds are a different effect from the helper and are ordered stopped FIRST and on their own: a helper that refuses to stop, or a stop that
    // throws, never suppresses or paces away the order (and an order that throws never keeps the helper alive). Each failure is paced by the same
    // intent, and the next tick tries both again (the taker stops only the active run it finds, so an order twice is harmless).
    let failure: unknown;
    if (isOrderedKind(task.work.kind) && this.ports.takers().length > 0) {
      try {
        if ((await this.order(task, intent, step, tally, false, false)) === 'stop') return 'stop';
      } catch (error) {
        failure = error;
      }
    }
    // The holder is read again with the task, after the last await: a person may have reassigned the failed task since.
    if (!(await this.admit(task, intent, step, holder))) return 'stop';
    const why = `${formatTaskRef({ id: task.id })} failed: its deadline passed`;
    try {
      await this.ports.ferrets.stop(holder, 'polite', why);
      tally.stopped.push({ task: task.id, ferret: holder, why });
      tally.freed = true;
    } catch (error) {
      failure ??= error;
    }
    if (failure !== undefined) throw failure;
    await this.paced(task, intent);
    return 'stop';
  }

  /**
   * Asks the takers of a failed make or watch task's rounds or timer to stop. A taker that took it, or none that could, ends the order; when
   * `finish`, the lead that holds the task (`tell`) is told once, and the stop closes.
   */
  private async order(
    task: WorkTask,
    intent: WorkIntent,
    step: Step,
    tally: Tally,
    finish: boolean,
    tell: boolean,
  ): Promise<Went> {
    if (!(await this.admit(task, intent, step))) return 'stop';
    const order = stopOrder(task, intent);
    const end = async (): Promise<Went> => {
      if (!finish) return 'again';
      // the lead is told only while dispatch is on; a held tell keeps the stop open for the next tick
      if (tell && !this.ports.enabled()) return 'stop';
      if (tell) await this.notify(task, intent);
      await this.close(task, intent, { kind: 'done' }, tally);
      return 'stop';
    };
    for (const taker of this.ports.takers()) {
      // The switch is read again before each taker: a switch that went off during an answer stops the next order.
      if (!this.ports.enabled()) return 'stop';
      const answer = WorkOrderAnswerSchema.parse(await taker.dispatch(order));
      if (answer.taken) {
        tally.ordered.push({ task: task.id });
        tally.freed = true;
        return await end();
      }
    }
    // Nobody took it: there is no active run left to stop (a taker that could not be reached threw, and was paced).
    return await end();
  }

  /** Tells the failed task's lead (never stopped for one task), once. */
  private async notify(task: WorkTask, intent: WorkIntent): Promise<void> {
    const holder = task.assignee;
    if (holder === null) return;
    await this.ports.told(holder, leadFailedNote(task), intent.key).catch((error: unknown) => {
      this.ports.diagnostics.warn(`could not tell ${holder}: ${wordsOf(error)}`);
    });
  }

  /** Stops the ferret the key names, and closes the intent once it is no longer live. */
  private async undo(task: WorkTask, intent: WorkIntent, tally: Tally): Promise<Went> {
    const held = await this.keyHeld(task, intent);
    if (held === undefined || held.state !== 'launched') return 'again';
    // The intent and the task are read AGAIN after the reservation, right before the stop: a helper that took its own task meanwhile is the task's
    // holder now and is never undone (a current claim overrides whatever made the undo due), and an intent that closed meanwhile owes nothing.
    const fresh = await this.ports.task(task.id);
    if (fresh === undefined || !isWorkTask(fresh)) return 'again';
    const open = fresh.work.intent;
    if (open === undefined || open.id !== intent.id || open.outcome !== undefined) return 'again';
    if (fresh.assignee === held.ferret) {
      // still wanted: the next look commits it; no longer wanted: it stays the task's own helper and the intent has nothing left to undo
      if (this.readyRow(fresh)) return 'again';
      await this.close(task, intent, { kind: 'cancelled', why: 'the ferret took the task itself' }, tally);
      return 'stop';
    }
    const why = `${formatTaskRef({ id: task.id })} changed while the ferret started on it`;
    await this.ports.ferrets.stop(held.ferret, 'now', why);
    tally.stopped.push({ task: task.id, ferret: held.ferret, why });
    tally.freed = true;
    const after = await this.keyHeld(task, intent).catch(() => undefined);
    return after?.state === 'launched' ? 'stop' : 'again';
  }

  /** A hand-over given up on: its carrier is released when it holds nothing else, so the slot frees and the step can start a new helper. */
  private async release(task: WorkTask, intent: WorkIntent, tally: Tally): Promise<'done' | 'held'> {
    const carrier = intent.ferret;
    if (carrier === undefined || !(await this.ports.live()).has(carrier)) return 'done';
    if (carrier === (await this.ports.leadOf(task)) || !(await this.ports.ferrets.isHelper(carrier))) return 'done';
    // The SAME observation a hand-over is admitted by: the task (the same open intent, and not given to the carrier meanwhile: the holdings
    // exempt THIS task) and everything the carrier holds, at one stable revision with its roles read around it. A board that kept changing
    // keeps the intent open (nothing is known, so nothing is stopped); then the switch, with nothing awaited between it and the stop: a ferret
    // nobody launched is never stopped under a switch that went off, nor while a person has just handed it this very task.
    const view = await this.ports.carrier(carrier, task.id);
    if (view.kind === 'churn') return 'held';
    if (view.kind === 'busy') return 'done';
    const fresh = view.task;
    if (fresh === undefined || !isWorkTask(fresh)) return 'done';
    const held = fresh.work.intent;
    if (held === undefined || held.id !== intent.id || held.outcome !== undefined || fresh.assignee === carrier)
      return 'done';
    if (!this.ports.enabled()) return 'held';
    const why = 'the unit hand-over could not be delivered after retries';
    await this.ports.ferrets.stop(carrier, 'polite', why);
    tally.stopped.push({ task: task.id, ferret: carrier, why });
    return 'done';
  }

  // ── writes ────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Closes the intent with its outcome, in one write, from the row as it is read THERE. A refusal says so on the task, once. */
  private async close(
    task: WorkTask,
    intent: WorkIntent,
    outcome: WorkIntentOutcome,
    tally: Tally,
    also: (current: WorkTask) => WorkTask = current => current,
  ): Promise<boolean> {
    const now = this.ports.now();
    // A start that only waits for a time is said in the plan, not on the task: it would write there every few minutes.
    const later = outcome.kind === 'refused' && outcome.code === 'rounds-later';
    const noted = outcome.kind !== 'done' && outcome.kind !== 'cancelled' && !later;
    const wrote = await this.write(task.id, row => {
      const current = also(row);
      const held = current.work.intent;
      if (held === undefined || held.id !== intent.id || held.outcome !== undefined) return undefined;
      const kept = later ? { ...outcome, after: current.history.at(-1)?.seq ?? 0 } : outcome;
      const base = { ...current, work: { ...current.work, intent: { ...held, outcome: kept } } } as WorkTask;
      if (!noted) return base;
      const text = outcome.kind === 'refused' ? outcome.why : `${intent.kind} intent given up: ${outcome.why}`;
      const written = withEvent(base, { type: 'note', text }, { now, actor: SCHEDULER_ACTOR }) as WorkTask;
      // The refusal remembers where the task's history stood (or stood when it was decided, if it says so), so a later move by a person clears it.
      return outcome.kind === 'refused' && written.work.intent !== undefined
        ? ({
            ...written,
            work: {
              ...written.work,
              intent: {
                ...written.work.intent,
                outcome: { ...outcome, after: outcome.after > 0 ? outcome.after : (written.history.at(-1)?.seq ?? 0) },
              },
            },
          } as WorkTask)
        : written;
    });
    if (wrote && outcome.kind !== 'done') {
      tally.closed.push({ task: task.id, outcome: outcome.kind, why: 'why' in outcome ? outcome.why : '' });
      tally.freed = true;
    }
    return wrote;
  }

  /** One paced attempt: the try is counted and the next one waits (backing off). Never touches the Mailbox's own attempts. */
  private async paced(task: WorkTask, intent: WorkIntent): Promise<boolean> {
    const attempt = intent.attempt + 1;
    const nextAt = new Date(Date.parse(this.ports.now()) + backoffMs(attempt)).toISOString();
    return await this.write(task.id, current => {
      const held = current.work.intent;
      if (held === undefined || held.id !== intent.id || held.outcome !== undefined) return undefined;
      return { ...current, work: { ...current.work, intent: { ...held, attempt, nextAt } } } as WorkTask;
    });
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
    if (wrote && changed.length > 0) this.ports.changed(changed);
    return wrote;
  }

  // ── the backstop ──────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * Stops a live ferret the scheduler launched that no open intent and no assignee names. The ferrets it looks at are ONLY the ones the
   * board's own start reservations name under the `work:` prefix (see the class comment), plus the helpers the board itself recorded when it
   * committed a start (`work.helpers`, kept for as long as the ferret lives, so a reservation Ferrets has swept after 7 days loses nobody), so a
   * ferret a person or a lead started is never in it. A ferret an open intent names (its start key, or its carrier or holder) is protected.
   * Allowed whether the switch is on or off: it is the undo of a launch nothing owns.
   */
  private async sweepOrphans(rows: readonly Task[], tally: Tally): Promise<void> {
    const marks = namedBy(rows);
    const held = await this.ports.ferrets.reservationsWith(START_KEY_PREFIX);
    const live = await this.ports.live();
    const keysOf = new Map<string, string[]>();
    for (const each of held) {
      if (each.state !== 'launched') continue;
      keysOf.set(each.ferret, [...(keysOf.get(each.ferret) ?? []), each.requestId]);
    }
    const recorded = rows.flatMap(row => (isWorkTask(row) ? (row.work.helpers ?? []).map(each => each.ferret) : []));
    const candidates = [...new Set([...keysOf.keys(), ...recorded])].filter(
      ferret =>
        live.has(ferret) && !marks.ferrets.has(ferret) && !(keysOf.get(ferret) ?? []).some(key => marks.keys.has(key)),
    );
    await this.forgetEnded(rows, live);
    if (candidates.length === 0) return;
    const named = await this.ports.assigned(candidates);
    let stopped = 0;
    for (const ferret of candidates) {
      if (named.has(ferret) || stopped >= MAX_ORPHANS_PER_PASS) continue;
      // Ownership is read AGAIN right before the stop: an intent written, or a task assigned, since the first read protects the ferret.
      const now = namedBy(await this.ports.intents());
      if (now.ferrets.has(ferret) || (keysOf.get(ferret) ?? []).some(key => now.keys.has(key))) continue;
      if ((await this.ports.assigned([ferret])).has(ferret)) continue;
      const why = 'nothing names it: no open intent and no task is assigned to it';
      await this.ports.ferrets.stop(ferret, 'polite', why);
      tally.stopped.push({ task: null, ferret, why });
      tally.freed = true;
      stopped += 1;
    }
  }

  /** Drops from each task's record of launched helpers the ones that are no longer live (the record only matters while a ferret lives). */
  private async forgetEnded(rows: readonly Task[], live: ReadonlySet<string>): Promise<void> {
    for (const row of rows) {
      if (!isWorkTask(row) || (row.work.helpers ?? []).every(each => live.has(each.ferret))) continue;
      await this.write(row.id, current => {
        const kept = (current.work.helpers ?? []).filter(each => live.has(each.ferret));
        const { helpers: _helpers, ...rest } = current.work;
        return { ...current, work: kept.length === 0 ? rest : { ...rest, helpers: kept } } as WorkTask;
      });
    }
  }
}

/**
 * The record of what the scheduler launched, with one more launch: a (key, ferret) pair is kept once, and a ferret under another pair is NEVER dropped
 * by this one (a launch replayed after Ferrets swept its reservation is a different ferret under the same key, and the first may still live): only
 * the sweep forgets a ferret, once it is verified ended. The newest sixteen are kept.
 */
const withHelper = (
  held: readonly { readonly key: string; readonly ferret: string }[] | undefined,
  key: string,
  ferret: string,
): { readonly key: string; readonly ferret: string }[] =>
  [...(held ?? []).filter(each => each.key !== key || each.ferret !== ferret), { key, ferret }].slice(-MAX_HELPERS);

/** The launch the board recorded under a start's key whose ferret is still live: what Ferrets forgets after its reservation is swept. */
const recordedLaunch = (task: WorkTask, intent: WorkIntent, live: ReadonlySet<string>): KeyHeld | undefined => {
  const named = (task.work.helpers ?? []).filter(each => each.key === intent.key && live.has(each.ferret)).at(-1);
  return named === undefined ? undefined : { requestId: intent.key, ferret: named.ferret, state: 'launched' };
};

/** The start keys and the ferret ids the open intents among these tasks name. */
const namedBy = (
  tasks: readonly Task[],
): { readonly keys: ReadonlySet<string>; readonly ferrets: ReadonlySet<string> } => {
  const keys = new Set<string>();
  const ferrets = new Set<string>();
  for (const task of tasks) {
    if (!isWorkTask(task) || !isOpen(task.work.intent)) continue;
    keys.add(task.work.intent.key);
    if (task.work.intent.ferret !== undefined) ferrets.add(task.work.intent.ferret);
    // a start that is still open owns the ferret ITS key launched (recorded by the launch), whether or not Ferrets still keeps the reservation
    // of its key; an older helper of the same task, launched under another key, is named by nothing but its assignment
    if (task.work.intent.kind === 'start')
      for (const each of task.work.helpers ?? []) if (each.key === task.work.intent.key) ferrets.add(each.ferret);
  }
  return { keys, ferrets };
};
