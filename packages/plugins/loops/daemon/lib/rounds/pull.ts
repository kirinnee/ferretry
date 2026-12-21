/**
 * WHICH PULL REQUEST IS THE RUN'S (step back, F2). A task may hold several live PRs (one per repository it touches, a stacked one, a fork
 * that reuses a branch name); the design reviewer is told to diff "the whole change vs its base", so it must be sent to the PR of THIS
 * run, never to whichever link comes first, and never to one that merely shares the branch name. A PR is the run's only when ALL the
 * facts agree: it lives in the run's repository, was opened from the run's branch, and the commit the watcher last read it at is the
 * head the run checked. Anything less (another repository, another branch, a head that is not the checked one or was never read, a tie) is
 * NOT the run's, and the reader falls back to the change base the run recorded. {@link runPull} also says WHY there is none: the task
 * has no live PR at all, or it has some and none can be tied to this run, which the notice to the lead must not blur.
 */

import type { RoundRepo } from '../../../contract/index.ts';
import type { TaskPr } from './ports.ts';

/** `owner/name`, as GitHub spells it in a PR link; compared without case (GitHub's names ignore it). */
const repoText = (repo: RoundRepo): string => `${repo.owner}/${repo.name}`.toLowerCase();

/** The run's own PR, or why there is none: no live PR is linked, or `links` of them are and none is shown to be this run's. */
export type RunPull =
  | { readonly kind: 'found'; readonly url: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'unsure'; readonly links: number };

/** The run's own pull request: repository, branch and the checked head all agree (an open one, or one the watcher has not classified). */
export const runPull = (
  prs: readonly TaskPr[],
  run: { readonly repo?: RoundRepo | undefined; readonly branch?: string | undefined },
  head: string | null,
): RunPull => {
  if (prs.length === 0) return { kind: 'none' };
  const mine =
    run.repo === undefined || run.branch === undefined || head === null
      ? []
      : prs.filter(
          pr =>
            pr.repo.toLowerCase() === repoText(run.repo as RoundRepo) &&
            pr.headRef === run.branch &&
            pr.revision === head &&
            (pr.state === 'open' || pr.state === 'unknown'),
        );
  const only = mine.length === 1 ? mine[0] : undefined;
  return only === undefined ? { kind: 'unsure', links: prs.length } : { kind: 'found', url: only.url };
};

/** The PR URL of the run's own pull request, or `undefined` when it cannot be shown to be one (see {@link runPull}). */
export const runPullUrl = (
  prs: readonly TaskPr[],
  run: { readonly repo?: RoundRepo | undefined; readonly branch?: string | undefined },
  head: string | null,
): string | undefined => {
  const found = runPull(prs, run, head);
  return found.kind === 'found' ? found.url : undefined;
};

/** What the pass notice carries of the PR: the run's own URL, else null and (when the task holds live PRs none of which is shown to be the run's) how many. */
export const passPull = (
  prs: readonly TaskPr[],
  run: { readonly repo?: RoundRepo | undefined; readonly branch?: string | undefined },
  head: string,
): { readonly pr: string | null; readonly prLinks?: number } => {
  const found = runPull(prs, run, head);
  if (found.kind === 'found') return { pr: found.url };
  return found.kind === 'unsure' ? { pr: null, prLinks: found.links } : { pr: null };
};
