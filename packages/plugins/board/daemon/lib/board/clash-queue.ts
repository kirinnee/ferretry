/**
 * CLASHING WORK WAITS ITS TURN (docs/design/clash-queue.md, &I38). The owner: _"make sure that features that will
 * conflcit gets "queued up", and add depends on on the board, and wait for that feature to be built before merging."_
 *
 * A task says what it will touch with its advisory file claims (`files`). When a claim lands, the task that claimed
 * LATER is queued behind every open task on the same board that already claims a clashing path: the daemon adds a
 * `dependsOn` (`until: shipped`) and a note naming the paths, in the same write as the claim. First come, first
 * merged. The work itself still runs in parallel; only the merge waits (the merger asks `fy task merge-gate`).
 *
 * Pure: the caller hands in the task, the claims it just made, and the board as read inside the board-wide
 * dependency section, so two clashing claims are decided one after the other and cannot miss each other.
 */
import {
  applyEvent,
  factsOf,
  type TaskActor,
  type Task,
  type TaskEvent,
  formatTaskRef,
  MAX_BOARD_DEPENDENCIES,
  type TaskRef,
  endedUnbuilt,
  isShipWait,
} from '../../../contract/index.ts';
import { BoardIndex, blockerDone, dependencyStatus, type LaneSets } from './graph.ts';
import { cycleCheck, type CycleCheck } from '../work/blocks-service.ts';
import { recordedHolds } from '../work/holds.ts';
import { ClaimOrder } from './claim-order.ts';
import { ShippingUnits } from './shipping-unit.ts';
import { queueBoard } from './queue-view.ts';

/** How much of each path a note quotes, so two long paths still fit in one note. */
const QUOTED_PATH_LENGTH = 400;

/** The prefix of the note a queued task carries; `fy task file` and `fy task new` print these notes back. */
export const CLASH_QUEUED_PREFIX = 'queued behind';

/**
 * A claim as compared, segment by segment: empty and `.` segments dropped, a `..` folding the segment before it (one
 * that would climb out of the repository is kept, so it matches only itself). The empty string is the repository
 * root (`.`, `./`), which holds every path.
 */
export const normaliseClaim = (path: string): string => {
  const segments: string[] = [];
  for (const segment of path.trim().split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..' && segments.length > 0 && segments.at(-1) !== '..') segments.pop();
    else segments.push(segment);
  }
  return segments.join('/');
};

/** Whether two claims touch the same files: the same path, or one is a folder the other sits inside. */
export const claimsClash = (a: string, b: string): boolean => {
  const left = normaliseClaim(a);
  const right = normaliseClaim(b);
  if (left === right || left === '' || right === '') return true;
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
};

/** One task a claim queues behind, and the first pair of paths that clash. */
interface Clash {
  /** The task to wait on: the one whose PR ships the clashing work (`ShippingUnits.shippingCard`). */
  readonly card: TaskRef;
  /** The task that claims the clashing path, when it is not {@link task} itself (a helper of it). */
  readonly via?: TaskRef;
  /** The path this task claims. */
  readonly ours: string;
  /** The path the other task already claims. */
  readonly theirs: string;
}

/** What a claim means for the queue: the tasks to wait on, and the clashes that cannot be queued (and why). */
export interface ClashPlan {
  readonly waits: readonly Clash[];
  readonly unqueued: readonly (Clash & { readonly why: string })[];
}

/**
 * Whether a task can hold another back: not dropped, and its work not shipped yet. A task on a board whose lanes this
 * read does not hold (a lead on another board) counts: dismissing it would hide a real clash, while a wait on a task
 * that did ship is read as done wherever its lanes are known (`blockedBy`, the merge gate).
 */
const inQueue = (task: Task, laneSets: LaneSets): boolean => {
  // A Work task that ended unbuilt (failed, dropped, superseded) will never ship, so it holds nothing.
  if (task.dropped !== null || endedUnbuilt(task)) return false;
  return !blockerDone(task, 'shipped', laneSets);
};

/**
 * Whether the task already waits on the target in a way the board shows: a block still holding (of any kind), or a SHIP wait the
 * owner overrode on purpose (the merge gate honours that waiver, `merge-gate.ts`). A row the target's own event already freed does
 * not, and neither does an overridden wait of any other kind (a `legal-review`, a `decision`): the override freed that one
 * dependency and it holds nothing, while the gate still holds the merge until the target SHIPS, so the claim wait takes its place.
 */
const alreadyWaits = (task: Task, target: Task, index: BoardIndex, laneSets: LaneSets): boolean =>
  task.dependsOn.some(
    dependency =>
      dependency.task.id === target.id &&
      index.isLocal(dependency.task) &&
      (dependency.override === undefined
        ? dependencyStatus(dependency, index, laneSets) !== 'freed'
        : isShipWait(dependency.until)),
  );

