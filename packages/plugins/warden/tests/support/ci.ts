import type { CiCheckTiming, CiRunsRead, CiRunsTarget, CiStatus } from '@ferretry/plugin-pulls/contract';

/** One check's newest run as `ciRuns` answers it, with the fields a test does not care about filled in. */
export const check = (name: string, status: CiStatus, more: Partial<CiCheckTiming> = {}): CiCheckTiming => ({
  name,
  runId: 1,
  attempt: 1,
  runs: 1,
  status,
  createdAt: '2026-12-21T00:00:00.000Z',
  queuedMs: 0,
  runMs: 0,
  ...more,
});

const T0 = Date.parse('2026-12-21T00:00:00.000Z');

/** GitHub's text for the instant `ms` after the start of the test's day. */
export const at = (ms: number): string => new Date(T0 + ms).toISOString();

/**
 * A check that passed and ended `ms` into the day: the GitHub time a read says it is at least (the Warden reads no other clock),
 * so a check that started at `at(0)` has been running `ms`.
 */
export const clock = (ms: number): CiCheckTiming =>
  check('clock', 'passed', { jobId: 999, createdAt: at(0), start: at(0), end: at(ms), runMs: ms });

/** The GitHub id the fakes' repository has: what every CI episode names it by. */
const REPO_ID = 42;

/**
 * A pull request read as GitHub answers it: the answer names the repository's id ({@link REPO_ID}) unless the test set `repoId`
 * itself (`repoId: undefined` for an answer that does not say).
 */
export const asGithub = (target: CiRunsTarget, answer: CiRunsRead): CiRunsRead =>
  answer.kind !== 'read' || !('pr' in target) || (answer.pull !== undefined && 'repoId' in answer.pull)
    ? answer
    : { ...answer, pull: { mergeState: 'clean', seen: true, ...answer.pull, repoId: REPO_ID } };
