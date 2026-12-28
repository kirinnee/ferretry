/**
 * PJ-7: the `pulls` port's `ciRuns` (the timing of every check on a head, for Warden's CI-wait watch) and the pure fold
 * under it (`newestPerCheck`). The port runs in the test host over the fake GitHub's Actions answers.
 */
import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  CiCheckTimingSchema,
  MAX_CI_CHECKS,
  newestPerCheck,
  PullsPort,
  type CiRun,
  type CiRunsRead,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';
import { SHA, T0, at, ghCheck, ghJob, ghRun, seedCi } from '../fixtures/fake-github/ci.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const REPO = { owner: 'octo', name: 'hello' } as const;
const BASE = '/repos/octo/hello';
const NOW_MS = T0 + 300_000;
const NOW = new Date(NOW_MS).toISOString();

const info = (patch: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id: PROJECT,
    name: 'hello',
    path: '/work/hello',
    source: 'existing-folder',
    createdAt: '2026-01-01T00:00:00.000Z',
    accounts: [FAKE_ACCOUNT],
    repos: [{ path: '.', remote: 'https://github.com/octo/hello.git', provider: 'github' }],
    ...patch,
  }) as ProjectInfo;

async function boot(
  github: FakeGithub,
  find: (id: string) => Promise<ProjectInfo | undefined> = async id => (id === PROJECT ? info() : undefined),
) {
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    clock: fixedClock(NOW),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [], find },
    },
  });
  return host.provided(PullsPort);
}

const unknownWhy = (read: CiRunsRead): string => {
  if (read.kind !== 'unknown') throw new Error('expected unknown');
  return read.why;
};
const checksOf = (read: CiRunsRead) => {
  if (read.kind !== 'read') throw new Error(`expected read, got ${read.why}`);
  return read.checks;
};

/** A hung integration job on a re-run, an older failed copy of it, a passing lint, and another CI's check. */
function hung(github: FakeGithub) {
  seedCi(github, {
    pr: 7,
    branch: 'feature/x',
    runs: [
      ghRun({ id: 100, status: 'completed', conclusion: 'failure', created: 0, started: 2 }),
      ghRun({ id: 102, status: 'in_progress', conclusion: null, attempt: 2, created: 60, started: 62, updated: 100 }),
      ghRun({ id: 101, name: 'Lint', created: 5, started: 6, updated: 40 }),
    ],
    jobs: {
      100: [ghJob({ id: 1001, name: 'integration', status: 'completed', conclusion: 'failure', start: 3, end: 50 })],
      102: [ghJob({ id: 1021, name: 'integration', status: 'in_progress', conclusion: null, start: 63 })],
      101: [ghJob({ id: 1011, name: 'lint', start: 7, end: 30 })],
    },
    checks: [
      ghCheck({
        id: 1021,
        name: 'integration',
        app: 'github-actions',
        status: 'in_progress',
        conclusion: null,
        start: 63,
      }),
      ghCheck({ id: 900, name: 'ci/other', start: 10, end: 80 }),
    ],
  });
}

