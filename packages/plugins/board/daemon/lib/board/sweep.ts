/**
 * THE BOARD SWEEP: the board's own tick. Owned by the board, not the Warden: it is about tasks.
 *
 * THE BOARD MOVES NOTHING BY ITSELF (one exception, the planner's: under a limit the owner set, a task at work waits for a free slot and goes
 * on by itself). A tick changes no task and reminds nobody by the clock. It reads the board once, compares it
 * with what the last tick saw ({@link SweepMemory}, a small state file that survives restarts) and says two things, each once:
 *
 * 1. **A task's lead is told that it can go ahead** once its last blocker ships: `&F20 can go ahead: &F18 merged.` A lead that rests is
 *    woken for it, and the work begins by its word.
 * 2. **A task's lead is told that the ferret on it has ended** while the task is still being worked. The task stays with that ferret
 *    until its lead takes it or hands it on (docs/board.md § A helper has ended). One that said done has told its lead itself.
 *
 * NO NEWS. A task's move, block, drop, reopen or done is never typed into anybody's chat: not the lead's, not alone, and not in any
 * digest. The board shows the state, and the task's history keeps every event.
 *
 * The first sight of a task is a baseline: a daemon that boots onto a board with a thousand tasks says nothing about any blocker of
 * them that shipped before.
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
import type { FerretLivenessSource, FerretRoster } from './activity.ts';
import { blockerDone, taskCategory } from './graph.ts';
import { type LeftWith, leftWith } from './helper-ended.ts';
import type { BoardClock, BoardDiagnostics } from './ports.ts';
import { rank, standsAt } from '../work/step-back.ts';

/** How often the daemon sweeps the board. */
export const BOARD_SWEEP_INTERVAL_MS = 60_000;

type TaskMark = SweepFile['seen'][string];
export type SweepMemory = SweepFile;

export const EMPTY_SWEEP_MEMORY: SweepMemory = { format: 1, sweptAt: null, nudged: {}, seen: {} };

/** The go-ahead of one task, said once, when its last blocker ships. */
interface GoAhead {
  readonly cardId: TaskId;
  /** The ferret that owns the task. */
  readonly lead: string;
  readonly message: string;
  /** The same telling has the same key, also when a tick says it again. */
  readonly key: string;
}

export interface SweepPlan {
  /** The memory to keep, before anything is recorded as said. */
  readonly memory: SweepMemory;
  readonly goAheads: readonly GoAhead[];
  /** The tasks an ended ferret left behind, whose lead has not been told yet. */
  readonly left: readonly LeftWith[];
}

export interface SweepBoard {
  readonly views: readonly TaskView[];
}

// ---------------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------------

/** What the lead of a task is told once its last blocker ships: `&F20 can go ahead: &F18 merged.`, with its own next move when the work has not begun. */
const unblockedMessage = (task: Pick<TaskView, 'id' | 'work' | 'history'>, shipped: readonly string[]): string =>
  `${formatTaskRef(task)} can go ahead: ${shipped.join(', ')}${rank(standsAt(task)) < rank('work') ? ` (next: fy task stage ${task.id} work)` : ''}.`;

/** One telling per task and ended ferret. */
const toldKey = (behind: LeftWith): string => `${behind.task.id}:${behind.ferret}`;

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
 * The go-ahead of a task, or `null`: for its lead, when its last blocker SHIPPED since `mark` (one that left without shipping,
 * a dependency dropped or an override, is no news).
 */
const goAhead = (view: TaskView, memory: SweepMemory, byId: ReadonlyMap<TaskId, TaskView>): GoAhead | null => {
  const mark = memory.seen[view.id];
  if (mark === undefined || mark.blockedBy.length === 0 || view.blockedBy.length > 0) return null;
  const shipped = shippedBlockers(view, mark.blockedBy, byId);
  if (shipped.length === 0) return null;
  return {
    cardId: view.id,
    lead: view.owner,
    message: unblockedMessage(view, shipped),
    key: `go-ahead.${view.id}.${memory.sweptAt ?? ''}`,
  };
};

