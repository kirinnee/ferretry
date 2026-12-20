/**
 * THE REPO ORDER AT MERGE TIME (owner, #3576): a task that ships PRs in several repos merges them in the project's repo
 * order, and the board's merge gate (`GET /v1/board/merge-gate`) knows which earlier PR is still open. This is the one
 * read of it that every merge path shares: the owner's Merge bar and merge routes here, and a ferret's `gh pr merge`
 * (through `PullsApi.mergeOrder`).
 */
import { type BoardApi, prUrlParts, repoWaitWords } from '@ferretry/plugin-board/contract';
import type { RepoRef } from '../../../contract/index.ts';

/** What holds a pull request back: the sentence to say, and the earlier PRs (`owner/name#12`) it waits on. */
export interface MergeOrderRead {
  readonly words: string;
  readonly waitsOn: readonly string[];
}

/** The board's gate, or nothing when Board is not there (no board has no tasks, so no order). */
export type MergeGateReader = Pick<BoardApi, 'mergeGate'>;

/** The sentence for a PR whose place the board cannot tell: some tasks were set aside as unreadable and none readable names it. */
const unknownPlaceWords = (unreadable: number): string =>
  `The board could not read ${String(unreadable)} task${unreadable === 1 ? '' : 's'}, and none it can read names this pull request, so it cannot tell whether an earlier repo's pull request must merge first. Try again in a moment, or ask the owner to merge it.`;

/**
 * Why this pull request must wait for an earlier repo's PR, or `undefined` when nothing holds it. A board that cannot be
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
  const words = repoWaitWords(gate.repoWaits);
  if (words === undefined) {
    return options.refuseUnreadable === true && gate.unreadable.length > 0 && gate.unit.length === 0
      ? { words: unknownPlaceWords(gate.unreadable.length), waitsOn: [] }
      : undefined;
  }
  const waitsOn = [
    ...new Set(
      gate.repoWaits.map(wait => {
        const pr = prUrlParts(wait.first);
        return pr === null ? wait.first : `${pr.repo}#${String(pr.number)}`;
      }),
    ),
  ];
  return { words, waitsOn };
}
