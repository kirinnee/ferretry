/**
 * THE BOARD SWEEP: the board's own tick (`board-design.md` §3.3 nudges, §2.7 unblocks). Owned by the
 * board, not the Warden: it is about tasks, and a task's ferret may be perfectly healthy while the task
 * goes stale.
 *
 * Each tick reads the board once, compares it with what the last tick saw ({@link SweepMemory}, a small
 * state file that survives restarts) and sends only what somebody has to ACT on, through the ordinary
 * send path, as a plain sentence. Who sent it is the queue item's metadata (`QueuedMessage.by`, which the
 * app shows as "Ferretry · Board"), never text in the message:
 *
 * 1. **A stale task's ferret is nudged**: `&F412 has had no activity for 3h in Implement. Move it, note
 *    why, block it, or drop it.` The assignee while it is alive; else the nearest live lead above it; the
 *    task's OWNER (its creator) only when nobody in that line is left, and an interactive session last of all
 *    ({@link noticeRecipient}). At most once per task per its lane's stale threshold whoever it goes to; never
 *    to a session that declared a wait; never for a waiting task (a waiting task is not stale, by
 *    derivation).
 * 2. **A dependent task's assignee is told it can go ahead** once its last blocker ships:
 *    `&F20 can go ahead: &F18 merged.` Nobody else is.
 *
 * NO NEWS. A task's move, block, drop, reopen or done is never typed into anybody's chat — not the
 * lead's, not alone, and not in any digest: the owner's "no batched digest" rule (2026-10-30: "there should
 * not be any append or prepend on any feature") still holds for everything the board, and every other part
 * of Ferretry, sends. The one digest the owner has allowed (2026-11-03) is for FERRET messages that a
 * ferret labelled `fyi` (`fy send --kind fyi`), which the queue holds and delivers together with the
 * receiver's other pending ferret messages (docs/message-delivery.md § Labels and combined delivery). A
 * board message is the daemon's, never labelled, and never held. The ferret that finished tells its lead in
 * its own words, the board shows the state, and the task's history keeps every event.
 *
 * 3. **A task whose ferret ended goes back to its lead**: an open task in a working lane (`active`),
 *    whose assignee is gone for longer than the grace, is assigned to the nearest live ancestor of that ferret,
 *    with `returned to <lead>: <ferret> finished` in its history (docs/board.md § A finished helper's task goes
 *    back to its lead).
 *
 * The first sight of a task is a baseline: a daemon that boots onto a board with a thousand tasks says
 * nothing about any of them.
 *
 * {@link planSweep} is pure; {@link BoardSweep} does the IO through its ports.
 */
import {
  type TaskId,
  type TaskRef,
  type TaskView,
  formatTaskRef,
  type SweepFile,
  workLaneName,
} from '../../../contract/index.ts';
import {
  taskStaleAfterMs,
  presenceOf,
  type FerretLivenessGuard,
  type FerretLivenessSource,
  type FerretRoster,
} from './activity.ts';
import { effectiveAssignee } from './authority.ts';
import { blockerDone, taskCategory } from './graph.ts';
import { noticeRecipient } from './notice-route.ts';
import { lineageThrough, returnTarget } from './return-to-lead.ts';
import type { BoardClock, BoardDiagnostics } from './ports.ts';

/** How often the daemon sweeps the board. */
export const BOARD_SWEEP_INTERVAL_MS = 60_000;

type TaskMark = SweepFile['seen'][string];
export type SweepMemory = SweepFile;

export const EMPTY_SWEEP_MEMORY: SweepMemory = { format: 1, sweptAt: null, nudged: {}, seen: {} };

/**
 * A message to send: one queued message to one ferret about one task. `stale` is throttled by the task's
 * lane threshold; `unblocked` is said once, when the last blocker ships.
 */
interface BoardNudge {
  readonly kind: 'stale' | 'unblocked';
  readonly cardId: TaskId;
  readonly ferret: string;
  readonly message: string;
}

export interface SweepPlan {
  /** The memory to keep, before any nudge is recorded as sent. */
  readonly memory: SweepMemory;
  readonly nudges: readonly BoardNudge[];
  /** The open tasks whose ferret ended and that have a live lead above it: they go back to that lead. */
  readonly returns: readonly TaskReturn[];
  /** Reminders whose task is no longer open and stale: any still waiting in the ferret's queue is taken back. */
  readonly withdrawals: readonly Withdrawal[];
}