/** Whether the task's ferret already took this task out of its queue on purpose (`fy task undepend`). */
const releasedOnPurpose = (task: Task, other: TaskRef, index: BoardIndex): boolean =>
  factsOf(task).released.some(ref => ref.id === other.id && index.isLocal(ref));

/** Whether the unit with this key can still hold a merge: its task is there, not dropped or unbuilt, and not shipped. */
const holdsAMerge = (key: string, index: BoardIndex, laneSets: LaneSets): boolean => {
  const target = index.get({ id: key as Task['id'] });
  return target !== undefined && inQueue(target, laneSets);
};

const firstClash = (claimed: readonly string[], theirs: readonly string[]): Omit<Clash, 'card'> | undefined => {
  for (const ours of claimed) {
    const match = theirs.find(path => claimsClash(ours, path));
    if (match !== undefined) return { ours, theirs: match };
  }
  return undefined;
};

const addEdge = (edges: Map<string, Set<string>>, from: string, to: string): void => {
  const out = edges.get(from) ?? new Set<string>();
  out.add(to);
  edges.set(from, out);
};

/**
 * The waits between shipping units, as the board stands: an edge from every unit a task rides to the unit of each
 * task it still waits on. A blocker whose lanes are unknown still counts, so a cycle is over-reported, never missed.
 */
const unitWaits = (index: BoardIndex, laneSets: LaneSets, units: ShippingUnits): Map<string, Set<string>> => {
  const edges = new Map<string, Set<string>>();
  for (const task of index.cards) {
    if (task.dropped !== null) continue;
    for (const dependency of task.dependsOn) {
      const blocker = index.get(dependency.task);
      if (dependency.override !== undefined || dependency.freedAt !== undefined || blocker === undefined) continue;
      if (blockerDone(blocker, dependency.until, laneSets, undefined, dependency.freedBy)) continue;
      for (const from of units.rides(task)) addEdge(edges, from, units.key(blocker));
    }
    // A recorded Work hold is an edge too (the one cycle rule, `effectiveBlocks`): a closed child still counts, it can reopen.
    for (const held of recordedHolds(task, index)) {
      const target = index.get(held);
      if (target !== undefined) for (const from of units.rides(task)) addEdge(edges, from, units.key(target));
    }
  }
  return edges;
};

/** Whether the unit `to` already waits, however indirectly, on one of the units in `from`. */
const reaches = (edges: ReadonlyMap<string, ReadonlySet<string>>, to: string, from: ReadonlySet<string>): boolean => {
  const seen = new Set<string>();
  const pending = [to];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (from.has(next)) return true;
    if (seen.has(next)) continue;
    seen.add(next);
    pending.push(...(edges.get(next) ?? []));
  }
  return false;
};

/**
 * The tasks a claim queues this task behind (docs/design/clash-queue.md § Detecting a clash): for each task on the same
 * board whose claims clash, not dropped and whose shipping task has not shipped (a helper that already closed still
 * counts while its lead's PR is open), the task of each unit its claims ride (`ShippingUnits.rides`: the shipping task, and for an
 * umbrella lead each child unit; the lead's own unit holds nothing while a child unit can, as the gate reads it). Skipped: a task in the same
 * shipping unit (they merge together), and a shipping task it already depends on or took out of its queue on purpose.
 * A clash whose wait would close a cycle between units — or between tasks — or would pass the most dependencies a task
 * may hold, is reported, not added.
 *
 * The task cycle rule is read through ONE lazy view built once per call (`cycleOf`, `cycleCheck` unless a test counts it), never per
 * clash: a settle scan asks it for every claimant of a board, and the owner's budget is an event loop never blocked for 200 ms.
 */
export const planClashes = (
  task: Task,
  claimed: readonly string[],
  board: BoardIndex,
  laneSets: LaneSets,
  // A test seam, not a production switch: the one caller passes nothing, a test passes a view that counts its own reads.
  cycleOf: (index: BoardIndex) => CycleCheck = cycleCheck,
): ClashPlan => {
  const { waits, unqueued } = scanClashes(task, claimed, board, laneSets, cycleOf);
  return { waits, unqueued };
};

/** The plan and, beside it, the clashes the task already SETTLES: it waits on the other task (the queue's own row, a person's, a spec's) or took it out of its queue on purpose. */
export interface ClashScan extends ClashPlan {
  readonly settled: readonly Clash[];
}

/**
 * EVERY clash relationship of the claims, separately from which writes the queue needs: the ones it would write, the ones it cannot,
 * and the ones the task already settles (a wait it holds, a waiver). A read that reports clashes (the join preview) reads this, so a
 * claim the queue already wrote does not make its clash vanish.
 */