describe('ciRuns through the pulls port', () => {
  test('a pull request’s head: the newest run per check, a running check ends at the answer, sorted by name', async () => {
    const github = new FakeGithub();
    hung(github);
    const port = await boot(github);
    const read = await port.ciRuns(PROJECT, REPO, { pr: 7 });
    expect(read.kind).toBe('read');
    if (read.kind === 'read') expect(read.sha).toBe(SHA);
    const checks = checksOf(read);
    expect(checks.map(check => check.name)).toEqual(['ci/other', 'integration', 'lint']);
    for (const check of checks) expect(CiCheckTimingSchema.safeParse(check).success).toBe(true);
    // The hung one is the re-run (attempt 2), still running: it started 63 s in and the answer is at 300 s.
    expect(checks[1]).toMatchObject({
      name: 'integration',
      workflow: 'CI',
      runId: 102,
      jobId: 1021,
      attempt: 2,
      status: 'running',
      live: true,
      start: new Date(T0 + 63_000).toISOString(),
      end: NOW,
      queuedMs: 1000,
      runMs: 300_000 - 63_000,
    });
    // Another CI's check is one bar with no workflow or job; a Lint job carries its workflow's name.
    expect(checks[0]).toMatchObject({ name: 'ci/other', runId: 900, status: 'passed', runMs: 70_000, queuedMs: 0 });
    expect(checks[0]?.workflow).toBeUndefined();
    expect(checks[0]?.jobId).toBeUndefined();
    expect(checks[2]).toMatchObject({ name: 'lint', workflow: 'Lint', status: 'passed', runMs: 23_000 });
  });

  test('a branch and a commit id (any case) name the same head; nothing is polled or asked beyond the existing reads', async () => {
    const github = new FakeGithub();
    hung(github);
    const port = await boot(github);
    const byPr = await port.ciRuns(PROJECT, REPO, { pr: 7 });
    expect(await port.ciRuns(PROJECT, REPO, { branch: 'feature/x' })).toEqual(byPr);
    const before = github.seen.length;
    expect(await port.ciRuns(PROJECT, REPO, { sha: SHA.toUpperCase() })).toEqual(byPr);
    // A commit id needs no head read: only the run list, the check list and each run's jobs.
    const paths = github.seen.slice(before).map(call => call.path);
    expect(paths.some(path => path.includes('/pulls/') || path.includes('/branches/'))).toBe(false);
    expect(paths.length).toBe(2 + 3);
  });

  test('a very long name is bounded in this answer', async () => {
    const github = new FakeGithub();
    seedCi(github, {
      pr: 7,
      runs: [ghRun({ id: 100, name: 'w'.repeat(700) })],
      jobs: { 100: [ghJob({ id: 1001, name: 'j'.repeat(700), start: 10, end: 70 })] },
    });
    const [check] = checksOf(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }));
    expect(CiCheckTimingSchema.parse(check)).toMatchObject({ name: 'j'.repeat(500), workflow: 'w'.repeat(500) });
  });

  test('a commit with no run at all is an empty read, not unknown', async () => {
    const github = new FakeGithub();
    seedCi(github, { pr: 7, runs: [] });
    const read = await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 });
    expect(read).toEqual({ kind: 'read', sha: SHA, checks: [] });
  });

  test('a queued run whose jobs are not created yet is one live, queued check that has not started', async () => {
    const github = new FakeGithub();
    seedCi(github, {
      pr: 7,
      runs: [ghRun({ id: 200, name: 'Deploy', status: 'queued', conclusion: null, created: 280, started: null })],
    });
    const [only] = checksOf(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }));
    expect(only).toMatchObject({ name: 'Deploy', runId: 200, status: 'queued', queuedMs: 20_000, runMs: 0 });
    expect(only?.start).toBeUndefined();
    expect(only?.live).toBe(true);
  });

  test('refusals are unknown with a sentence: a bad target, an unknown project or repository, a project read that throws', async () => {
    const github = new FakeGithub();
    hung(github);
    const port = await boot(github);
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { pr: 0 }))).toContain('pull request number');
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { pr: 1.5 }))).toContain('pull request number');
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { branch: 'has space' }))).toContain('branch name');
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { sha: 'abc123' }))).toContain('full commit id');
    expect(unknownWhy(await port.ciRuns('22222222-2222-4222-8222-222222222222', REPO, { pr: 7 }))).toContain(
      'cannot be resolved',
    );
    expect(unknownWhy(await port.ciRuns(PROJECT, { owner: 'octo', name: 'other' }, { pr: 7 }))).toContain(
      'cannot be resolved',
    );
    const broken = await boot(github, async () => {
      throw new Error('boom');
    });
    expect(unknownWhy(await broken.ciRuns(PROJECT, REPO, { pr: 7 }))).toBe('the CI read failed');
    expect(github.seen.length).toBe(0);
  });

  test('a head GitHub does not have, a read that fails and a list that fails are each unknown, never an empty read', async () => {
    const github = new FakeGithub();
    hung(github);
    const port = await boot(github);
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { pr: 99 }))).toBe('GitHub has no head commit');
    github.fail(`${BASE}/pulls/7`, 502);
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { pr: 7 }))).toBe('GitHub did not answer the head commit read');
    github.clearFailure(`${BASE}/pulls/7`);
    github.fail(`${BASE}/actions/runs?head_sha=${SHA}`, 502);
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { sha: SHA }))).toBe('GitHub did not answer the run list read');
  });

  test('below 10 % of the allowance it is unknown and says the polling is paused', async () => {
    const github = new FakeGithub();
    hung(github);
    github.rate(100, Math.floor(T0 / 1000) + 300 + 1800);
    const port = await boot(github);
    await port.ciRuns(PROJECT, REPO, { pr: 7 });
    expect(unknownWhy(await port.ciRuns(PROJECT, REPO, { pr: 7 }))).toBe(
      'polling is paused to stay inside GitHub’s limit',
    );
  });
});

