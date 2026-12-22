/**
 * WHAT HOLDS A MERGE (owner, #3576): a task that ships PRs in several repos merges them in the project's repo
 * order, and the board's merge gate (`GET /v1/board/merge-gate`) knows which earlier PR is still open — and which task
 * wait (a stack, a dependency, a clash) holds it. The gate's task waits and repo waits are read here and nowhere else. This is the one
 * read of it that every merge path shares: the owner's Merge bar and merge routes here, and a ferret's `gh pr merge`
 * (through `PullsApi.mergeOrder`).
 */
import { type BoardApi, MAX_MERGE_HOLD_LISTED, mergeHoldWords, prUrlParts } from '@ferretry/plugin-board/contract';
import type { MergeHold, RepoRef } from '../../../contract/index.ts';

/** What holds a pull request back: the sentence to say, and what it waits on (an earlier PR `owner/name#12`, or the task `F1` a wait names). */
export interface MergeOrderRead {
  /** `held`: the board names what it waits on. `unknown`: the board set tasks aside as unreadable, so the place cannot be told (`waitsOn` is empty). */
  readonly kind: 'held' | 'unknown';
  readonly words: string;
  readonly waitsOn: readonly string[];
}

/** The board's gate, or nothing when Board is not there (no board has no tasks, so no order). */
export type MergeGateReader = Pick<BoardApi, 'mergeGate'>;

/** The sentence for a PR whose place the board cannot tell: some tasks were set aside as unreadable and none readable names it. */
const unknownPlaceWords = (unreadable: number): string =>
  `The board could not read ${String(unreadable)} task${unreadable === 1 ? '' : 's'}, and none it can read names this pull request, so it cannot tell whether an earlier repo's pull request must merge first. Try again in a moment, or ask the owner to merge it.`;

/**
 * Why this pull request must wait (an earlier repo's PR, or any task wait the board holds it for), or `undefined` when nothing holds it. A board that cannot be
 * read REJECTS: the caller decides what that means (a ferret is refused; the owner, who may merge anyway, is not stopped).
 *
 * `refuseUnreadable` is a ferret's merge: when the board set tasks aside as unreadable and no task it CAN read names this
 * pull request, a set-aside task might be the one that links the earlier PR, so the place is unknown and the merge waits
 * (`waitsOn` is empty). The owner's path leaves it off: a quarantined task never stops the person.
 */
export async function readMergeOrder(
  board: MergeGateReader | undefined,
  repo: Pick<RepoRef, 'owner' | 'name'>,
  number: number,
  options: { readonly refuseUnreadable?: boolean } = {},
): Promise<MergeOrderRead | undefined> {
  if (board?.mergeGate === undefined) return undefined;
  const gate = await board.mergeGate(`https://github.com/${repo.owner}/${repo.name}/pull/${String(number)}`);
  const words = mergeHoldWords(gate);
  if (words === undefined) {
    return options.refuseUnreadable === true && gate.unreadable.length > 0 && gate.unit.length === 0
      ? { kind: 'unknown', words: unknownPlaceWords(gate.unreadable.length), waitsOn: [] }
      : undefined;
  }
  // The names are bounded like the sentence (`mergeHoldWords`): the owner's merge state carries at most 20, and the REFUSAL is
  // decided from the whole gate above, never from this list.
  const waitsOn = [
    ...new Set([
      ...gate.waits.map(wait => wait.on.id as string),
      ...gate.repoWaits.map(wait => {
        const pr = prUrlParts(wait.first);
        return pr === null ? wait.first : `${pr.repo}#${String(pr.number)}`;
      }),
    ]),
  ].slice(0, MAX_MERGE_HOLD_LISTED);
  return { kind: 'held', words, waitsOn };
}

/**
 * The same read as a typed answer a merge path cannot misread: `free` (the board was read and nothing holds this pull request, or
 * there is no board and so no tasks), `held` (what holds it) or `unknown` (the place cannot be told). A board that cannot be read
 * answers `unknown`: no path reads "could not look" as "free". The owner's read above keeps its rejection.
 */
export async function readMergeHold(
  board: MergeGateReader | undefined,
  repo: Pick<RepoRef, 'owner' | 'name'>,
  number: number,
): Promise<MergeHold> {
  // No board is no tasks, so no order. A board that is THERE but cannot be asked (no gate method) is not "clear": it is unknown.
  if (board === undefined) return { kind: 'free' };
  if (board.mergeGate === undefined) return { kind: 'unknown' };
  try {
    const read = await readMergeOrder(board, repo, number, { refuseUnreadable: true });
    return read === undefined ? { kind: 'free' } : { kind: read.kind, words: read.words };
  } catch {
    return { kind: 'unknown' };
  }
}
