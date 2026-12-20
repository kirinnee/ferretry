/**
 * MERGE TRAINS (Work wiring W3): which pull requests merge together in one run of CI. The rule only ORDERS and BATCHES the
 * board's own verdicts; it decides nothing the board already decides. What a PR waits for is the merge gate's answer for it, asked
 * of a board (`TrainBoard`) that can also say what a planned merge would do to that answer. The board is the oracle; this file never
 * reads a task.
 *
 * Trains are DERIVED, never stored. The rules, in the order they decide:
 * - A PR RIDES only when the gate would pass it NOW: no wait of its merge unit and no earlier repo's PR of one of its cards open.
 *   A prerequisite PR may be on the SAME train, ahead of its waiter, only when merging it frees that wait (the board is asked after
 *   each planned merge); a wait that no merge frees (a release, a proof, a decision) holds the PR, with the gate's own reason.
 * - NO TWO PRs THAT CLASH ride one train: they claim overlapping files of one project (`claimsClash`, the clash queue's own rule;
 *   each claim is read with the project that owns it).
 * - A SIZE CAP in pull requests, counted by the gate's identity of a PR (repository and number), so a spelling never makes two.
 *
 * Placement takes the PRs in task order (ties by key), one train at a time, and puts on the train the first PR that is free, then
 * looks again: so a PR frees another on the same train in the order they merge. Every PR not on the first train says, for each train
 * before its own, what stopped it. Every function is total and deterministic for one answer of the board.
 */
import { claimsClash, normaliseClaim } from '../board/clash-queue.ts';
import type { BoardProjectId, TaskId } from '../../../contract/index.ts';
import {
  type WorkPrKey,
  type WorkTrain,
  type WorkTrainBecause,
  type WorkTrainHeld,
  type WorkTrainHeldPr,
  type WorkTrainPassed,
  type WorkTrainRepoWait,
  type WorkTrainWait,
  workTrainIdOf,
} from '../../../contract/work-trains.ts';

/** One claim of a task of a PR: the path as claimed, and the project that owns it. */
export interface TrainClaim {
  readonly project: BoardProjectId;
  readonly path: string;
}

/** What the rule reads of a PR it may place. */
export interface TrainPr {
  readonly key: WorkPrKey;
  readonly url: string;
  /** The project of its first task. */
  readonly project: BoardProjectId;
  /** The shaped tasks that ship in it, in task order. */
  readonly tasks: readonly TaskId[];
  readonly claims: readonly TrainClaim[];
  /** Why it rides no train whatever the board says (not ready to merge, its unit over the cap), or `undefined` when it may be placed. */
  readonly held?: WorkTrainHeld;
}

/** What the merge gate holds a PR for. Empty on both: the gate passes it. */
export interface GateVerdict {
  readonly waits: readonly WorkTrainWait[];
  readonly repoWaits: readonly WorkTrainRepoWait[];
}

/** The board the rule asks: the gate's verdict for a PR now, and the planned merge of one. */
export interface TrainBoard {
  verdict(pr: WorkPrKey): GateVerdict;
  /** Plans the merge of a PR: every later `verdict` answers on a board where it has merged (and whatever that merge moves, moved). */
  planMerge(pr: WorkPrKey): Promise<void>;
}

export interface TrainsPlan {
  readonly trains: readonly WorkTrain[];
  readonly held: readonly WorkTrainHeldPr[];
}

/** `F12` before `F100`: by number, then by kind letter, so the order is the one a person reads. */
const compareIds = (a: TaskId, b: TaskId): number => {
  const byNumber = Number(a.slice(1)) - Number(b.slice(1));
  if (byNumber !== 0) return byNumber;
  return a < b ? -1 : a > b ? 1 : 0;
};

const compareKeys = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The PRs in the order of each one's first task, then by key. */
const byFirstTask = (a: TrainPr, b: TrainPr): number =>
  compareIds(a.tasks[0] as TaskId, b.tasks[0] as TaskId) || compareKeys(a.key, b.key);

/** The first claim of `claims` that clashes with a claim of `others` (of the same project), as claimed. */
const clashBetween = (claims: readonly TrainClaim[], others: readonly TrainClaim[]): string | undefined =>
  claims.find(claim => others.some(other => other.project === claim.project && claimsClash(claim.path, other.path)))
    ?.path;