const job = (id: number, name: string, status: CiRun['status'], over: Partial<CiRun['jobs'][number]> = {}) => ({
  id,
  name,
  status,
  queuedMs: 0,
  steps: [],
  ...over,
});
const run = (id: number, over: Partial<CiRun> = {}): CiRun => ({
  id,
  name: 'CI',
  status: 'passed',
  trigger: 'push',
  attempt: 1,
  headSha: SHA,
  createdAt: at(0),
  queuedMs: 0,
  wallMs: 0,
  jobs: [],
  ...over,
});

describe('newestPerCheck', () => {
  test('a run that ran beats a skipped or cancelled copy, newer or not; a name with only such copies keeps its newest', () => {
    const checks = newestPerCheck(
      [
        run(1, { jobs: [job(10, 'unit', 'passed', { start: at(10), end: at(20) })] }),
        run(2, { jobs: [job(20, 'unit', 'skipped', { start: at(30), end: at(31) })] }),
        run(3, { jobs: [job(30, 'unit', 'cancelled', { start: at(40), end: at(41) })] }),
        run(4, { jobs: [job(40, 'lint', 'skipped', { start: at(10), end: at(11) })] }),
        run(5, { jobs: [job(50, 'lint', 'cancelled', { start: at(50), end: at(51) })] }),
        run(6, { jobs: [job(60, 'lint', 'skipped', { start: at(50), end: at(51) })] }),
      ],
      NOW_MS,
    );
    expect(checks.map(check => [check.name, check.jobId, check.status])).toEqual([
      ['lint', 60, 'skipped'],
      ['unit', 10, 'passed'],
    ]);
  });

  test('a queued check run of another CI has no creation time: GitHub gave none, and the answer’s own clock is never put there', () => {
    const [job_, queued, started] = newestPerCheck(
      [
        run(1, { name: 'queued', trigger: 'check', status: 'queued', live: true, createdAt: NOW }),
        run(2, { name: 'started', trigger: 'check', status: 'running', live: true, start: at(10), createdAt: at(10) }),
        run(3, { name: 'job', status: 'queued', live: true, createdAt: at(5) }),
      ],
      NOW_MS,
    );
    expect(job_?.createdAt).toBe(at(5));
    expect(queued?.name).toBe('queued');
    expect(queued?.createdAt).toBeUndefined();
    expect(started?.createdAt).toBe(at(10));
    expect(CiCheckTimingSchema.safeParse(queued).success).toBe(true);
  });

  test('every run of a name counts, in any state: a re-run, a skipped copy and a second list make more than one', () => {
    const checks = newestPerCheck(
      [
        run(1, { jobs: [job(10, 'integration', 'failed', { start: at(1), end: at(9) }), job(11, 'lint', 'passed')] }),
        run(2, { attempt: 2, jobs: [job(20, 'integration', 'running', { live: true, start: at(30) })] }),
        run(3, { jobs: [job(30, 'unit', 'skipped'), job(31, 'unit', 'running', { live: true, start: at(5) })] }),
        run(4, { name: 'ci/x', trigger: 'check', status: 'running', live: true, start: at(5) }),
      ],
      NOW_MS,
    );
    expect(checks.map(check => [check.name, check.runs])).toEqual([
      ['ci/x', 1],
      ['integration', 2],
      ['lint', 1],
      ['unit', 2],
    ]);
  });

  test('the newest run of a name is the one with the highest id: a completed run with no start follows a run that is still running', () => {
    const runs = [
      run(1, { name: 'ci/x', trigger: 'check', status: 'running', live: true, start: at(0), createdAt: at(0) }),
      run(2, { name: 'ci/x', trigger: 'check', status: 'passed', end: at(29), createdAt: at(-5) }),
    ];
    const early = newestPerCheck(runs, NOW_MS);
    // Only the answer's own clock moves: the check it names does not.
    const late = newestPerCheck(runs, NOW_MS + 7_000_000);
    expect(early.map(check => [check.runId, check.status, check.start, check.createdAt])).toEqual([
      [2, 'passed', undefined, undefined],
    ]);
    expect(late.map(check => [check.runId, check.status, check.start, check.createdAt])).toEqual(
      early.map(check => [check.runId, check.status, check.start, check.createdAt]),
    );
  });

  test('of two runs that ran the higher id wins, whatever their times say', () => {
    const checks = newestPerCheck(
      [
        run(1, {
          jobs: [
            job(10, 'a', 'failed', { start: at(10), end: at(20) }),
            job(11, 'b', 'failed', { start: at(10), end: at(20) }),
          ],
        }),
        run(2, {
          jobs: [
            job(20, 'a', 'passed', { start: at(30), end: at(40) }),
            job(5, 'b', 'passed', { start: at(50), end: at(60) }),
          ],
        }),
      ],
      NOW_MS,
    );
    expect(checks.map(check => [check.name, check.jobId])).toEqual([
      ['a', 20],
      ['b', 11],
    ]);
  });

  test('a check run that is an Actions job’s own check run is the job, counted once; another CI’s check run of the name is a second run, and ids of two lists are never compared', () => {
    const checks = newestPerCheck(
      [
        run(1, { jobs: [job(10, 'unit', 'passed', { start: at(10), end: at(20) })] }),
        run(10, { name: 'unit', trigger: 'check', start: at(10), end: at(20) }),
        run(11, { name: 'unit', trigger: 'check', start: at(5), end: at(6) }),
      ],
      NOW_MS,
    );
    // The job stands over the check run (11 is the higher id, from the other list); the name says it has two runs.
    expect(checks.map(check => [check.name, check.runId, check.jobId, check.runs])).toEqual([['unit', 1, 10, 2]]);
    const own = newestPerCheck(
      [
        run(1, { jobs: [job(10, 'unit', 'passed', { start: at(10), end: at(20) })] }),
        run(10, { name: 'unit', trigger: 'check', start: at(10), end: at(20) }),
      ],
      NOW_MS,
    );
    expect(own.map(check => [check.name, check.runId, check.jobId, check.runs])).toEqual([['unit', 1, 10, 1]]);
  });

  test('an item with no start falls back to its run’s creation and runs 0 ms; a creation that is not a date reads as 0; a bar with no end runs to now', () => {
    const checks = newestPerCheck(
      [
        run(1, {
          createdAt: at(100),
          jobs: [job(10, 'x', 'running', { live: true })],
        }),
        run(2, {
          name: 'y',
          status: 'running',
          live: true,
          createdAt: 'nope',
          start: at(250),
          url: 'https://ci.example.test/y',
        }),
      ],
      NOW_MS,
    );
    expect(checks.map(check => [check.name, check.runMs, check.live, check.url])).toEqual([
      ['x', 0, true, undefined],
      ['y', 50_000, true, 'https://ci.example.test/y'],
    ]);
  });

  test('a job keeps its page; the fold keeps every name (the port, not the fold, says what a count past the bound means)', () => {
    const one = newestPerCheck(
      [
        run(1, {
          url: 'https://github.com/o/r/runs/1',
          jobs: [job(10, 'unit', 'passed', { url: 'https://github.com/o/r/jobs/10' })],
        }),
      ],
      NOW_MS,
    );
    expect(one[0]?.url).toBe('https://github.com/o/r/jobs/10');
    const many = newestPerCheck(
      Array.from({ length: MAX_CI_CHECKS + 8 }, (_, index) =>
        run(index + 1, { name: `check-${String(index).padStart(4, '0')}`, trigger: 'check' }),
      ),
      NOW_MS,
    );
    expect(many.length).toBe(MAX_CI_CHECKS + 8);
    expect(many[0]?.name).toBe('check-0000');
  });
});
