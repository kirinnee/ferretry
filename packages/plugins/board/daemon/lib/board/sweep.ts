/**
 * THE BOARD SWEEP: the board's own tick. Owned by the board, not the Warden: it is about tasks.
 *
 * THE BOARD MOVES NOTHING BY ITSELF (the planner does under a limit the owner set, or with dispatch on: docs/board.md). A tick changes no task and reminds nobody by the clock. It reads the board once, compares it
 * with what the last tick saw ({@link SweepMemory}, a small state file that survives restarts) and says three things, each once:
 *
 * 1. **A task's lead is told that it can go ahead** once its last blocker ships: `&F20 can go ahead: &F18 merged.` A lead that rests is
 *    woken for it, and the work begins by its word. It is said at that moment ({@link BoardSweep.atOnce}); the tick finds what was missed.
 *    A task that waits on something else too (it is snoozed, the owner decides) is told once that is over.
 * 2. **A task's lead is told that the ferret on it has ended** while the task is still being worked. The task stays with that ferret
 *    until its lead takes it or hands it on (docs/board.md § A helper has ended). One that said done has told its lead itself.
 *
 * 3. **A task's lead is told that a time it named has come**: the end of a snooze, or the date on a wait that is still open. A lead that
 *    rests is woken for it. The wait stays until its lead ends it.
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
  type NonCardBlock,
  SNOOZED_KIND,
  type TaskId,
  type TaskRef,
  type TaskView,
  formatTaskRef,
  isNonCardOpen,
  heldByWorld,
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

/** One thing said once to the lead of a task: that it can go ahead, or that a time it named has come. */
interface GoAhead {
  readonly cardId: TaskId;
  /** The ferret that owns the task. */
  readonly lead: string;
  /** The ferret that holds it (its assignee), when there is one: the one whose own work waits. */
  readonly holder: string | null;
  readonly message: string;
  /** The same telling has the same key, also when a tick says it again. */
  readonly key: string;
}

/** A time named on a wait that has come while the wait is still open. */
interface Due extends GoAhead {
  /** What is remembered of it, so that it is said once. */
  readonly mark: string;
}

