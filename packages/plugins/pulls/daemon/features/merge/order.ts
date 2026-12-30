/**
 * WHAT COMES BEFORE A MERGE (owner, #3576): a task that ships PRs in several repos merges them in the project's repo
 * order, and the board's merge gate (`GET /v1/board/merge-gate`) knows which earlier PR is still open — and which task
 * wait (a stack, a dependency, a clash) comes first. The gate's task waits and repo waits are read here and nowhere else. This is the one
 * read of it that every merge path shares: the owner's Merge bar and merge routes here, and a ferret's `gh pr merge`
 * (through `PullsApi.mergeOrder`).
 */
import {
  type BoardApi,
  MAX_MERGE_HOLD_LISTED,
  mergeHoldWords,
  mergeOrderNote,
  prUrlParts,
} from '@ferretry/plugin-board/contract';
import type { MergeHold, RepoRef } from '../../../contract/index.ts';

/** What holds the owner's merge until they say "merge anyway": the sentence to say, and what it waits on (an earlier PR `owner/name#12`, or the task `F1` a wait names). */
export interface MergeOrderRead {
  readonly words: string;
  readonly waitsOn: readonly string[];
}

/** The board's gate, or nothing when Board is not there (no board has no tasks, so no order). */
export type MergeGateReader = Pick<BoardApi, 'mergeGate'>;

const pullUrl = (repo: Pick<RepoRef, 'owner' | 'name'>, number: number): string =>
  `https://github.com/${repo.owner}/${repo.name}/pull/${String(number)}`;

/** The sentence for a PR whose place the board cannot tell: some tasks were set aside as unreadable and none readable names it. */
const unknownPlaceWords = (unreadable: number): string =>
  `The board could not read ${String(unreadable)} task${unreadable === 1 ? '' : 's'}, and none it can read names this pull request, so whether something should have merged first is not known.`;

/**
 * Why the owner's merge of this pull request should wait (an earlier repo's PR, or any task wait the board has for it), or `undefined` when nothing does. A
 * board that cannot be read REJECTS: the owner, who may merge anyway, is not stopped by it.
 */
export async function readMergeOrder(
  board: MergeGateReader | undefined,
  repo: Pick<RepoRef, 'owner' | 'name'>,
  number: number,
): Promise<MergeOrderRead | undefined> {
  if (board?.mergeGate === undefined) return undefined;
  const gate = await board.mergeGate(pullUrl(repo, number));
  const words = mergeHoldWords(gate);
  if (words === undefined) return undefined;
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
  return { words, waitsOn };
}

/**
 * What a ferret that merges reads beside its merge, as a typed answer: `free` (the board was read and nothing comes first, or there is no board and so no
 * tasks), `held` (what comes first) or `unknown`: the board cannot be read, or it set tasks aside as unreadable and no task it CAN read names this pull
 * request, so one of those may link an earlier one. No path reads "could not look" as "free". It holds nothing back.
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
    const gate = await board.mergeGate(pullUrl(repo, number));
    const words = mergeOrderNote(gate);
    if (words !== undefined) return { kind: 'held', words };
    return gate.unreadable.length > 0 && gate.unit.length === 0
      ? { kind: 'unknown', words: unknownPlaceWords(gate.unreadable.length) }
      : { kind: 'free' };
  } catch {
    return { kind: 'unknown' };
  }
}
