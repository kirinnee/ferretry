/**
 * THE MERGE GATE (docs/design/clash-queue.md § The merge gate): whether a PR may merge as far as the board's queue
 * goes. Decided from ONE read of the board, so a task that moves while it is asked cannot slip between pages.
 *
 * A PR ships a MERGE UNIT: every task not dropped that links it, and every task not dropped that rides one of those
 * tasks' shipping units (`ShippingUnits`: a helper of a linking task, finished or not, and an umbrella lead above one).
 *
 * The PR waits on these, all read from the board as it is NOW:
 *
 * - **The clash order, derived live.** Shipping units change after a claim lands (a task links its PR, a helper
 *   finishes, a task is reparented), so the depends-on the daemon wrote at claim time can be stale. The gate does not
 *   trust it: for every other unit whose claims clash with this unit's, the unit that claimed FIRST merges first. Each
 *   unit has ONE rank: the earliest claim of any task riding it (an umbrella lead's counts for every unit under it),
 *   then the earliest claim of the tasks riding only it, then its key. A rank never depends on the pair being
 *   compared, so the order is total and no set of PRs ever waits on each other in a circle through it. A unit
 *   whose shipping task has shipped or was dropped holds nothing, nor does an umbrella lead's own unit while one of
 *   its child units can still hold (it never ships by itself; its claims count through that unit). A lead waives one wait with
 *   `fy task undepend`.
 * - **The project's repo order**, for a card that ships PRs in several repos: a PR of a later repo waits while an EARLIER
 *   repo's PR of the same card is still open, and the answer names that PR. A merged or closed one holds nothing.
 * - **The stack** is a STORED wait like any other: the `stack-after` row of a stacked task (`work/stack-keeper.ts`), which the keeper
 *   writes from the spec's `Repos`. `BoardService.mergeGate` brings it in line (`StackKeeper.reconcile` of the merge unit) just
 *   BEFORE it asks; the gate itself derives nothing of it. A stack the keeper refuses (a loop, a task that is not make work)
 *   stores nothing and so holds nothing, and every wait the gate holds is one `blockedBy` shows and `undepend` waives.
 * - **The dependencies a person added** (not the daemon's own claim-time ones), on a task outside the unit that is not
 *   done. A task inside the unit, or one linking the same PR, ships in the same merge and never holds it.
 */
import { compareRepos } from '@ferretry/plugin-projects/contract';
import {
  factsOf,
  type BoardMergeGateResponse,
  type BoardRepoWait,
  type BoardMergeWait,
  type Task,
  type PrLink,
  prUrlParts,
  type BoardProjectId,
  type TaskId,
  type TaskRef,
  endedUnbuilt,
  isShipWait,
} from '../../../contract/index.ts';
import { ClaimOrder, claimsOf } from './claim-order.ts';
import { claimsClash } from './clash-queue.ts';
import { BoardIndex, blockedBy, blockerDone, type LaneSets, taskCategory } from './graph.ts';
import { queueBoard } from './queue-view.ts';
import { ShippingUnits } from './shipping-unit.ts';
import { BoardError } from './errors.ts';
import type { BoardStore } from './ports.ts';
import { openWorking } from './working-index.ts';
import { livePrs, prIdentity } from '../../../contract/pr-selection.ts';

/** Each project's repo order (`mergeGateOf`'s `repoOrders`), read only for the projects with a card that links more than one PR. */
export const repoOrdersOf = async (
  cards: readonly Task[],
  repoOrder: (project: Task['projectId']) => Promise<readonly string[]>,
): Promise<ReadonlyMap<string, readonly string[]>> =>
  new Map(
    await Promise.all(
      [...new Set(cards.filter(task => livePrs(task).length > 1).map(task => task.projectId))].map(
        async project => [project, await repoOrder(project)] as const,
      ),
    ),
  );

/** Whether a PR link names this PR: the same repository (any case) and number. */
const samePr =
  (pr: { readonly repo: string; readonly number: number }) =>
  (link: Pick<PrLink, 'repo' | 'number'>): boolean =>
    prIdentity(link.repo, link.number) === prIdentity(pr.repo, pr.number);

/** Whether two refs name the same task: the same id, both on this machine or both on the same other one. */
const sameRef = (index: BoardIndex, left: TaskRef, right: TaskRef): boolean =>
  left.id === right.id &&
  (index.isLocal(left) ? index.isLocal(right) : !index.isLocal(right) && left.machineId === right.machineId);

/**
 * Whether the dependency was written by the daemon when a claim landed (its latest `depended` was the daemon's: the card's `claimWaits` fact):
 * the live clash order stands in for it, so the gate never weighs a stale one.
 */