export interface SweepPlan {
  /** The memory to keep, before anything is recorded as said. */
  readonly memory: SweepMemory;
  readonly goAheads: readonly GoAhead[];
  /** The times that have come and that nobody was told of yet. */
  readonly due: readonly Due[];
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

/** What the lead of a task is told when the time on a wait of it has come. */
const dueMessage = (
  task: TaskView,
  wait: Pick<NonCardBlock, 'kind'> & { readonly note?: string | undefined },
  on?: TaskRef,
): string => {
  const why = wait.note === undefined ? '' : `: ${wait.note}`;
  if (wait.kind !== SNOOZED_KIND)
    return `${formatTaskRef(task)} still waits${on === undefined ? ` (${wait.kind})` : ` on ${formatTaskRef(on)}`}${why}. You asked to hear of it now.`;
  const others =
    task.blockedBy.length === 0 ? '' : ` It still waits on ${task.blockedBy.map(formatTaskRef).join(', ')}.`;
  return `${formatTaskRef(task)} was snoozed until now${why} (next: fy task unblock ${task.id} --kind ${SNOOZED_KIND}).${others}`;
};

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

/** Whether a time named on a wait has come. */
const come = (nudgeAt: string | undefined, now: string): nudgeAt is string =>
  nudgeAt !== undefined && Date.parse(nudgeAt) <= Date.parse(now);

/** Every wait of `view` whose named time has come while it is still open. */
const dueWaits = (view: TaskView, now: string): readonly Due[] => {
  const due = (nudgeAt: string, on: string, message: string): Due => ({
    cardId: view.id,
    lead: view.owner,
    holder: view.assignee,
    message,
    key: `due.${view.id}.${on}.${nudgeAt}`,
    mark: `${view.id}:due:${on}:${nudgeAt}`,
  });
  const world = (view.worldBlocks ?? []).flatMap(wait =>
    isNonCardOpen(wait) && come(wait.nudgeAt, now) ? [due(wait.nudgeAt, wait.kind, dueMessage(view, wait))] : [],
  );
  const stillWaits = new Set(view.blockedBy.map(refKey));
  const tasks = view.dependsOn.flatMap(wait =>
    stillWaits.has(refKey(wait.task)) && come(wait.nudgeAt, now)
      ? [due(wait.nudgeAt, wait.task.id, dueMessage(view, { kind: wait.until, note: wait.note }, wait.task))]
      : [],
  );
  return [...world, ...tasks];
};

/**
 * The go-ahead of a task, or `null`: for its lead, when its last blocker SHIPPED since the last look (one that left without shipping,
 * a dependency dropped or an override, is no news) and nothing else holds it.
 */
const goAhead = (
  view: TaskView,
  waited: readonly string[],
  held: boolean,
  sweptAt: string | null,
  byId: ReadonlyMap<TaskId, TaskView>,
): GoAhead | null => {
  if (waited.length === 0 || view.blockedBy.length > 0 || held) return null;
  const shipped = shippedBlockers(view, waited, byId);
  if (shipped.length === 0) return null;
  return {
    cardId: view.id,
    lead: view.owner,
    holder: view.assignee,
    message: unblockedMessage(view, shipped),
    key: `go-ahead.${view.id}.${sweptAt ?? ''}`,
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
  const due: Due[] = [];
  const left: LeftWith[] = [];
  for (const view of board.views) {
    if (!isOpen(view)) continue;
    const waited = memory.seen[view.id]?.blockedBy ?? [];
    const held = heldByWorld(view, nowMs);
    const go = goAhead(view, waited, held, memory.sweptAt, byId);
    if (go !== null) goAheads.push(go);
    // While something else holds it, what has shipped meanwhile is kept: it is said with the go-ahead.
    const kept = held ? waited : [];
    seen[view.id] = { blockedBy: [...new Set([...kept, ...view.blockedBy.map(refKey)])] };
    for (const time of dueWaits(view, now)) {
      const at = memory.nudged[time.mark];
      if (at === undefined) due.push(time);
      else told[time.mark] = at;
    }
    const behind = leftWith(view, roster, nowMs, dispatching);
    if (behind === null) continue;
    const at = memory.nudged[toldKey(behind)];
    if (at === undefined) left.push(behind);
    else told[toldKey(behind)] = at;
  }
  return { memory: { format: 1, sweptAt: now, nudged: told, seen }, goAheads, due, left };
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
    /** The ONE ferret that hears that this task can go ahead (`whoHears`; its holder when an automatic one waits on it); `undefined`: nobody. */
    hearerOf(go: GoAhead): Promise<string | undefined>;
    /** Tells `to` what can go ahead now (one message for all of it), and wakes one that rests and the owner did not stop. */
    goAhead(to: string, goes: readonly GoAhead[]): Promise<void>;
    /** Tells the lead of a task that a time it named has come, and wakes one that rests. */
    due(time: Due): Promise<void>;
    /** Tells the lead of a task that the ferret on it has ended. */
    left(behind: LeftWith): Promise<void>;
  };
  readonly clock: BoardClock;
  readonly diagnostics: BoardDiagnostics;
}

/** What one tick said: the tasks whose lead was told that they can go ahead, that a time has come, and that their ferret has ended. */
export interface SweepReport {
  readonly unblocked: readonly TaskId[];
  readonly due: readonly TaskId[];
  readonly left: readonly TaskId[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The sweep, one tick at a time. A tick that overlaps a running one does nothing; a look asked for meanwhile
 * ({@link BoardSweep.atOnce}) follows it. What could not be said is not remembered as said, so the next tick says it again. A failure is reported and the rest of the tick goes on.
 */
export class BoardSweep {
  private running = false;
  private asked = false;

  constructor(private readonly ports: BoardSweepPorts) {}

  /** A stopped tick (`signal`) ends at the next read or task instead of finishing the board. */
  async tick(signal?: AbortSignal): Promise<SweepReport> {
    if (this.running) return { unblocked: [], due: [], left: [] };
    this.running = true;
    try {
      const report = await this.sweep(signal, true);
      while (this.asked) {
        this.asked = false;
        await this.sweep(signal, false);
      }
      return report;
    } finally {
      this.running = false;
    }
  }

  /** Something a task waits on may have come: one look now, without the stack; asked for during a look, one more follows it. */
  async atOnce(): Promise<void> {
    this.asked = true;
    if (this.running) return;
    this.running = true;
    try {
      while (this.asked) {
        this.asked = false;
        await this.sweep(undefined, false);
      }
    } finally {
      this.running = false;
    }
  }

  private async sweep(signal: AbortSignal | undefined, stack: boolean): Promise<SweepReport> {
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
    // ONE hearer for each task, and what goes to one ferret is ONE message: a ship that frees many tasks of one hearer is one line, not one each.
    const byHearer = new Map<string, GoAhead[]>();
    for (const go of plan.goAheads) {
      signal?.throwIfAborted();
      try {
        const to = await this.ports.tell.hearerOf(go);
        // Nobody to tell: the task shows that it is free, and nothing is asked again.
        if (to === undefined) unblocked.push(go.cardId);
        else byHearer.set(to, [...(byHearer.get(to) ?? []), go]);
      } catch (error) {
        const previous = memory.seen[go.cardId];
        if (previous !== undefined) seen[go.cardId] = previous;
        this.ports.diagnostics.warn(`could not tell who hears of &${go.cardId}: ${messageOf(error)}`);
      }
    }
    for (const [to, goes] of byHearer) {
      signal?.throwIfAborted();
      try {
        await this.ports.tell.goAhead(to, goes);
        unblocked.push(...goes.map(each => each.cardId));
      } catch (error) {
        for (const go of goes) {
          const previous = memory.seen[go.cardId];
          if (previous !== undefined) seen[go.cardId] = previous;
        }
        this.ports.diagnostics.warn(
          `could not tell ${to} about ${goes.map(each => `&${each.cardId}`).join(', ')}: ${messageOf(error)}`,
        );
      }
    }
    const told: Record<string, string> = { ...plan.memory.nudged };
    const due: TaskId[] = [];
    for (const time of plan.due) {
      signal?.throwIfAborted();
      try {
        await this.ports.tell.due(time);
        told[time.mark] = now;
        due.push(time.cardId);
      } catch (error) {
        this.ports.diagnostics.warn(
          `could not tell ${time.lead} that a time of &${time.cardId} has come: ${messageOf(error)}`,
        );
      }
    }
    const left: TaskId[] = [];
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
    if (stack)
      await this.ports.stack?.tick(signal).catch((error: unknown) => {
        signal?.throwIfAborted();
        this.ports.diagnostics.warn(`could not keep the stacked tasks: ${messageOf(error)}`);
      });
    await this.ports.memory.write({ ...plan.memory, seen, nudged: told });
    return { unblocked, due, left };
  }
}