/** One reminder to take back: `ferret`'s queue may still hold the one it was sent about `cardId`. */
interface Withdrawal {
  readonly cardId: TaskId;
  readonly ferret: string;
}

/** One task going back: to `lead`, because `from` (its ferret) ended. */
interface TaskReturn {
  readonly id: TaskId;
  readonly lead: string;
  readonly from: string;
}

export interface SweepBoard {
  readonly views: readonly TaskView[];
}

// ---------------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------------

/** An idle span the way the owner reads it: `14m`, `3h`, `4d`. */
export const formatIdle = (ms: number): string => {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
};

/** The nudge a stale task's ferret is sent. */
export const nudgeMessage = (task: Pick<TaskView, 'id'>, idleMs: number, lane: string): string =>
  `${formatTaskRef(task)} has had no activity for ${formatIdle(idleMs)} in ${lane}. Note why, block it, or drop it.`;

/** What a dependent task's assignee is told once its last blocker ships: `&F20 can go ahead: &F18 merged.` */
const unblockedMessage = (task: Pick<TaskView, 'id'>, shipped: readonly string[]): string =>
  `${formatTaskRef(task)} can go ahead: ${shipped.join(', ')}.`;

const refKey = (ref: TaskRef): string => `${ref.machineId ?? ''}/${ref.id}`;

// ---------------------------------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------------------------------

const isOpen = (view: TaskView): boolean => view.dropped === null && taskCategory(view) !== 'closed';

/** The task a ref names on this task's own machine; `undefined` for one elsewhere or not here. */
const localView = (
  view: Pick<TaskView, 'machineId'>,
  ref: TaskRef,
  byId: ReadonlyMap<TaskId, TaskView>,
): TaskView | undefined =>
  ref.machineId === undefined || ref.machineId === view.machineId ? byId.get(ref.id) : undefined;

/** The blockers that left `previous` because they shipped, as `&F18 merged`. */
const shippedBlockers = (
  view: TaskView,
  previous: readonly string[],
  byId: ReadonlyMap<TaskId, TaskView>,
): readonly string[] => {
  const words: string[] = [];
  for (const dependency of view.dependsOn) {
    if (
      dependency.override !== undefined ||
      dependency.freedAt !== undefined ||
      !previous.includes(refKey(dependency.task))
    )
      continue;
    const blocker = localView(view, dependency.task, byId);
    if (blocker === undefined) continue;
    if (!blockerDone(blocker, dependency.until, blocker.shippedIn !== null, dependency.freedBy)) continue;
    words.push(`${formatTaskRef(blocker)} ${workLaneName(blocker.laneId).toLowerCase()}`);
  }
  return words;
};

/**
 * Who a task's go-ahead is for, or `null`: its assignee, when its last blocker SHIPPED since `mark` (one
 * that left without shipping — a dependency dropped, an override — is no news) and it is alive to act.
 */
const unblockNudge = (
  view: TaskView,
  mark: TaskMark | undefined,
  byId: ReadonlyMap<TaskId, TaskView>,
  roster: FerretRoster,
): BoardNudge | null => {
  if (mark === undefined || mark.blockedBy.length === 0 || view.blockedBy.length > 0) return null;
  const shipped = shippedBlockers(view, mark.blockedBy, byId);
  const assignee = effectiveAssignee(view);
  if (shipped.length === 0 || presenceOf(roster, assignee) !== 'alive') return null;
  return { kind: 'unblocked', cardId: view.id, ferret: assignee, message: unblockedMessage(view, shipped) };
};

/**
 * Who a stale task's nudge goes to, or `null` when nobody should be nudged now: the task's assignee while it is
 * alive, else the nearest live lead above it, the task's owner only when nobody in that line is left
 * ({@link noticeRecipient}). A session that declared a wait is never nudged, and nobody is nudged in its place.
 */
export const nudgeRecipient = (view: TaskView, roster: FerretRoster): string | null => {
  const recipient = noticeRecipient(roster, view);
  return recipient === null || recipient.session.declaredWait ? null : recipient.ferret;
};