/** One tick's decisions. Pure. `dispatching` is the effective `work.dispatch` switch: while it is on, the scheduler looks after an ended holder itself. */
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
  const told: Record<string, string> = {};
  const goAheads: GoAhead[] = [];
  const left: LeftWith[] = [];
  for (const view of board.views) {
    if (!isOpen(view)) continue;
    const go = goAhead(view, memory, byId);
    if (go !== null) goAheads.push(go);
    seen[view.id] = { blockedBy: view.blockedBy.map(refKey) };
    const behind = leftWith(view, roster, nowMs, dispatching);
    if (behind === null) continue;
    const at = memory.nudged[toldKey(behind)];
    if (at === undefined) left.push(behind);
    else told[toldKey(behind)] = at;
  }
  return { memory: { format: 1, sweptAt: now, nudged: told, seen }, goAheads, left };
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

export interface BoardSweepPorts {
  readonly board: {
    sweepBoard(signal?: AbortSignal): Promise<SweepBoard>;
    /** Whether dispatch is on (`work.dispatch`): only then does the scheduler own the holder of a Work task at work. Optional: a test board is off. */
    schedulerOwns?(): boolean;
  };
  readonly sessions: FerretLivenessSource;
  /** Keeps the stacked tasks' waits and retarget notes (`work/stack-keeper.ts`); optional so a test board need not. */
  readonly stack?: { tick(signal?: AbortSignal): Promise<void> };
  readonly memory: SweepMemoryStore;
  readonly tell: {
    /** Tells the lead of a task that it can go ahead, and wakes one that rests. */
    goAhead(go: GoAhead): Promise<void>;
    /** Tells the lead of a task that the ferret on it has ended. */
    left(behind: LeftWith): Promise<void>;
  };
  readonly clock: BoardClock;
  readonly diagnostics: BoardDiagnostics;
}

/** What one tick said: the tasks whose lead was told that they can go ahead, and the tasks whose lead was told that their ferret has ended. */
export interface SweepReport {
  readonly unblocked: readonly TaskId[];
  readonly left: readonly TaskId[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The sweep, one tick at a time. A tick that overlaps a running one does nothing. What could not be said is not remembered as
 * said, so the next tick says it again. A failure is reported and the rest of the tick goes on.
 */
export class BoardSweep {
  private running = false;

  constructor(private readonly ports: BoardSweepPorts) {}

  /** A stopped tick (`signal`) ends at the next read or task instead of finishing the board. */
  async tick(signal?: AbortSignal): Promise<SweepReport> {
    if (this.running) return { unblocked: [], left: [] };
    this.running = true;
    try {
      return await this.sweep(signal);
    } finally {
      this.running = false;
    }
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
    const unblocked: TaskId[] = [];
    const seen = { ...plan.memory.seen };
    for (const go of plan.goAheads) {
      signal?.throwIfAborted();
      try {
        await this.ports.tell.goAhead(go);
        unblocked.push(go.cardId);
      } catch (error) {
        const previous = memory.seen[go.cardId];
        if (previous !== undefined) seen[go.cardId] = previous;
        this.ports.diagnostics.warn(`could not tell ${go.lead} about &${go.cardId}: ${messageOf(error)}`);
      }
    }
    const left: TaskId[] = [];
    const told: Record<string, string> = { ...plan.memory.nudged };
    for (const behind of plan.left) {
      signal?.throwIfAborted();
      try {
        await this.ports.tell.left(behind);
        told[toldKey(behind)] = now;
        left.push(behind.task.id);
      } catch (error) {
        this.ports.diagnostics.warn(`could not say that &${behind.task.id} was left: ${messageOf(error)}`);
      }
    }
    await this.ports.stack?.tick(signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      this.ports.diagnostics.warn(`could not keep the stacked tasks: ${messageOf(error)}`);
    });
    await this.ports.memory.write({ ...plan.memory, seen, nudged: told });
    return { unblocked, left };
  }
}
