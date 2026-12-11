/**
 * TASKS SHOW PROGRESS; THEIR ASKS RIDE THE AGENDA (docs/board.md § Tasks show progress; their asks ride the agenda).
 * A task never asks the owner itself. When an owner-asked task reaches a lane whose stage is a gate (OK to build, or
 * Done / Not good), the Board raises ONE obligation through Asks (source `card`, entry `gate:<card>:<lane>:<entry>`,
 * redesign §7.4 rule 4), keeps it in line with the task whatever moved it, and applies the owner's answer to the task.
 *
 * - **Attaching.** After every committed write of a task ({@link GateItems.written}, by any path: a move, a trigger,
 *   PR facts, a refile, `fy signal done`) and once at boot ({@link GateItems.backfill}), a task at a gate has its ask
 *   open once. Raising is idempotent by `(source, entry)`, so a second look raises nothing new; an ask the owner
 *   answered is never asked again (`CardObligations.answered`).
 * - **Leaving.** A task no longer at that gate (moved on by the owner on the Board, dropped, refiled) has its open ask
 *   withdrawn quietly. A try-it gate whose task is blocked takes its ask back until it is unblocked.
 * - **Answering** ({@link GateItems.answer}): only a human, through Asks' own answer route (which Gate admitted). Asks
 *   calls the source's `apply` BEFORE it records the answer (#1552); this applies it BY ANSWER ID, once: the task moves
 *   FIRST, as the owner, through the board, expecting to find it at that gate by that entry, so a replayed answer finds
 *   the task gone and moves nothing. The ferret is then told. Asks runs `apply` inside that ferret's own turn of
 *   writes, so NOTHING here closes or raises an ask while an answer is being applied (that would wait on the turn that
 *   waits on it): an applied answer is reconciled once Asks has recorded it ({@link GateItems.recorded}, from
 *   `asks.answered`), and a refused one only after `apply` has returned.
 *
 * An internal task (its lead's bookkeeping) never asks: its owner ferret or a lead passes its gate itself. Nor does a
 * sub-card at a lane the owner tries things in: the owner tests the parent.
 */