/** One tick's decisions. Pure. */
/** `dispatching` is the effective `work.dispatch` switch: while it is off the sweep handles every ended helper, as it did before dispatch existed. */
export const planSweep = (
  memory: SweepMemory,
  board: SweepBoard,
  roster: FerretRoster,
  now: string,
  dispatching = false,
): SweepPlan => {
  const nowMs = Date.parse(now);
  const byId = new Map(board.views.map(view => [view.id, view]));
  const seen: Record<string, TaskMark> = {};
  const nudged: Record<string, string> = {};
  const reminded: Record<string, string> = {};
  const withdrawals: Withdrawal[] = [];
  for (const [id, ferret] of Object.entries(memory.reminded ?? {})) {
    const view = byId.get(id as TaskId);
    // A reminder says "no activity": once the task closed, was dropped or moved again it is no longer true.
    if (view !== undefined && isOpen(view) && view.activity === 'stale') reminded[id] = ferret;
    else withdrawals.push({ cardId: id as TaskId, ferret });
  }
  const nudges: BoardNudge[] = [];
  const returns: TaskReturn[] = [];
  for (const view of board.views) {
    if (!isOpen(view)) continue;
    const lead = returnTarget(view, taskCategory(view), roster, nowMs, dispatching);
    if (lead !== null) {
      returns.push({ id: view.id, lead, from: effectiveAssignee(view) });
      continue;
    }
    const unblocked = unblockNudge(view, memory.seen[view.id], byId, roster);
    if (unblocked !== null) nudges.push(unblocked);
    seen[view.id] = { blockedBy: view.blockedBy.map(refKey) };
    const last = memory.nudged[view.id];
    if (last !== undefined) nudged[view.id] = last;
    if (view.activity !== 'stale') continue;
    const staleAfter = taskStaleAfterMs(view);
    if (staleAfter === null || (last !== undefined && nowMs - Date.parse(last) < staleAfter)) continue;
    const ferret = nudgeRecipient(view, roster);
    if (ferret === null) continue;
    const idle = nowMs - Date.parse(view.lastTouchedAt ?? view.createdAt);
    nudges.push({
      kind: 'stale',
      cardId: view.id,
      ferret,
      message: nudgeMessage(view, idle, workLaneName(view.laneId)),
    });
  }
  return { memory: { format: 1, sweptAt: now, nudged, seen, reminded }, nudges, returns, withdrawals };
};

// ---------------------------------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------------------------------

/** The sweep's memory, as a durable document. */
export interface SweepMemoryStore {
  /** The memory as last written; {@link EMPTY_SWEEP_MEMORY} when there is none or it is damaged. */
  read(): Promise<SweepMemory>;
  write(memory: SweepMemory): Promise<void>;
}

/** Queues a message to a session through the ordinary send path, as the board's. */
interface BoardNudgeSender {
  /**
   * `kind` lets a sender treat a stale nudge (already routed to its recipient) apart from a go-ahead. A stale one is a
   * REMINDER: one key per task (`cardId`), so it replaces the task's reminder still waiting in the queue.
   */
  send(ferret: string, message: string, kind: BoardNudge['kind'], cardId: TaskId): Promise<void>;
  /**
   * Takes back the task's reminder if it is still waiting in the ferret's queue; resolves when none is (never one already
   * delivered, never any other message). Rejects only when the queue could not be read or changed. Optional: a test board has none.
   */
  withdraw?(ferret: string, cardId: TaskId): Promise<void>;
}

export interface BoardSweepPorts {
  readonly board: {
    sweepBoard(signal?: AbortSignal): Promise<SweepBoard>;
    /** Whether dispatch is on (`work.dispatch`): only then does the scheduler own the holder of a Work task at work. Optional: a test board is off. */
    schedulerOwns?(): boolean;
    /**
     * Hands a task whose ferret ended to its live lead; `true` when it moved. `settle` holds the standing of the
     * sessions the return rests on and hands the task's write a fresh roster of them (see {@link FerretLivenessGuard}).
     */
    returnToLead(
      id: TaskId,
      plan: { readonly lead: string; readonly from: string },
      settle: <T>(work: (fresh: FerretRoster) => Promise<T>) => Promise<T>,
      cause?: string,
    ): Promise<boolean>;
  };
  readonly sessions: FerretLivenessSource;
  readonly guard: FerretLivenessGuard;
  /** Keeps the stacked tasks' waits and retarget notes (`work/stack-keeper.ts`); optional so a test board need not. */
  readonly stack?: { tick(signal?: AbortSignal): Promise<void> };
  /** Wakes the snoozed tasks whose time or event has come. */
  readonly snoozes?: { tick(signal?: AbortSignal): Promise<unknown> };
  readonly memory: SweepMemoryStore;
  readonly nudges: BoardNudgeSender;
  readonly clock: BoardClock;
  readonly diagnostics: BoardDiagnostics;
}