const isClaimTimeWait = (task: Task, on: TaskRef, index: BoardIndex): boolean =>
  factsOf(task).claimWaits.some(wait => sameRef(index, wait, on));

/**
 * Whether a task of the unit waived a wait on this task: it removed that dependency on purpose, or the owner overrode a
 * SHIP wait on it (`isShipWait`). An override frees the one dependency it names ("the task may advance although the blocker is
 * not done"); only a ship wait is the order the claims queue, so a sign-off on a `legal-review` or a `decision` never waives
 * a file clash.
 */
const waived = (unit: readonly Task[], target: string, index: BoardIndex): boolean =>
  unit.some(
    task =>
      factsOf(task).released.some(ref => ref.id === target && index.isLocal(ref)) ||
      task.dependsOn.some(
        dependency =>
          dependency.task.id === target &&
          index.isLocal(dependency.task) &&
          dependency.override !== undefined &&
          isShipWait(dependency.until),
      ),
  );

/**
 * The live clash waits of a unit (see the module doc): one per other unit that clashes with it and claimed first,
 * named on the unit task whose claim clashes and on the other unit's shipping task.
 */
const clashWaits = (
  unit: readonly Task[],
  keys: ReadonlySet<string>,
  live: readonly Task[],
  units: ShippingUnits,
  board: { readonly index: BoardIndex; readonly laneSets: LaneSets },
): readonly BoardMergeWait[] => {
  const inUnit = new Set(unit.map(task => task.id));
  const others = new Map<string, Task[]>();
  for (const task of live) {
    if (inUnit.has(task.id) || task.files.length === 0) continue;
    for (const key of units.rides(task)) {
      if (!keys.has(key)) others.set(key, [...(others.get(key) ?? []), task]);
    }
  }
  // One rank per unit, never per pair, so the order is total (`ClaimOrder`).
  const order = new ClaimOrder(live, units);
  const waits: BoardMergeWait[] = [];
  /** The unit's shipping task when that unit can still hold a merge: there, not dropped, and not shipped. */
  const holding = (key: string): Task | undefined => {
    const target = board.index.get({ id: key as Task['id'] });
    // A Work task that failed, was dropped or superseded will never ship, so like a dropped one it holds nothing
    // (what DEPENDS on it still waits: `blockedBy` is unchanged).
    if (target === undefined || target.dropped !== null || endedUnbuilt(target)) return undefined;
    return blockerDone(target, 'shipped', board.laneSets) ? undefined : target;
  };
  for (const [key, tasks] of others) {
    const target = holding(key);
    if (target === undefined) continue;
    // An umbrella lead never ships by itself while a child unit can: its claims count through that unit instead.
    if ([...units.rides(target)].some(other => other !== key && holding(other) !== undefined)) continue;
    // A task riding both units (an umbrella lead) belongs to neither side of this pair.
    const mine = unit.filter(task => !units.rides(task).has(key)).flatMap(claimsOf);
    const theirs = tasks.flatMap(claimsOf);
    const clash = mine.find(claim =>
      theirs.some(other => other.card.projectId === claim.card.projectId && claimsClash(claim.path, other.path)),
    );
    if (clash === undefined) continue;
    if (!order.wentBefore(key, keys) || waived(unit, key, board.index)) continue;
    waits.push({ card: { id: clash.card.id }, on: { id: target.id }, until: 'shipped' });
  }
  return waits;
};

/**
 * The repo-order waits of the cards that link this PR: for each of their other PRs in an EARLIER repo (under the card's
 * project's order) that is still OPEN, the PR waits on it. A PR of the same repo, a merged one and a closed one hold
 * nothing, and neither does an `unknown` one: GitHub may never answer for it (a mistyped link, a repo the watcher
 * cannot see), and nothing could let go of such a wait.
 */
const repoWaitsOf = (
  url: string,
  pr: { readonly repo: string; readonly number: number },
  linking: readonly Task[],
  orders: ReadonlyMap<string, readonly string[]>,
): readonly BoardRepoWait[] =>
  linking.flatMap(card =>
    livePrs(card)
      .filter(
        other =>
          other.state === 'open' &&
          other.repo.toLowerCase() !== pr.repo.toLowerCase() &&
          compareRepos(orders.get(card.projectId) ?? [], other.repo, pr.repo) < 0,
      )
      .map(other => ({ card: { id: card.id }, pr: url, first: other.url })),
  );

/**
 * The gate's answer for a PR URL, from one board read: its merge unit, what the unit waits on (see the module doc), and
 * the tasks that could not be read (any of them might link the PR). `null` when the URL is not a GitHub PR.
 */
