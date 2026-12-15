/**
 * One ferret's branch → its PR, review word, CI word, a tally of its checks and its red jobs. Reads go through the one
 * GitHub client (conditional, budgeted), so a repeat of an unchanged answer is free. Never throws: a read that did not
 * answer is `unknown`, never `none`.
 */
import { z } from 'zod';
import {
  MAX_FERRET_FAILED_JOBS,
  PULLS_CODES,
  type ChecksTally,
  type FailedJob,
  type FerretPull,
  type PullsCode,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { readBranchPulls } from '../branches/service.ts';
import { RawReviewSchema, parseEach } from '../watch/github-shapes.ts';
import { foldReviews } from '../watch/review-fold.ts';
import type { FerretScope } from './scope.ts';

type Reader = Pick<GithubClient, 'get' | 'getAll'>;

const CheckRunSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().min(1),
  status: z.string().nullable().optional(),
  conclusion: z.string().nullable().optional(),
});
const CheckRunsSchema = z.object({ check_runs: z.array(z.unknown()) });

const RED = new Set(['failure', 'timed_out', 'startup_failure']);
const GREEN = new Set(['success', 'neutral', 'skipped', 'stale']);

/** Counts the check runs and names the red ones. A run that does not parse is skipped, not guessed at. */
export function tallyChecks(items: readonly unknown[]): {
  readonly checks: ChecksTally;
  readonly failedJobs: FailedJob[];
} {
  let passed = 0;
  let failed = 0;
  let running = 0;
  let queued = 0;
  const failedJobs: FailedJob[] = [];
  let total = 0;
  for (const item of items) {
    const run = CheckRunSchema.safeParse(item);
    if (!run.success) continue;
    total += 1;
    const status = run.data.status ?? '';
    const conclusion = run.data.conclusion ?? '';
    if (status === 'in_progress') running += 1;
    else if (status !== '' && status !== 'completed') queued += 1;
    else if (RED.has(conclusion)) {
      failed += 1;
      if (failedJobs.length < MAX_FERRET_FAILED_JOBS)
        failedJobs.push({ id: String(run.data.id), name: run.data.name.slice(0, 200) });
    } else if (GREEN.has(conclusion)) passed += 1;
  }
  return { checks: { total, passed, failed, running, queued }, failedJobs };
}

export async function readFerretPull(
  github: Reader,
  scope: FerretScope,
  branch: string,
  nowIso: string,
): Promise<FerretPull> {
  const where = { project: scope.project, repo: scope.repo, branch };
  const unknown = (code: PullsCode): FerretPull => ({ outcome: 'unknown', ...where, code, fetchedAt: nowIso });
  const [found] = await readBranchPulls(
    github,
    { project: scope.project, account: scope.account as never, repo: scope.repo },
    [branch],
  );
  if (found === undefined) return unknown(PULLS_CODES.github);
  if (found.outcome === 'none') return { outcome: 'none', ...where, fetchedAt: nowIso };
  if (found.outcome === 'unknown') return unknown(found.code);
  const { pull } = found;
  const prefix = `/repos/${scope.repo.owner}/${scope.repo.name}`;
  const target = { project: scope.project, account: scope.account as never };
  const [runs, reviews] = await Promise.all([
    github.get({ ...target, path: `${prefix}/commits/${pull.headSha}/check-runs?per_page=100` }),
    github.getAll({ ...target, path: `${prefix}/pulls/${pull.number}/reviews?per_page=100` }, 1),
  ]);
  const missing = (error: { readonly code: PullsCode }) => error.code === PULLS_CODES.notFound;
  if (!runs.ok && !missing(runs.error)) return unknown(runs.error.code);
  if (!reviews.ok && !missing(reviews.error)) return unknown(reviews.error.code);
  const list = runs.ok ? (CheckRunsSchema.safeParse(runs.value.body).data?.check_runs ?? []) : [];
  const { checks, failedJobs } = tallyChecks(list);
  const review = reviews.ok ? foldReviews(parseEach(reviews.value.items, RawReviewSchema), 0) : 'none';
  return {
    outcome: 'pull',
    ...where,
    number: pull.number,
    url: pull.url,
    state: pull.state,
    review,
    ci: pull.ci ?? 'none',
    headSha: pull.headSha,
    checks,
    failedJobs,
    fetchedAt: nowIso,
  };
}