/** What one tick did: the stale tasks nudged, the tasks whose assignee was told to go ahead, and the tasks handed back to a lead. */
export interface SweepReport {
  readonly nudged: readonly TaskId[];
  readonly unblocked: readonly TaskId[];
  readonly returned: readonly TaskId[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The sweep, one tick at a time. A tick that overlaps a running one does nothing. A nudge is recorded
 * only once it was sent; a go-ahead that could not be sent keeps the task's previous mark, so the next
 * tick says it again. A failure is reported and the rest of the tick goes on.
 */
export class BoardSweep {
  private running = false;

  constructor(private readonly ports: BoardSweepPorts) {}

  /** A stopped tick (`signal`) ends at the next read or task instead of finishing the board. */
  async tick(signal?: AbortSignal): Promise<SweepReport> {
    if (this.running) return { nudged: [], unblocked: [], returned: [] };
    this.running = true;
    try {
      return await this.sweep(signal);
    } finally {
      this.running = false;
    }
  }

  private async withdraw(ferret: string, cardId: TaskId): Promise<void> {
    await this.ports.nudges.withdraw?.(ferret, cardId);
  }

  private async sweep(signal?: AbortSignal): Promise<SweepReport> {
    const [memory, board, roster] = await Promise.all([
      this.ports.memory.read(),
      this.ports.board.sweepBoard(signal),
      this.ports.sessions.roster(),
    ]);
    signal?.throwIfAborted();
    const now = this.ports.clock.now();
    const plan = planSweep(memory, board, roster, now, this.ports.board.schedulerOwns?.() === true);
    const nudged: TaskId[] = [];
    const unblocked: TaskId[] = [];
    const seen = { ...plan.memory.seen };
    const reminded: Record<string, string> = { ...plan.memory.reminded };
    // First: a reminder taken back that could not be stays recorded, so the next tick tries again.
    for (const { cardId, ferret } of plan.withdrawals) {
      signal?.throwIfAborted();
      await this.withdraw(ferret, cardId).catch((error: unknown) => {
        reminded[cardId] = ferret;
        this.ports.diagnostics.warn(
          `could not take back the reminder of &${cardId} from ${ferret}: ${messageOf(error)}`,
        );
      });
    }
    for (const nudge of plan.nudges) {
      signal?.throwIfAborted();
      const prior = nudge.kind === 'stale' ? reminded[nudge.cardId] : undefined;
      // The reminder moved to another ferret: the old one's is taken back, so a task has at most one waiting.
      if (prior !== undefined && prior !== nudge.ferret)
        await this.withdraw(prior, nudge.cardId).catch((error: unknown) =>
          this.ports.diagnostics.warn(
            `could not take back the reminder of &${nudge.cardId} from ${prior}: ${messageOf(error)}`,
          ),
        );
      await this.ports.nudges.send(nudge.ferret, nudge.message, nudge.kind, nudge.cardId).then(
        () => {
          if (nudge.kind === 'stale') reminded[nudge.cardId] = nudge.ferret;
          (nudge.kind === 'stale' ? nudged : unblocked).push(nudge.cardId);
        },
        (error: unknown) => {
          const previous = memory.seen[nudge.cardId];
          if (nudge.kind === 'unblocked' && previous !== undefined) seen[nudge.cardId] = previous;
          this.ports.diagnostics.warn(`could not nudge ${nudge.ferret} about &${nudge.cardId}: ${messageOf(error)}`);
        },
      );
    }
    const returned: TaskId[] = [];
    for (const { id, lead, from } of plan.returns) {
      const line = lineageThrough(roster, from, lead);
      if (line === null) continue;
      await this.ports.board
        .returnToLead(id, { lead, from }, async work => await this.ports.guard.settled(line, work), `sweep:${now}`)
        .then(
          done => {
            if (done) returned.push(id);
          },
          (error: unknown) => this.ports.diagnostics.warn(`could not return &${id} to ${lead}: ${messageOf(error)}`),
        );
    }
    await this.ports.stack?.tick(signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      this.ports.diagnostics.warn(`could not keep the stacked tasks: ${messageOf(error)}`);
    });
    await this.ports.snoozes?.tick(signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      this.ports.diagnostics.warn(`could not look at the snoozed tasks: ${messageOf(error)}`);
    });
    const marks = Object.fromEntries(nudged.map(id => [id, now]));
    await this.ports.memory.write({ ...plan.memory, seen, reminded, nudged: { ...plan.memory.nudged, ...marks } });
    return { nudged, unblocked, returned };
  }
}