export const mergeGateOf = (
  url: string,
  read: {
    readonly index: BoardIndex;
    readonly laneSets: LaneSets;
    readonly unreadable: readonly string[];
    /** Each project's repo order (`owner/name`, first merges first); a project missing here has none, so its repos are told apart by name. */
    readonly repoOrders?: ReadonlyMap<string, readonly string[]>;
  },
): BoardMergeGateResponse | null => {
  const pr = prUrlParts(url);
  if (pr === null) return null;
  // The gate reads the board through the one view (`queue-view.ts`), as the queue does.
  const board = { ...read, index: queueBoard(read.index) };
  const linksPr = (task: Task): boolean => livePrs(task).some(samePr(pr));
  const live = board.index.cards.filter(task => task.dropped === null);
  const linking = live.filter(linksPr);
  const units = new ShippingUnits(board.index);
  // Unit KEYS, not task ids: a linking task may share its unit (and so its key) with a task that links another PR too.
  const ids = new Set(linking.map(task => task.id));
  const keys = new Set(linking.map(task => units.key(task)));
  const unit =
    linking.length === 0
      ? []
      : live.filter(task => ids.has(task.id) || [...units.rides(task)].some(key => keys.has(key)));
  const inUnit = new Set(unit.map(task => task.id));
  const added = unit.flatMap(task =>
    blockedBy(task, board.index, board.laneSets).flatMap((on): BoardMergeWait[] => {
      // `get` answers only for a task on this machine, so a remote task that shares an id is never "inside".
      const blocker = board.index.get(on);
      if (blocker !== undefined && (inUnit.has(blocker.id) || linksPr(blocker))) return [];
      if (isClaimTimeWait(task, on, board.index)) return [];
      const until = task.dependsOn.find(dependency => sameRef(board.index, dependency.task, on))?.until ?? 'shipped';
      return [{ card: { id: task.id }, on, until }];
    }),
  );
  const clashes = unit.length === 0 ? [] : clashWaits(unit, keys, live, units, board);
  return {
    pr: url,
    unit: unit.map(task => ({ id: task.id })),
    linking: linking.filter(task => taskCategory(task, board.laneSets) !== 'closed').map(task => ({ id: task.id })),
    waits: [...added, ...clashes],
    repoWaits: [...repoWaitsOf(url, pr, linking, board.repoOrders ?? new Map())],
    unreadable: [...board.unreadable] as BoardMergeGateResponse['unreadable'],
  };
};

/** What the board gives one merge-gate read: its store, its machine, each project's lanes and repo order. */
export interface GateReads {
  readonly store: Pick<BoardStore, 'read' | 'many' | 'childrenOf'>;
  readonly machineId: string;
  readonly laneSetsOf: (projects: readonly BoardProjectId[]) => Promise<LaneSets>;
  readonly lanes: { repoOrder(project: BoardProjectId): Promise<readonly string[]> };
}

/** One read of the open board (a task that shipped holds nothing, a dropped one never held a merge), the gate answered on it, and the index it used. */
export const readMergeGate = async (pr: string, reads: GateReads) => {
  const snapshot = await openWorking(reads.store);
  const laneSets = await reads.laneSetsOf(snapshot.cards.map(task => task.projectId));
  const index = new BoardIndex(snapshot.cards, reads.machineId);
  const repoOrders = await repoOrdersOf(snapshot.cards, async project => await reads.lanes.repoOrder(project));
  const unreadable = snapshot.quarantined.map(task => task.id);
  const answer = mergeGateOf(pr, { index, laneSets, unreadable, repoOrders });
  if (answer === null) throw new BoardError('invalid', `not a GitHub pull request URL: ${pr}`);
  return { answer, index };
};

/** Brings one task's stored `stack-after` rows in line with its spec (`StackKeeper.reconcile`). */
export interface StackReconciler {
  reconcile(id: TaskId, index: BoardIndex): Promise<unknown>;
}

/**
 * The gate answered AFTER the merge unit's stack rows are reconciled (module doc, "The stack"): ask once to learn the unit, reconcile each of
 * its tasks (idempotent, and the keeper's own rules: a stack it refuses is stored nowhere and so held nowhere), then read again, so the answer
 * rests on stored rows only. A row the sweep has not written yet, or a wait just freed by hand, can never open a stacked PR early.
 */
export const gateAfterReconcile = async (
  read: () => Promise<{ readonly answer: BoardMergeGateResponse; readonly index: BoardIndex }>,
  stack: StackReconciler | undefined,
): Promise<BoardMergeGateResponse> => {
  const first = await read();
  if (stack === undefined || first.answer.unit.length === 0) return first.answer;
  for (const { id } of first.answer.unit) await stack.reconcile(id, first.index);
  return (await read()).answer;
};
