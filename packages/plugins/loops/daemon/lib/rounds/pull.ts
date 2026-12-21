/**
 * WHICH PULL REQUEST IS THE RUN'S (step back, F2). A task may hold several live PRs (one per repository it touches, a stacked one); the
 * design reviewer is told to diff "the whole change vs its base", so it must be sent to the PR of THIS run, never to whichever link
 * comes first. The run names its repository and branch; a PR is the run's when it lives in that repository and was opened from that
 * branch. When more than one qualifies (a branch reopened), the reviewed head breaks the tie: the PR whose last-read commit is it.
 * Nothing qualifying, or a tie nobody breaks, is `undefined`, and the reader falls back to the change base the run recorded.
 */

import type { RoundRepo } from '../../../contract/index.ts';
import type { TaskPr } from './ports.ts';

/** `owner/name`, as GitHub spells it in a PR link; compared without case (GitHub's names ignore it). */
const repoText = (repo: RoundRepo): string => `${repo.owner}/${repo.name}`.toLowerCase();

/** The PR URL of the run's own pull request, or `undefined` when it cannot be told from the facts. */
export const runPullUrl = (
  prs: readonly TaskPr[],
  run: { readonly repo?: RoundRepo | undefined; readonly branch?: string | undefined },
  head: string | null,
): string | undefined => {
  if (run.repo === undefined || run.branch === undefined) return undefined;
  const repo = repoText(run.repo);
  const mine = prs.filter(
    pr =>
      pr.repo.toLowerCase() === repo && pr.headRef === run.branch && (pr.state === 'open' || pr.state === 'unknown'),
  );
  if (mine.length === 1) return mine[0]?.url;
  const read = mine.filter(pr => head !== null && pr.revision === head);
  return read.length === 1 ? read[0]?.url : undefined;
};