const passes = (verdict: GateVerdict): boolean => verdict.waits.length === 0 && verdict.repoWaits.length === 0;

/** The merge order inside one train, as built. */
interface Boarded {
  readonly pr: TrainPr;
  readonly passed: readonly WorkTrainPassed[];
}

/** Whether `candidate` can join `chosen` on a train of at most `cap`, the board answering on the merges already planned. */
const mayJoin = (candidate: TrainPr, chosen: readonly TrainPr[], board: TrainBoard, cap: number): boolean =>
  chosen.length < cap &&
  passes(board.verdict(candidate.key)) &&
  chosen.every(other => clashBetween(candidate.claims, other.claims) === undefined);

/** What stopped `candidate` from the train `chosen` once it was planned: the gate's waits first, then a clash, then the cap. */
const becauseOf = (
  candidate: TrainPr,
  chosen: readonly TrainPr[],
  board: TrainBoard,
  cap: number,
): WorkTrainBecause => {
  const verdict = board.verdict(candidate.key);
  if (!passes(verdict)) return { kind: 'waits', waits: [...verdict.waits], repoWaits: [...verdict.repoWaits] };
  for (const other of chosen) {
    const path = clashBetween(candidate.claims, other.claims);
    if (path !== undefined) return { kind: 'clash', with: other.key, path };
  }
  return { kind: 'full', used: chosen.length, cap };
};

const trainOut = (boarded: readonly Boarded[], place: number): WorkTrain => {
  const claimed = boarded.flatMap(({ pr }) => pr.claims.map(claim => normaliseClaim(claim.path) || '.'));
  return {
    id: workTrainIdOf(place),
    prs: boarded.map(({ pr, passed }) => ({
      pr: pr.key,
      url: pr.url,
      project: pr.project,
      tasks: [...pr.tasks],
      passed: [...passed],
    })),
    tasks: [...new Set(boarded.flatMap(({ pr }) => pr.tasks))],
    files: [...new Set(claimed)].sort(),
  };
};

const heldOut = (pr: TrainPr, why: WorkTrainHeld): WorkTrainHeldPr => ({
  pr: pr.key,
  url: pr.url,
  project: pr.project,
  tasks: [...pr.tasks],
  why,
});

/**
 * The trains and the held PRs of these PRs. `cap` is the most pull requests one train carries (at least 1). `prs` has each PR once
 * (by the gate's identity). The board is asked, and told of each planned merge, as the trains are planned in order.
 */
export async function composeTrains(prs: readonly TrainPr[], board: TrainBoard, cap: number): Promise<TrainsPlan> {
  const ordered = [...prs].sort(byFirstTask);
  const held = new Map<WorkPrKey, WorkTrainHeld>();
  for (const pr of ordered) if (pr.held !== undefined) held.set(pr.key, pr.held);
  const passedBy = new Map<WorkPrKey, WorkTrainPassed[]>();
  const trains: WorkTrain[] = [];
  let pool = ordered.filter(pr => !held.has(pr.key));
  for (;;) {
    const chosen: TrainPr[] = [];
    const joining = (): TrainPr | undefined => pool.find(pr => !chosen.includes(pr) && mayJoin(pr, chosen, board, cap));
    for (let next = joining(); next !== undefined; next = joining()) {
      await board.planMerge(next.key);
      chosen.push(next);
    }
    if (chosen.length === 0) break;
    const rest = pool.filter(pr => !chosen.includes(pr));
    const place = trains.length + 1;
    for (const pr of rest)
      passedBy.set(pr.key, [
        ...(passedBy.get(pr.key) ?? []),
        { train: place, because: becauseOf(pr, chosen, board, cap) },
      ]);
    trains.push(
      trainOut(
        chosen.map(pr => ({ pr, passed: passedBy.get(pr.key) ?? [] })),
        place,
      ),
    );
    pool = rest;
  }
  for (const pr of pool) {
    const verdict = board.verdict(pr.key);
    held.set(pr.key, { kind: 'waits', waits: [...verdict.waits], repoWaits: [...verdict.repoWaits] });
  }
  return {
    trains,
    held: ordered.flatMap(pr => (held.has(pr.key) ? [heldOut(pr, held.get(pr.key) as WorkTrainHeld)] : [])),
  };
}