export const scanClashes = (
  task: Task,
  claimed: readonly string[],
  board: BoardIndex,
  laneSets: LaneSets,
  cycleOf: (index: BoardIndex) => CycleCheck = cycleCheck,
): ClashScan => {
  if (claimed.length === 0) return { waits: [], unqueued: [], settled: [] };
  // The queue reads the board through the one view (`queue-view.ts`), as the gate does.
  const index = queueBoard(board);
  const units = new ShippingUnits(index);
  const ranks = new ClaimOrder(
    index.cards.filter(card => card.dropped === null),
    units,
  );
  const decided = new Set<string>();
  const waits: Clash[] = [];
  const unqueued: (Clash & { why: string })[] = [];
  const settled: Clash[] = [];
  let edges: Map<string, Set<string>> | undefined;
  const cycleOfTask = cycleOf(index);
  let room = MAX_BOARD_DEPENDENCIES - task.dependsOn.length;
  for (const other of index.cards) {
    if (other.id === task.id || other.dropped !== null) continue;
    if (other.projectId !== task.projectId || other.files.length === 0) continue;
    const pair = firstClash(claimed, other.files);
    if (pair === undefined) continue;
    // Same unit first: a clashing task that merges with this one says nothing about the other tasks its target ships.
    if (units.sameUnit(task, other)) continue;
    // The units its claims count for (`ShippingUnits.rides`), as the gate reads them: an umbrella lead's claims count for every unit
    // under it, and its own unit holds nothing while a child unit can (it never ships by itself).
    for (const key of units.rides(other)) {
      const target = index.get({ id: key as Task['id'] });
      if (target === undefined || decided.has(target.id) || target.id === task.id || !inQueue(target, laneSets))
        continue;
      if ([...units.rides(target)].some(each => each !== key && holdsAMerge(each, index, laneSets))) continue;
      decided.add(target.id);
      // The gate's own order decides who goes first: a unit that claimed AFTER this one is not ahead of it.
      if (!ranks.wentBefore(key, units.rides(task))) continue;
      const clash: Clash = {
        card: { id: target.id },
        ...(target.id === other.id ? {} : { via: { id: other.id } }),
        ...pair,
      };
      if (alreadyWaits(task, target, index, laneSets) || releasedOnPurpose(task, target, index)) {
        settled.push(clash);
        continue;
      }
      edges ??= unitWaits(index, laneSets, units);
      const cycle = cycleOfTask(task.id, clash.card);
      if (cycle !== null) {
        unqueued.push({ ...clash, why: `${formatTaskRef(target)} already waits on this task (${cycle})` });
      } else if (reaches(edges, key, units.rides(task))) {
        unqueued.push({ ...clash, why: `${formatTaskRef(target)}'s PR already waits on this task's PR` });
      } else if (room <= 0) {
        unqueued.push({ ...clash, why: `this task already has the most dependencies a task may hold` });
      } else {
        waits.push(clash);
        room -= 1;
        // The waits this claim adds count for the next clash in the same claim: two of them may close a cycle together.
        for (const from of units.rides(task)) addEdge(edges, from, key);
      }
    }
  }
  return { waits, unqueued, settled };
};

const quoted = (path: string): string =>
  path.length <= QUOTED_PATH_LENGTH ? path : `${path.slice(0, QUOTED_PATH_LENGTH - 1)}…`;

const overlap = (clash: Clash): string => {
  const words =
    normaliseClaim(clash.ours) === normaliseClaim(clash.theirs)
      ? `both claim ${quoted(clash.ours)}`
      : `${quoted(clash.ours)} overlaps its claim ${quoted(clash.theirs)}`;
  return clash.via === undefined ? words : `${words} (claimed by ${formatTaskRef(clash.via)}, which ships in it)`;
};

/** The note a queued task carries: who it waits on and why. */
const queuedNote = (clash: Clash): string =>
  `${CLASH_QUEUED_PREFIX} ${formatTaskRef(clash.card)} to merge: ${overlap(clash)}. It can be built now; its PR merges after ${formatTaskRef(clash.card)} ships.`;

/** The note a clash that could not be queued leaves, so a lead still sees it. */
const unqueuedNote = (clash: Clash & { readonly why: string }): string =>
  `clashes with ${formatTaskRef(clash.card)} (${overlap(clash)}) but was not queued: ${clash.why}`;

type NewEvent = TaskEvent extends infer E ? (E extends TaskEvent ? Omit<E, 'seq' | 'at' | 'actor'> : never) : never;

const appended = (task: Task, event: NewEvent, at: string, actor: TaskActor): Task => {
  const next = { ...event, seq: (task.history.at(-1)?.seq ?? 0) + 1, at, actor } as TaskEvent;
  return { ...task, history: [...task.history, next], facts: applyEvent(factsOf(task), next) };
};

/** The facts a queue write needs: the board as read in the dependency section, and the time. */
export interface ClashContext {
  readonly index: BoardIndex;
  readonly laneSets: LaneSets;
  readonly now: string;
}