import {
  type BoardReopenAttachments,
  type GateReference,
  type Task,
  type TaskActionRequest,
  type TaskGate,
  type TaskGateOption,
  type TaskId,
  clipAtWord,
  formatTaskRef,
  gateChoice,
  gateReference,
  gateReopenOption,
  type GuideProduct,
  MAX_BOARD_REASON_LENGTH,
  parseGateReference,
} from '../../../contract/index.ts';
import { type BoardCaller, effectiveAssignee } from './authority.ts';
import { BoardError } from './errors.ts';
import {
  type GateAskDraft,
  taskAskDraft,
  type GateTask,
  type GateLanes,
  gateAt,
  gateMoveReason,
  gateOf,
  nothingToTryReason,
  tryItVerdict,
} from './gate-policy.ts';
import type { TaskWriteObserver } from './service.ts';
import { ASK_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';

/** An open `task` ask, as the obligations port reports it. */
export interface OpenTaskAskEntry {
  /** The Asks entry id: `gate:<card>:<lane>:<entry>`. */
  readonly entry: string;
  /** The ask's id on its ferret's ledger (`A12`). */
  readonly ask: string;
  /** The ferret whose ledger holds it. */
  readonly ferret: string;
  readonly cardId: TaskId;
}

/**
 * The `task` source's obligations in Asks, as the Board lib uses them. The adapter maps each onto `AsksApi` (raise,
 * close, find) and onto the `AskAnsweredV2` wake-up; the lib never imports a plugin.
 *
 * `raise` is idempotent by the entry (the raise key): a second raise of an entry that is open or answered changes nothing.
 */
export interface TaskObligations {
  /** Raises the ask; `true` when it is new, `false` when that entry was already raised (open or answered). */
  raise(draft: GateAskDraft): Promise<boolean>;
  /**
   * Asks the owner once more about an answered entry whose answer the board gave up applying (a fresh ask under a new
   * raise key); `false` when one is waiting already. A gate never answered is raised as usual.
   */
  askAgain(draft: GateAskDraft): Promise<boolean>;
  /** Withdraws the open ask of `entry`; nothing when it is not open. */
  withdraw(entry: string, reason: 'withdrawn' | 'superseded'): Promise<void>;
  /** Every open `task` ask, or the open ones of one task. A read that fails THROWS: "not asking" would let a second ask through. */
  open(task?: TaskId): Promise<readonly OpenTaskAskEntry[]>;
  /** The entries of this task's asks the owner has already answered: each has been asked, for good. */
  answered(task: TaskId): Promise<ReadonlySet<string>>;
  /** {@link open} for every task in ONE scan, grouped by task: what a whole-board pass reads instead of one scan per task. */
  openAll(): Promise<ReadonlyMap<TaskId, readonly OpenTaskAskEntry[]>>;
  /** {@link answered} for every task in ONE scan, grouped by task. */
  answeredAll(): Promise<ReadonlyMap<TaskId, ReadonlySet<string>>>;
}

/** What one whole-board pass reads of Asks once: the open and the answered `task` asks of every task. */
interface AsksPass {
  readonly open: ReadonlyMap<TaskId, readonly OpenTaskAskEntry[]>;
  readonly answered: ReadonlyMap<TaskId, ReadonlySet<string>>;
}

/** The board as the task asks read and write it: one task or every task, and the owner's act on one. */
export interface GateBoard {
  card(id: TaskId): Promise<GateTask | undefined>;
  cards(): Promise<readonly GateTask[]>;
  /**
   * Applies one action as `caller`; throws a `BoardError` for the board's own refusal (nothing was written). `expect` is
   * checked in the same write: the task must still sit in that lane by that entry, or nothing is written. `requestId` makes
   * the write exactly-once in the card database itself: the same id again is answered from the first write, so an answer
   * applied before a crash is not applied a second time after it. Any OTHER throw is an unknown outcome (the write may
   * have committed).
   */
  act(
    id: TaskId,
    request: TaskActionRequest,
    caller: BoardCaller,
    expect?: GateExpectation,
    requestId?: string,
  ): Promise<void>;
  /** Whether a write was already made for this caller's request id (its receipt is stored): the answer was applied before. */
  answered(caller: BoardCaller, requestId: string): Promise<boolean>;
  /**
   * The daemon's own move of a task out of a try-it lane into the closed lane, reason beside it: the one pass of a gate
   * that is not the owner's. Written only while the task still sits at `expect`; `false` when it did not close.
   */
  closeNothingToTry(id: TaskId, expect: GateExpectation, reason: string): Promise<boolean>;
}

/** Tells a task's ferret the owner's answer, through the reopen ladder. */
interface GateWords {
  told(task: Task, message: string, key: string): Promise<void>;
}

/** Where the files an answer carries are moved to the task's ferret, answering their ids as they are THERE; rejects when one cannot be carried. */
interface GateFiles {
  carry(from: string, to: string, ids: readonly string[]): Promise<readonly string[]>;
}

/**
 * Where the daemon asks the owner for a ferret: its home, the owner's own ferret at the root of its lineage — never a
 * helper.
 */
interface GateHomes {
  of(ferret: string): Promise<string>;
}

export interface GateItemsDependencies {
  readonly obligations: TaskObligations;
  readonly board: GateBoard;
  readonly lanes: GateLanes;
  readonly words: GateWords;
  /** Absent where this daemon cannot carry files: an answer that brings some is refused. */
  readonly files?: GateFiles;
  readonly homes: GateHomes;
  /** This daemon's own product: only a PR of its release repository is "shipped in" it (the try-it guide). */
  readonly product?: GuideProduct;
  readonly diagnostics: { warn(message: string): void };
  /**
   * Gives whatever waits on the event loop (a request, a stream, a timer) a turn; the daemon passes the kernel clock's. Absent, a pass
   * never yields (a test with a virtual clock must not wait on a real one).
   */
  readonly yieldToLoop?: () => Promise<void>;
}

/** What answering a task ask came to. */
export type GateAnswerOutcome =
  /** Not an answer to a task ask. */
  | { readonly handled: false }
  /** The answer was applied (or repeats one that was): the task moved, or stayed for a Not yet. */
  | { readonly handled: true; readonly applied: true }
  | { readonly handled: true; readonly refused: GateRefusal };

export interface GateRefusal {
  readonly code: 'forbidden' | 'invalid' | 'moved-on' | 'not-moved';
  readonly message: string;
  /**
   * Set only on a refusal that may clear by itself (the disk or the store failed, a write raced): the answer is tried
   * again, within a bound. Every other refusal is final: asking again would refuse the same way.
   */
  readonly retry?: true;
}

/** One answer to a task ask, as the adapter read it from Asks (`asks.answered` -> `answers`). */
export interface GateAnswer {
  /** The answer's own id: each answer is applied once, by this id. */
  readonly answerId: string;
  /** The ask on its ferret's ledger (`!A12`). */
  readonly ask: { readonly ferret: string; readonly id: string };
  /** The ask's entry id: `gate:<card>:<lane>:<entry>`. */
  readonly entry: string;
  /** The chosen option label; absent when the owner answered in words alone. */
  readonly choice?: string | undefined;
  /** The owner's words: a note beside a choice, or the answer itself when no choice was made. */
  readonly text?: string | undefined;
  /** Files the owner brings with a Not good, uploaded to THIS ask's ferret (`from` is its ferret). */
  readonly attachments?: BoardReopenAttachments | undefined;
  /** Whether the answerer is the owner (a device or the host). Only a human answers a task ask. */
  readonly human: boolean;
  /** Who the board records the move as: the owner's app, or the admin token at the machine. */
  readonly caller: BoardCaller;
}

/** Where a task's ask is open now. */
export interface GateAsking {
  readonly ferret: string;
  readonly id: string;
}

/** Where an answer expects the task to be when its move is written: the gate's lane, by the entry it asked about. */
export interface GateExpectation {
  readonly laneId: string;
  readonly entry: number;
}

/** Runs `work` once every earlier one queued under `key` has settled: one at a time per key. */
const serially = async <T>(queues: Map<TaskId, Promise<unknown>>, key: TaskId, work: () => Promise<T>): Promise<T> => {
  const turn = (queues.get(key) ?? Promise.resolve()).then(work);
  const tail = turn.catch(() => undefined);
  queues.set(key, tail);
  try {
    return await turn;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
};

/**
 * A pass over the board gives the event loop a turn after every raise and after every {@link PASS_CHUNK} tasks that raise
 * nothing. Awaits on promises that are already settled (an ask that is open already, a task with no gate) never reach the
 * timer and request queues, so a pass over thousands of tasks held the loop for its whole length (bs-M, F8190).
 */
export const PASS_CHUNK = 50;

/** The request id of a board write made for an owner's answer: the answer's id (`an_` + a digest, so an owner's own `x-fy-request-id` cannot collide with it), so each answer writes once. */
const GATE_ANSWER_REQUEST = 'gate-answer:';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class GateItems implements TaskWriteObserver {
  /** Tasks whose ask is being answered right now: their own writes are the answer's, not a task moving on. */
  private readonly answering = new Set<TaskId>();
  /** One answer per task at a time: the tail of each task's queue of answers. */
  private readonly answers = new Map<TaskId, Promise<unknown>>();
  /** One pass over a task's asks at a time, so two writes of one task never raise its ask twice. */
  private readonly passes = new Map<TaskId, Promise<unknown>>();
  /** The answers already applied in this run: a replay of one is a no-op even before the task is read. */
  private readonly applied = new Set<string>();

  constructor(private readonly ports: GateItemsDependencies) {}

  /** A task was written: its ask follows its lane. Never rejects. */
  async written(id: TaskId): Promise<void> {
    if (this.answering.has(id)) return;
    const task = await this.ports.board.card(id).catch(() => undefined);
    if (task === undefined) return;
    await this.reconcile(task).catch((error: unknown) =>
      this.ports.diagnostics.warn(`the ask of ${formatTaskRef({ id })} could not follow it: ${errorText(error)}`),
    );
  }

  /**
   * At boot: every task's ask is brought in line with its lane — one at a gate gets its ask, one whose task moved on
   * while the daemon was down loses it. Each task on its own; returns how many asks it raised.
   */
  async backfill(signal?: AbortSignal): Promise<number> {
    return await this.reconcileAll(task => task, signal);
  }

  /** Every task at a gate is looked at again, and asks nothing is waiting for are closed; returns how many asks it raised. */
  async sweep(signal?: AbortSignal): Promise<number> {
    const raised = await this.reconcileAll(
      task => (gateOf(task, this.ports.lanes) === undefined ? undefined : task),
      signal,
    );
    signal?.throwIfAborted();
    await this.closeStrays(signal).catch((error: unknown) => {
      if (signal?.aborted === true) throw error;
      this.ports.diagnostics.warn(`the sweep of stray task asks failed: ${errorText(error)}`);
    });
    return raised;
  }

  /**
   * One pass over every task. Asks is read ONCE for the pass (every open and every answered `task` ask, grouped by
   * task) and each task takes its own slice, so a board of N tasks costs two scans, not 2N (v4 read only the task's
   * own holders). A stopped pass (`signal`) ends before the next task.
   */
  private async reconcileAll(choose: (task: GateTask) => GateTask | undefined, signal?: AbortSignal): Promise<number> {
    let raised = 0;
    const tasks = (await this.ports.board.cards()).map(choose);
    signal?.throwIfAborted();
    // Nothing is at a gate: no ask to put, so the agendas are not read (a stray ask is `closeStrays`' to find).
    if (tasks.every(task => task === undefined)) return 0;
    let pass: AsksPass;
    try {
      pass = {
        open: await this.ports.obligations.openAll(),
        answered: await this.ports.obligations.answeredAll(),
      };
    } catch (error) {
      // "Not asking" would let a second ask through: with Asks unreadable, no task is reconciled this pass.
      this.ports.diagnostics.warn(`the asks of the tasks could not be read, so none was put: ${errorText(error)}`);
      return 0;
    }
    let sinceYield = 0;
    for (const task of tasks) {
      signal?.throwIfAborted();
      if (task === undefined) continue;
      let put = false;
      try {
        put = await this.reconcile(task, pass);
        if (put) raised += 1;
      } catch (error) {
        this.ports.diagnostics.warn(`the ask of ${formatTaskRef(task.task)} could not be put: ${errorText(error)}`);
      }
      sinceYield += 1;
      if (put || sinceYield >= PASS_CHUNK) {
        sinceYield = 0;
        await this.ports.yieldToLoop?.();
      }
    }
    return raised;
  }

  /**
   * The board gave up applying the owner's answer to `entry`: if the task is still at that gate, the owner is asked again
   * (a new ask under a new raise key), so their choice is not lost silently. `false` when there is nothing to ask.
   */
  async askAgain(entry: string): Promise<boolean> {
    const reference = parseGateReference(entry);
    if (reference === undefined) return false;
    return await serially(this.passes, reference.cardId, async () => {
      const boardTask = await this.ports.board.card(reference.cardId);
      const gate = boardTask === undefined ? undefined : gateOf(boardTask, this.ports.lanes);
      if (boardTask === undefined || gate === undefined || gateReference(gate) !== entry) return false;
      const { task } = boardTask;
      const ferret = (await this.askersOf(task))[0] ?? task.owner;
      return await this.ports.obligations.askAgain(taskAskDraft(gate, task, ferret, this.ports.product));
    });
  }

  /**
   * The owner's answer to a task ask: the task moves first, as the owner, and a refusal says why. `handled: false` for
   * an entry that is not a gate's. Applied once per answer id.
   */
  async answer(answer: GateAnswer): Promise<GateAnswerOutcome> {
    const reference = parseGateReference(answer.entry);
    if (reference === undefined) return { handled: false };
    if (this.applied.has(answer.answerId)) return { handled: true, applied: true };
    // Answers to one task take turns: the second reads the board the first one left.
    return await serially(this.answers, reference.cardId, async () => await this.answerAlone(answer, reference));
  }

  private async answerAlone(answer: GateAnswer, reference: GateReference): Promise<GateAnswerOutcome> {
    const taskId = reference.cardId;
    if (this.applied.has(answer.answerId)) return { handled: true, applied: true };
    if (!answer.human) {
      return refused(
        'forbidden',
        `only the owner answers ${ASK_REFERENCE_SIGIL}${answer.ask.id}'s question: it decides where ${formatTaskRef({ id: taskId })} goes next`,
      );
    }
    const task = await this.ports.board.card(taskId);
    const here = task === undefined ? undefined : gateOf(task, this.ports.lanes);
    if (task === undefined || here === undefined || gateReference(here) !== answer.entry) {
      // A task that is not at the gate may have been moved by THIS answer (its first try committed, then failed): a retry finds
      // that write by the answer's id and is answered as applied, never refused as "nothing was moved".
      if (await this.ports.board.answered(answer.caller, `${GATE_ANSWER_REQUEST}${answer.answerId}`)) {
        this.applied.add(answer.answerId);
        if (task !== undefined) await this.tellEarlier(task, reference, answer);
        return { handled: true, applied: true };
      }
      // The ask is still open (the refusal leaves it so) and Asks is inside its turn: it is taken back once that ends.
      this.afterward(`the ask ${answer.entry}`, async () => {
        await this.ports.obligations.withdraw(answer.entry, 'withdrawn');
      });
      return refused(
        'moved-on',
        `${formatTaskRef({ id: taskId })} is no longer at that question, so nothing was moved`,
      );
    }
    const decision = decide(here, answer);
    if ('code' in decision) return { handled: true, refused: decision };
    const unfit = this.filesRefusal(answer, decision);
    if (unfit !== undefined) return { handled: true, refused: unfit };
    this.answering.add(task.task.id);
    let applied = false;
    try {
      const failed = await this.apply(task, here, decision, answer);
      if (failed !== undefined) return { handled: true, refused: failed };
      this.applied.add(answer.answerId);
      applied = true;
      if (decision.kind === 'option') await this.tellAnswered(task.task, here, decision, answer);
      return { handled: true, applied: true };
    } finally {
      this.answering.delete(task.task.id);
      // Never reconciled here: the ask being answered is still open in Asks, and withdrawing it would wait on the very
      // turn this answer runs in. An applied answer is reconciled from `asks.answered` (`recorded`); a refused one,
      // whose writes from other paths were set aside meanwhile, once Asks has finished with it.
      if (!applied)
        this.afterward(`the ask of ${formatTaskRef(task.task)}`, async () => await this.written(task.task.id));
    }
  }

  /** The ferret of a task whose answer was applied by an earlier try is told what that try did not get to tell. */
  private async tellEarlier(task: GateTask, reference: GateReference, answer: GateAnswer): Promise<void> {
    const gate = gateAt(task, this.ports.lanes, reference.laneId, reference.entry);
    if (gate === undefined) return;
    const decision = decide(gate, answer);
    if ('code' in decision || decision.kind !== 'option') return;
    await this.tellAnswered(task.task, gate, decision, answer);
  }

  /**
   * Asks has recorded an answer to `entry` (`asks.answered`): the task's asks follow it now that the answered one is
   * no longer open. Never rejects.
   */
  async recorded(entry: string): Promise<void> {
    const reference = parseGateReference(entry);
    if (reference !== undefined) await this.written(reference.cardId);
  }

  /**
   * Work that must wait until Asks has finished the answer being applied: started now but never awaited by
   * {@link answer}, so an ask it closes queues behind that answer's turn instead of waiting on it.
   */
  private afterward(what: string, work: () => Promise<void>): void {
    void Promise.resolve()
      .then(work)
      .catch((error: unknown) =>
        this.ports.diagnostics.warn(`${what} could not follow the answer: ${errorText(error)}`),
      );
  }

  /** Brings one task's ask in line with its lane, one pass per task at a time; `true` when it raised a new ask. */
  private async reconcile(task: GateTask, pass?: AsksPass): Promise<boolean> {
    return await serially(this.passes, task.task.id, async () => await this.reconcileAlone(task, pass));
  }

  private async reconcileAlone(boardTask: GateTask, pass?: AsksPass): Promise<boolean> {
    const { task } = boardTask;
    const seen = gateOf(boardTask, this.ports.lanes);
    const asked =
      pass === undefined
        ? await this.ports.obligations.answered(task.id)
        : (pass.answered.get(task.id) ?? new Set<string>());
    const openNow = pass === undefined ? await this.ports.obligations.open(task.id) : (pass.open.get(task.id) ?? []);
    // At a try-it lane the daemon first asks whether there is anything to try (`tryItVerdict`).
    // A gate the owner already answered (a Not yet) is never closed under them: that ask was made, for good.
    const verdict =
      seen === undefined || asked.has(gateReference(seen))
        ? undefined
        : tryItVerdict({ ...task, blockedBy: boardTask.blockedBy, building: boardTask.building }, seen);
    // Nothing to try: the task closes, so what follows is the task as it stands NOW, past that gate.
    const closed =
      seen !== undefined && verdict?.kind === 'nothing' && (await this.closeNothing(boardTask, seen, verdict.why));
    if (verdict?.kind === 'nothing' && !closed) return false;
    const gate = closed ? undefined : seen;
    // Blocked: the task is not ready to try, so nothing is asked, and an ask still waiting for the owner is taken back
    // (the task stays where it is; the next look after it is unblocked asks again).
    const wanted = gate === undefined || verdict?.kind === 'wait' ? undefined : gateReference(gate);
    // Every open ask of this task but the one its lane asks now goes.
    for (const open of openNow) {
      if (open.entry !== wanted) await this.ports.obligations.withdraw(open.entry, 'withdrawn');
    }
    if (gate === undefined || wanted === undefined) return false;
    if (asked.has(wanted)) return false;
    // Already open from the pass's own read: raising would find it and change nothing, after two more scans.
    if (pass !== undefined && openNow.some(open => open.entry === wanted)) return false;
    const ferret = (await this.askersOf(task))[0] ?? task.owner;
    return await this.ports.obligations.raise(taskAskDraft(gate, task, ferret, this.ports.product));
  }

  /**
   * The daemon closes a task with nothing to try, with one plain reason in its history and no question. `true` once the
   * task is closed; `false` when it moved on first (the next look reads it as it is). The task's own write is not a
   * reason to look again, so it is not read as a task moving on while it is written.
   */
  private async closeNothing(task: GateTask, gate: TaskGate, why: string): Promise<boolean> {
    this.answering.add(task.task.id);
    try {
      return await this.ports.board.closeNothingToTry(
        task.task.id,
        { laneId: gate.laneId, entry: gate.entry },
        nothingToTryReason(why),
      );
    } finally {
      this.answering.delete(task.task.id);
    }
  }

  /** The ferrets a task's ask belongs to: the home of its assignee first, then the home of its owner ferret. */
  private async askersOf(task: Pick<Task, 'assignee' | 'owner'>): Promise<readonly string[]> {
    const homes = await Promise.all(
      [effectiveAssignee(task), task.owner].map(async each => await this.ports.homes.of(each).catch(() => each)),
    );
    return [...new Set(homes)];
  }

  /**
   * Where this task's ask is open now, or `undefined` when it is not. A board or Asks that cannot be read THROWS:
   * "not asking" would let a second ask through.
   */
  async asking(taskId: TaskId): Promise<GateAsking | undefined> {
    const task = await this.ports.board.card(taskId);
    const gate = task === undefined ? undefined : gateOf(task, this.ports.lanes);
    if (task === undefined || gate === undefined) return undefined;
    const wanted = gateReference(gate);
    const found = (await this.ports.obligations.open(taskId)).find(each => each.entry === wanted);
    return found === undefined ? undefined : { ferret: found.ferret, id: found.ask };
  }

  /**
   * The sweep for stray and duplicate asks (docs/agenda.md § One ask per thing, in the Board's own terms): an open
   * `task` ask whose task is gone or no longer at that gate is withdrawn; a task with two open asks keeps the one for
   * the gate it is at now (or the newest entry) and the other goes. Raising is idempotent by entry, so a twin of ONE
   * entry cannot exist; this catches the asks of different entries a missed write left behind.
   */
  private async closeStrays(signal?: AbortSignal): Promise<void> {
    const byTask = new Map<TaskId, OpenTaskAskEntry[]>();
    for (const open of await this.ports.obligations.open())
      byTask.set(open.cardId, [...(byTask.get(open.cardId) ?? []), open]);
    if (byTask.size === 0) return;
    // The tasks come from ONE read of the board here, taken AFTER the reconcile above has raised and withdrawn asks (a
    // second whole-board read per sweep, on purpose: the reconcile's list is older, and judging a task that moved since by
    // its old lane would withdraw the live ask of its new gate). It is skipped when no task ask is open. A derivation per
    // task with an open ask would read the whole board each time. A task this read did not have (written since) is looked
    // for on its own.
    const known = new Map((await this.ports.board.cards()).map(each => [each.task.id, each] as const));
    let sinceYield = 0;
    for (const [taskId, opens] of byTask) {
      signal?.throwIfAborted();
      sinceYield += 1;
      if (sinceYield >= PASS_CHUNK) {
        sinceYield = 0;
        await this.ports.yieldToLoop?.();
      }
      const task = known.get(taskId) ?? (await this.ports.board.card(taskId).catch(() => undefined));
      const gate = task === undefined ? undefined : gateOf(task, this.ports.lanes);
      const wanted = gate === undefined ? undefined : gateReference(gate);
      const newest = (entry: string): number => parseGateReference(entry)?.entry ?? 0;
      const keeper =
        wanted !== undefined && opens.some(each => each.entry === wanted)
          ? wanted
          : [...opens].sort((left, right) => newest(right.entry) - newest(left.entry))[0]?.entry;
      for (const open of opens) {
        const stale = task === undefined || gate === undefined || open.entry !== keeper;
        if (stale && !(await this.isBeingAnswered(taskId)))
          await this.ports.obligations.withdraw(open.entry, 'superseded');
      }
    }
  }

  private async isBeingAnswered(taskId: TaskId): Promise<boolean> {
    return this.answering.has(taskId);
  }

  /** Moves the task as the answer says; a refusal when the board would not. */
  private async apply(
    boardTask: GateTask,
    gate: TaskGate,
    decision: Decision,
    answer: GateAnswer,
  ): Promise<GateRefusal | undefined> {
    const { task, laneSet } = boardTask;
    if (decision.kind === 'not-yet') {
      if (decision.words !== undefined) await this.notYet(task, decision.words, answer);
      return undefined;
    }
    if (laneSet === null) return { code: 'not-moved', message: `${formatTaskRef(task)} has no lanes any more` };
    const target = this.ports.lanes.outcomeLane(laneSet, task.workflow, gate.laneId, decision.option.id);
    if (!target.ok) return { code: 'not-moved', message: `${formatTaskRef(task)} was not moved: ${target.message}` };
    const expect: GateExpectation = { laneId: gate.laneId, entry: gate.entry };
    if (decision.option.outcome !== 'reopen-with-ask') {
      return await this.act(
        task.id,
        { action: 'move', to: target.lane.id, reason: gateMoveReason(decision.option) },
        answer,
        expect,
      );
    }
    const words = decision.words ?? '';
    const carried = await this.carried(task, answer);
    if (carried !== undefined && 'code' in carried) return carried;
    // The reopen tells the task's ferret the owner's words; the talk about the rework stays on THIS ask's ledger.
    return await this.act(
      task.id,
      {
        action: 'reopen',
        to: target.lane.id,
        reason: clipAtWord(words, MAX_BOARD_REASON_LENGTH),
        ask: { text: words, source: `owner (ask ${ASK_REFERENCE_SIGIL}${answer.ask.id})` },
        ...(carried === undefined ? {} : { attachments: carried }),
      },
      answer,
      expect,
    );
  }

  /** The task moved on the owner's answer: its ferret is told. A Not good is told by the reopen itself, with the owner's words. */
  private async tellAnswered(
    task: Task,
    gate: TaskGate,
    decision: Extract<Decision, { kind: 'option' }>,
    answer: GateAnswer,
  ): Promise<void> {
    if (decision.option.outcome === 'reopen-with-ask') return;
    const said = decision.note === null ? '' : `: ${decision.note}`;
    await this.ports.words
      .told(
        task,
        `${formatTaskRef(task)}: the owner said ${decision.option.label} on ${ASK_REFERENCE_SIGIL}${answer.ask.id}${said}. Mark ${ASK_REFERENCE_SIGIL}${answer.ask.id} done once nothing more is expected.`,
        `card-ask-${task.id}-${String(gate.entry)}-${answer.answerId}`,
      )
      .catch((error: unknown) =>
        this.ports.diagnostics.warn(`could not tell ${formatTaskRef(task)}'s ferret: ${errorText(error)}`),
      );
  }

  /** Files come only with a Not good, from this ask's own ferret, and only where this daemon can carry them. */
  private filesRefusal(answer: GateAnswer, decision: Decision): GateRefusal | undefined {
    const files = answer.attachments;
    if (files === undefined) return undefined;
    if (decision.kind !== 'option' || decision.option.outcome !== 'reopen-with-ask') {
      return {
        code: 'invalid',
        message: `only a Not good takes files, and ${ASK_REFERENCE_SIGIL}${answer.ask.id} was answered otherwise`,
      };
    }
    if (files.from !== answer.ask.ferret) {
      return {
        code: 'invalid',
        message: `the files for ${ASK_REFERENCE_SIGIL}${answer.ask.id} must be uploaded to the ferret it is on`,
      };
    }
    if (this.ports.files === undefined) {
      return {
        code: 'invalid',
        message: 'this daemon cannot carry files with an answer (update it: fy daemon update)',
      };
    }
    return undefined;
  }

  /**
   * The answer's files, moved to the task's ferret BEFORE the board is touched, so a file that cannot be carried
   * leaves the task where it is. The reopen then names them where the ferret holds them.
   */
  private async carried(task: Task, answer: GateAnswer): Promise<BoardReopenAttachments | GateRefusal | undefined> {
    const files = answer.attachments;
    if (files === undefined || this.ports.files === undefined) return undefined;
    const to = effectiveAssignee(task);
    try {
      return { from: to, ids: [...(await this.ports.files.carry(files.from, to, files.ids))] };
    } catch (error) {
      return {
        code: 'not-moved',
        message: `${formatTaskRef(task)} was not moved: a file could not be carried to its ferret: ${errorText(error)}`,
        retry: true,
      };
    }
  }

  /** "Not yet" with words: kept on the task as the owner's, and told to its ferret. The task stays where it is. */
  private async notYet(task: Task, words: string, answer: GateAnswer): Promise<void> {
    const source = `owner (ask ${ASK_REFERENCE_SIGIL}${answer.ask.id})`;
    // Kept once two ways: the write is keyed by the answer's id in the card database (a replay of THIS answer finds its first
    // write), and the same words from this ask are not added again under another id (a second tap, `fy agenda answer`).
    const kept = task.clarifications.some(note => note.source === source && note.text === words);
    const refusal = kept ? undefined : await this.act(task.id, { action: 'clarify', text: words, source }, answer);
    if (refusal !== undefined)
      this.ports.diagnostics.warn(`the owner's words on ${formatTaskRef(task)} were not kept: ${refusal.message}`);
    await this.ports.words
      .told(
        task,
        `${formatTaskRef(task)}: the owner is not ready to move it on yet: ${words}`,
        `gate-not-yet-${task.id}-${answer.answerId}`,
      )
      .catch((error: unknown) =>
        this.ports.diagnostics.warn(`could not tell ${formatTaskRef(task)}'s ferret: ${errorText(error)}`),
      );
  }

  /**
   * One board act as the owner, once per answer (the answer's id is the request id). The board's own refusal, made before
   * anything was written, is a gate refusal; any other failure is an UNKNOWN outcome (the write may have committed) and
   * throws, so the answer stays owed and is tried again, finding its first write.
   */
  private async act(
    id: TaskId,
    request: TaskActionRequest,
    answer: GateAnswer,
    expect?: GateExpectation,
  ): Promise<GateRefusal | undefined> {
    try {
      await this.ports.board.act(id, request, answer.caller, expect, `${GATE_ANSWER_REQUEST}${answer.answerId}`);
      return undefined;
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      // The board's own verdict is final; a lost race wrote nothing and may clear by itself.
      return {
        code: 'not-moved',
        message: `${formatTaskRef({ id })} was not moved: ${errorText(error)}`,
        ...(error.code === 'version-conflict' ? { retry: true as const } : {}),
      };
    }
  }
}

/** What the owner's answer means on this gate. */
type Decision =
  | {
      readonly kind: 'option';
      readonly option: TaskGateOption;
      readonly note: string | null;
      readonly words?: string;
    }
  | { readonly kind: 'not-yet'; readonly note: string | null; readonly words?: string };

const refused = (code: GateRefusal['code'], message: string): GateAnswerOutcome => ({
  handled: true,
  refused: { code, message },
});

/**
 * Reads the answer against the gate: a chosen label is its option (or "Not yet"); the owner's own words alone (no
 * choice) are the gate's Not good. Reopen-with-ask needs words, from the note or the answer.
 */
const decide = (gate: TaskGate, answer: GateAnswer): Decision | GateRefusal => {
  const note = answer.text?.trim() ?? '';
  const words = (text: string): { readonly words?: string } => (text === '' ? {} : { words: text });
  if (answer.choice === undefined) {
    const option = gateReopenOption(gate);
    if (option === undefined || note === '') {
      return {
        code: 'invalid',
        message: `${ASK_REFERENCE_SIGIL}${answer.ask.id} is answered with one of its options: ${gate.options.map(each => each.label).join(', ')}`,
      };
    }
    return { kind: 'option', option, note: null, ...words(note) };
  }
  const choice = gateChoice(gate, answer.choice);
  if (choice.kind === 'unknown') {
    return { code: 'invalid', message: `${ASK_REFERENCE_SIGIL}${answer.ask.id} has no option ${answer.choice}` };
  }
  if (choice.kind === 'not-yet') return { kind: 'not-yet', note: note === '' ? null : note, ...words(note) };
  if (choice.option.outcome === 'reopen-with-ask' && note === '') {
    return {
      code: 'invalid',
      message: `say what is not good: ${choice.option.label} needs your words, and the ferret gets them`,
    };
  }
  return { kind: 'option', option: choice.option, note: note === '' ? null : note, ...words(note) };
};