/** Who a queue's events are recorded as: the daemon, whoever made the claim (their own `file-claimed` says who). */
const DAEMON: TaskActor = { kind: 'daemon' };

/**
 * The task with its claims queued: one `depended` event and one note per task it now waits on, and a note per clash
 * that could not be queued. The events are the daemon's. Unchanged when nothing clashes.
 */
export const queueBehindClashes = (task: Task, claimed: readonly string[], context: ClashContext): Task => {
  const plan = planClashes(task, claimed, context.index, context.laneSets);
  let queued = task;
  for (const clash of plan.waits) {
    queued = appended(queued, { type: 'depended', task: clash.card, until: 'shipped' }, context.now, DAEMON);
    queued = appended(queued, { type: 'note', text: queuedNote(clash) }, context.now, DAEMON);
    queued = {
      ...queued,
      // A row the target's own event freed (or an older build marked freed) is history: the claim wait replaces it.
      dependsOn: [
        // The row of THAT local task only: a hold on the task of the same id on another machine is a different wait and stays.
        ...queued.dependsOn.filter(
          dependency => !(context.index.isLocal(dependency.task) && dependency.task.id === clash.card.id),
        ),
        { task: clash.card, until: 'shipped' },
      ],
    };
  }
  for (const clash of plan.unqueued) {
    const text = unqueuedNote(clash);
    // A re-run meets the same clash again: say it once.
    if (queued.history.some(event => event.type === 'note' && event.text === text)) continue;
    queued = appended(queued, { type: 'note', text }, context.now, DAEMON);
  }
  return queued;
};

/** The board with this task as it now stands: a re-run judges the write it follows, not the task as it was read. */
const withTask = (index: BoardIndex, task: Task): BoardIndex =>
  new BoardIndex(
    index.cards.some(card => card.id === task.id)
      ? index.cards.map(card => (card.id === task.id ? task : card))
      : [...index.cards, task],
    index.machineId,
  );

/**
 * THE INVARIANT every write that touches a task's waits or claims ends with: every wait the merge gate derives from the
 * claims is a stored row. The clash queue runs again for the task, over ALL its live claims, on the board as the write leaves
 * it, in the gate's own order; a wait a person freed (a typed unblock, a link or a reparent that moved the unit) comes back as
 * the daemon's claim wait, so `blockedBy` shows it and `undepend`, the documented waiver, finds it. A wait waived on
 * purpose (`released`) stays gone.
 */
export const settleClashes = (task: Task, context: ClashContext): Task => {
  const kept = retireStaleWaits(task, { ...context, index: queueBoard(withTask(context.index, task)) });
  return queueBehindClashes(kept, kept.files, { ...context, index: withTask(context.index, kept) });
};

/**
 * Takes out the claim waits the claims no longer ask for (a release or a new order moved the other unit behind this one, or the
 * claims stopped clashing) while the target is still unshipped: the board must not show a wait the merge gate does not hold, and
 * a stale one would also refuse the wait the other way round as a loop. The daemon's `undepended` is a retirement, never a
 * waiver (`applyEvent`), so nothing is recorded as released.
 */
const retireStaleWaits = (task: Task, context: ClashContext): Task => {
  const claimWaits = factsOf(task).claimWaits;
  const rows = task.dependsOn.filter(
    dependency =>
      dependency.until === 'shipped' &&
      dependency.freedAt === undefined &&
      dependency.override === undefined &&
      claimWaits.some(wait => wait.id === dependency.task.id) &&
      context.index.isLocal(dependency.task),
  );
  if (rows.length === 0) return task;
  const stripped = { ...task, dependsOn: task.dependsOn.filter(dependency => !rows.includes(dependency)) };
  const wanted = new Set(
    planClashes(stripped, task.files, withTask(context.index, stripped), context.laneSets).waits.map(
      wait => wait.card.id,
    ),
  );
  let settled = task;
  for (const row of rows) {
    const target = context.index.get(row.task);
    if (wanted.has(row.task.id) || target === undefined || !inQueue(target, context.laneSets)) continue;
    settled = appended(
      settled,
      { type: 'undepended', task: row.task, reason: 'the claims no longer queue it behind that task' },
      context.now,
      DAEMON,
    );
    settled = {
      ...settled,
      dependsOn: settled.dependsOn.filter(dependency => dependency !== row),
    };
  }
  return settled;
};

/**
 * Whether the queue would hold `task` behind `target` as it stands: a ship wait on `target` freed now is waived only then
 * (the claims clash and the other unit goes first), never for a clash that is not there to waive.
 */
export const queueHolds = (task: Task, target: Task, context: ClashContext): boolean =>
  planClashes(task, task.files, withTask(context.index, task), context.laneSets).waits.some(
    wait => wait.card.id === target.id,
  );
