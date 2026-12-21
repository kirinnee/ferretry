/**
 * PJ-7 round 1: `ciRuns` says `unknown` for anything less than the whole of what GitHub holds, reads every attempt of a
 * re-run, counts no execution for a queued check, and ends a running one at the answer's own clock. The runs SCREEN reader
 * keeps its lenient answer.
 */
import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  CiCheckTimingSchema,
  MAX_CI_CHECKS,
  newestPerCheck,
  PULLS_CODES,
  PullsPort,
  type CiRun,
  type CiRunsRead,
} from '../../contract/index.ts';
import { ciRunsConformance, fakeCiRuns, FAKE_CI_UNSCRIPTED } from '../../contract/testing/index.ts';
import daemon from '../../daemon/index.ts';
import { ciRunsPort } from '../../daemon/features/ci/runs-port.ts';
import { CiReader } from '../../daemon/features/ci/reader.ts';
import type { GithubClient } from '../../daemon/adapters/github/client.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';
import { SHA, T0, at, ghCheck, ghJob, ghRun, seedCi } from '../fixtures/fake-github/ci.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const REPO = { owner: 'octo', name: 'hello' } as const;
const BASE = '/repos/octo/hello';
const NOW_MS = T0 + 300_000;
const NOW = new Date(NOW_MS).toISOString();
const RUNS = `${BASE}/actions/runs?head_sha=${SHA}`;
const CHECKS_PATH = `${BASE}/commits/${SHA}/check-runs`;
const CHECKS = `${CHECKS_PATH}?filter=all`;

const info = (): ProjectInfo =>
  ({
    id: PROJECT,
    name: 'hello',
    path: '/work/hello',
    source: 'existing-folder',
    createdAt: '2026-01-01T00:00:00.000Z',
    accounts: [FAKE_ACCOUNT],
    repos: [{ path: '.', remote: 'https://github.com/octo/hello.git', provider: 'github' }],
  }) as ProjectInfo;

async function boot(github: FakeGithub) {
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
      projects: { list: async () => [], find: async (id: string) => (id === PROJECT ? info() : undefined) },
    },
  });
  return host.provided(PullsPort);
}

const why = (read: CiRunsRead): string => {
  if (read.kind !== 'unknown') throw new Error(`expected unknown, got ${JSON.stringify(read)}`);
  return read.why;
};
const checksOf = (read: CiRunsRead) => {
  if (read.kind !== 'read') throw new Error(`expected read, got ${read.why}`);
  return read.checks;
};
const link = (path: string) => `<https://api.github.com${path}>; rel="next"`;

describe('a re-run of the same workflow run', () => {
  /** Run 100 was re-run: attempt 1 passed `unit`, attempt 2 was cancelled. `filter=latest` would hold only the cancelled copy. */
  function rerun(github: FakeGithub) {
    seedCi(github, {
      pr: 7,
      runs: [ghRun({ id: 100, attempt: 2, status: 'completed', conclusion: 'cancelled', created: 0, started: 60 })],
      jobs: {
        100: [ghJob({ id: 1002, name: 'unit', status: 'completed', conclusion: 'cancelled', start: 61, end: 62 })],
      },
      allJobs: {
        100: [
          { ...ghJob({ id: 1001, name: 'unit', start: 3, end: 50 }), run_attempt: 1 },
          {
            ...ghJob({ id: 1002, name: 'unit', status: 'completed', conclusion: 'cancelled', start: 61, end: 62 }),
            run_attempt: 2,
          },
          { ...ghJob({ id: 1003, name: 'lint', start: 61, end: 70 }), run_attempt: 2 },
        ],
      },
    });
  }

  test('a cancelled attempt 2 never hides the attempt 1 that passed; a check only attempt 2 has is kept', async () => {
    const github = new FakeGithub();
    rerun(github);
    const checks = checksOf(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }));
    expect(checks.map(check => [check.name, check.jobId, check.attempt, check.status])).toEqual([
      ['lint', 1003, 2, 'passed'],
      ['unit', 1001, 1, 'passed'],
    ]);
    expect(github.seen.some(call => call.path.includes('/jobs?filter=all'))).toBe(true);
    expect(github.seen.some(call => call.path.includes('/jobs?filter=latest'))).toBe(false);
  });

  test('a later attempt that ran wins; a run listed as attempt 1 keeps filter=latest', async () => {
    const github = new FakeGithub();
    seedCi(github, {
      pr: 7,
      runs: [ghRun({ id: 100, attempt: 2, created: 0, started: 60 }), ghRun({ id: 101, name: 'Lint', attempt: 1 })],
      jobs: { 101: [ghJob({ id: 1011, name: 'lint', start: 7, end: 30 })] },
      allJobs: {
        100: [
          {
            ...ghJob({ id: 1001, name: 'unit', status: 'completed', conclusion: 'failure', start: 3, end: 50 }),
            run_attempt: 1,
          },
          { ...ghJob({ id: 1002, name: 'unit', start: 61, end: 90 }), run_attempt: 2 },
        ],
      },
    });
    const checks = checksOf(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }));
    expect(checks.map(check => [check.name, check.jobId, check.status])).toEqual([
      ['lint', 1011, 'passed'],
      ['unit', 1002, 'passed'],
    ]);
    const jobPaths = github.seen.map(call => call.path).filter(path => path.includes('/jobs?'));
    expect(jobPaths.sort()).toEqual([
      `${BASE}/actions/runs/100/jobs?filter=all&per_page=100`,
      `${BASE}/actions/runs/101/jobs?filter=latest&per_page=100`,
    ]);
  });
});

describe('a re-run that cannot be placed is unknown', () => {
  const cancelled = ghJob({ id: 1002, name: 'unit', status: 'completed', conclusion: 'cancelled', start: 61, end: 62 });

  test('a re-run that starts between the run list and the jobs read (listed as attempt 1, jobs of attempt 2)', async () => {
    const github = new FakeGithub();
    seedCi(github, { pr: 7, runs: [ghRun({ id: 100 })], jobs: { 100: [{ ...cancelled, run_attempt: 2 }] } });
    expect(why(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }))).toContain('a re-run started');
  });

  test('a third attempt that starts while a run listed as attempt 2 is read', async () => {
    const github = new FakeGithub();
    const passed = { ...ghJob({ id: 1001, name: 'unit', start: 3, end: 50 }), run_attempt: 1 };
    seedCi(github, {
      pr: 7,
      runs: [ghRun({ id: 100, attempt: 2 })],
      allJobs: { 100: [passed, { ...cancelled, run_attempt: 3 }] },
    });
    expect(why(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }))).toContain('a re-run started');
  });

  test('a job of a re-run that names no attempt', async () => {
    const github = new FakeGithub();
    seedCi(github, { pr: 7, runs: [ghRun({ id: 100, attempt: 2 })], allJobs: { 100: [cancelled] } });
    expect(why(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }))).toContain('without its attempt');
  });

  test.each([null, 0, 'two'])(
    'a job whose attempt is %p: unknown for the port, still shown on the runs screen',
    async odd => {
      const github = new FakeGithub();
      seedCi(github, { pr: 7, runs: [ghRun({ id: 100 })], jobs: { 100: [{ ...cancelled, run_attempt: odd }] } });
      expect(why(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }))).toContain('cannot read');

      const bodies = new Map<string, unknown>([
        [`${BASE}/actions/runs?head_sha=${SHA}&per_page=30`, { workflow_runs: [ghRun({ id: 100 })] }],
        [`${BASE}/actions/runs/100/jobs?filter=latest&per_page=100`, { jobs: [{ ...cancelled, run_attempt: odd }] }],
        [`${BASE}/commits/${SHA}/check-runs?filter=all&per_page=100`, { check_runs: [] }],
      ]);
      const screen = new CiReader(
        { get: async ({ path }: { path: string }) => ok({ body: bodies.get(path), fromCache: false }) } as never,
        () => NOW_MS,
      );
      const runs = await screen.runs({ project: PROJECT, account: FAKE_ACCOUNT, repo: REPO } as never, SHA);
      expect(runs.ok ? runs.value.flatMap(run => run.jobs.map(job => job.id)) : runs.error.message).toEqual([1002]);
    },
  );
});

describe('an incomplete read is unknown', () => {
  const seeded = () => {
    const github = new FakeGithub();
    seedCi(github, {
      pr: 7,
      runs: [ghRun({ id: 100 })],
      jobs: { 100: [ghJob({ id: 1001, name: 'unit', start: 3, end: 50 })] },
      checks: [ghCheck({ id: 900, name: 'ci/other', start: 10, end: 80 })],
    });
    return github;
  };
  const ask = async (github: FakeGithub) => await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 });

  test('the seeded head reads whole (the control for the cases below)', async () => {
    expect(checksOf(await ask(seeded())).map(check => check.name)).toEqual(['ci/other', 'unit']);
  });

  test('a 200 without the run list, or without its total, is unknown, not an empty read', async () => {
    const none = seeded();
    none.set(RUNS, {});
    expect(why(await ask(none))).toContain('without the list or its total');
    const noTotal = seeded();
    noTotal.set(RUNS, { workflow_runs: [] });
    expect(why(await ask(noTotal))).toContain('without the list or its total');
    const checkless = seeded();
    checkless.set(CHECKS, { total_count: 0 });
    expect(why(await ask(checkless))).toContain('check run list');
    const bare = seeded();
    bare.set(`${BASE}/actions/runs/100/jobs?filter=latest`, { total_count: 0 });
    expect(why(await ask(bare))).toContain('job list');
  });

  test('a valid, complete, empty list is an empty read; a non-Actions filter drop is not an error', async () => {
    const empty = new FakeGithub();
    seedCi(empty, { pr: 7, runs: [] });
    expect(await ask(empty)).toEqual({
      kind: 'read',
      sha: SHA,
      checks: [],
      pull: { mergeState: 'unknown', seen: false },
    });
    const onlyActions = new FakeGithub();
    seedCi(onlyActions, {
      pr: 7,
      runs: [ghRun({ id: 100 })],
      jobs: { 100: [ghJob({ id: 1001, name: 'unit', start: 3, end: 50 })] },
      checks: [ghCheck({ id: 1001, name: 'unit', app: 'github-actions', start: 3, end: 50 })],
    });
    expect(checksOf(await ask(onlyActions)).map(check => check.name)).toEqual(['unit']);
  });

  test('an entry that does not parse is unknown, in each of the three lists', async () => {
    const run = seeded();
    run.set(RUNS, { total_count: 1, workflow_runs: [{ id: 'one' }] });
    expect(why(await ask(run))).toContain('workflow run this cannot read');
    const job = seeded();
    job.set(`${BASE}/actions/runs/100/jobs?filter=latest`, { total_count: 1, jobs: [{ name: 'no id' }] });
    expect(why(await ask(job))).toContain('job this cannot read');
    const check = seeded();
    check.set(CHECKS, { total_count: 1, check_runs: [{ id: 5 }] });
    expect(why(await ask(check))).toContain('check run this cannot read');
  });

  test('a list shorter than its own total_count is unknown', async () => {
    const runs = seeded();
    runs.set(RUNS, { total_count: 31, workflow_runs: [ghRun({ id: 100 })] });
    expect(why(await ask(runs))).toContain('has 31 workflow runs and listed 1');
    const jobs = seeded();
    jobs.set(`${BASE}/actions/runs/100/jobs?filter=latest`, {
      total_count: 300,
      jobs: [ghJob({ id: 1001, name: 'unit', start: 3, end: 50 })],
    });
    expect(why(await ask(jobs))).toContain('has 300 jobs and listed 1');
  });

  test('more run pages than the one read, and a next link that cannot be followed, are unknown', async () => {
    const more = seeded();
    more.on('GET', `${BASE}/actions/runs`, () => ({
      status: 200,
      body: { total_count: 1, workflow_runs: [ghRun({ id: 100 })] },
      headers: { link: link(`${BASE}/actions/runs?head_sha=${SHA}&per_page=30&page=2`) },
    }));
    expect(why(await ask(more))).toContain('more workflow runs than the 1 page');
    const bad = seeded();
    bad.on('GET', CHECKS_PATH, () => ({
      status: 200,
      body: { total_count: 0, check_runs: [] },
      headers: { link: '<https://elsewhere.example/x>; rel="next"' },
    }));
    expect(why(await ask(bad))).toContain('next page that cannot be followed');
  });

  test('check runs are followed across pages up to the cap, and a list past the cap is unknown', async () => {
    const two = seeded();
    two.on('GET', CHECKS_PATH, ({ query }) =>
      query.get('page') === '2'
        ? {
            status: 200,
            body: { total_count: 2, check_runs: [ghCheck({ id: 901, name: 'ci/second', start: 1, end: 2 })] },
          }
        : {
            status: 200,
            body: { total_count: 2, check_runs: [ghCheck({ id: 900, name: 'ci/other', start: 10, end: 80 })] },
            headers: { link: link(`${CHECKS}&per_page=100&page=2`) },
          },
    );
    expect(checksOf(await ask(two)).map(check => check.name)).toEqual(['ci/other', 'ci/second', 'unit']);
    const endless = seeded();
    endless.on('GET', CHECKS_PATH, ({ query }) => ({
      status: 200,
      body: {
        total_count: 9,
        check_runs: [ghCheck({ id: 900 + Number(query.get('page') ?? '1'), name: 'ci/x', start: 1, end: 2 })],
      },
      headers: { link: link(`${CHECKS}&per_page=100&page=${Number(query.get('page') ?? '1') + 1}`) },
    }));
    expect(why(await ask(endless))).toContain('more check runs than the 3 pages');
  });

  test('more checks than the answer carries is unknown, never a cut list', async () => {
    const github = new FakeGithub();
    const runs = [1, 2, 3].map(id => ghRun({ id }));
    const per = Math.ceil((MAX_CI_CHECKS + 1) / 3);
    seedCi(github, {
      pr: 7,
      runs,
      jobs: Object.fromEntries(
        runs.map(run => [
          run.id,
          Array.from({ length: per }, (_, n) =>
            ghJob({ id: run.id * 1000 + n, name: `job-${run.id}-${n}`, start: 3, end: 5 }),
          ),
        ]),
      ),
    });
    expect(why(await ask(github))).toContain(`more than ${MAX_CI_CHECKS} checks`);
  });

  test("the runs screen reads the LATEST run of each check (GitHub's default), never a superseded failure (r16 #4)", async () => {
    const asked: string[] = [];
    const failed = ghCheck({ id: 1, name: 'ext', conclusion: 'failure', start: 0, end: 60_000 });
    const passed = ghCheck({ id: 2, name: 'ext', start: 120_000, end: 180_000 });
    const github = {
      get: async ({ path }: { path: string }) => {
        asked.push(path);
        if (path.startsWith(`${BASE}/actions/runs?`))
          return ok({ body: { total_count: 0, workflow_runs: [] }, fromCache: false });
        // GitHub's default answers the latest run per name; filter=all answers both.
        const all = path.includes('filter=all');
        return ok({
          body: { total_count: all ? 2 : 1, check_runs: all ? [failed, passed] : [passed] },
          fromCache: false,
        });
      },
    } as unknown as Pick<GithubClient, 'get'>;
    const scope = { project: PROJECT, account: FAKE_ACCOUNT, repo: { owner: 'octo', name: 'hello' } } as never;

    const runs = await new CiReader(github, () => NOW_MS).runs(scope, SHA);

    expect(runs.ok && runs.value.map(run => run.id)).toEqual([2]);
    expect(asked.some(path => path.includes('check-runs?filter=all'))).toBe(false);
  });

  test('the runs screen reader stays lenient: the same bodies are an empty list, not an error', async () => {
    const bodies = new Map<string, unknown>([
      [`${BASE}/actions/runs?head_sha=${SHA}&per_page=30`, {}],
      [`${BASE}/commits/${SHA}/check-runs?per_page=100`, {}],
      [`${BASE}/commits/${SHA}/check-runs?filter=all&per_page=100`, {}],
    ]);
    const github = {
      get: async ({ path }: { path: string }) =>
        bodies.has(path)
          ? ok({ body: bodies.get(path), fromCache: false })
          : err({ code: PULLS_CODES.notFound, message: 'no' }),
    } as unknown as Pick<GithubClient, 'get'>;
    const scope = { project: PROJECT, account: FAKE_ACCOUNT, repo: { owner: 'octo', name: 'hello' } } as never;
    expect(await new CiReader(github, () => NOW_MS).runs(scope, SHA)).toEqual(ok([]));
    const strict = await new CiReader(github, () => NOW_MS, { complete: true }).runs(scope, SHA);
    expect(strict.ok).toBe(false);
  });
});

describe('the clock', () => {
  test('a queued check has runMs 0 and no start, even when GitHub gave it one', async () => {
    const github = new FakeGithub();
    seedCi(github, {
      pr: 7,
      runs: [ghRun({ id: 200, name: 'Deploy', status: 'queued', conclusion: null, created: 280, started: 285 })],
      checks: [ghCheck({ id: 900, name: 'ci/slow', status: 'queued', conclusion: null, start: 100 })],
    });
    const checks = checksOf(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 }));
    expect(checks.map(check => [check.name, check.status, check.runMs, check.start, check.end])).toEqual([
      ['Deploy', 'queued', 0, undefined, undefined],
      ['ci/slow', 'queued', 0, undefined, undefined],
    ]);
  });

  test('a running check ends, and counts its runMs, at the answer’s clock, not the reader’s earlier sample', async () => {
    const reads: Record<string, unknown> = {
      [`${BASE}/actions/runs?head_sha=${SHA}&per_page=30`]: {
        total_count: 1,
        workflow_runs: [ghRun({ id: 100, status: 'in_progress', conclusion: null })],
      },
      [`${BASE}/commits/${SHA}/check-runs?filter=all&per_page=100`]: { total_count: 0, check_runs: [] },
      [`${BASE}/actions/runs/100/jobs?filter=latest&per_page=100`]: {
        total_count: 1,
        jobs: [ghJob({ id: 1001, name: 'unit', status: 'in_progress', conclusion: null, start: 60 })],
      },
    };
    const github = {
      get: async ({ path }: { path: string }) =>
        path in reads
          ? ok({ body: reads[path], fromCache: false })
          : err({ code: PULLS_CODES.notFound, message: 'no' }),
    } as unknown as Pick<GithubClient, 'get'>;
    const projects = { find: async () => info() };
    // Every ask of the clock is one second later than the last: the reader samples first, the answer second.
    let asks = 0;
    const nowMs = () => NOW_MS + 1000 * asks++;
    const read = await ciRunsPort({ github, projects, nowMs }).ciRuns(PROJECT, REPO, { sha: SHA });
    const [unit] = checksOf(read);
    expect(asks).toBe(2);
    expect(unit?.end).toBe(new Date(NOW_MS + 1000).toISOString());
    expect(unit?.runMs).toBe(NOW_MS + 1000 - (T0 + 60_000));
  });

  test('newestPerCheck: a live check built at one instant is answered at the later one', () => {
    const live: CiRun = {
      id: 1,
      name: 'CI',
      status: 'running',
      trigger: 'push',
      attempt: 1,
      headSha: SHA,
      createdAt: at(0),
      queuedMs: 0,
      wallMs: 0,
      live: true,
      jobs: [{ id: 10, name: 'unit', status: 'running', queuedMs: 0, steps: [], start: at(60), end: NOW, live: true }],
    };
    const [unit] = newestPerCheck([live], NOW_MS + 1000);
    expect(unit).toMatchObject({ end: new Date(NOW_MS + 1000).toISOString(), runMs: NOW_MS + 1000 - (T0 + 60_000) });
  });
});

describe('the consumer fake', () => {
  const read: CiRunsRead = {
    kind: 'read',
    sha: SHA,
    checks: [
      CiCheckTimingSchema.parse({
        name: 'unit',
        runId: 1,
        attempt: 1,
        runs: 1,
        status: 'running',
        createdAt: at(0),
        queuedMs: 0,
        runMs: 5,
        live: true,
      }),
    ],
  };

  test('answers the scripted read or unknown per target, and unknown for the rest', async () => {
    const fake = fakeCiRuns([
      { target: { pr: 7 }, answer: read },
      { target: { branch: 'feature/x' }, answer: { kind: 'unknown', why: 'paused' } },
      { target: { sha: SHA }, answer: read },
    ]);
    expect(await fake.port.ciRuns(PROJECT, REPO, { pr: 7 })).toEqual(read);
    expect(await fake.port.ciRuns(PROJECT, REPO, { branch: 'feature/x' })).toEqual({ kind: 'unknown', why: 'paused' });
    expect(await fake.port.ciRuns(PROJECT, REPO, { sha: SHA.toUpperCase() })).toEqual(read);
    expect(await fake.port.ciRuns(PROJECT, REPO, { pr: 8 })).toEqual({ kind: 'unknown', why: FAKE_CI_UNSCRIPTED });
    expect(fake.asked.map(ask => ask.target)).toEqual([
      { pr: 7 },
      { branch: 'feature/x' },
      { sha: SHA.toUpperCase() },
      { pr: 8 },
    ]);
  });

  test('refuses a read the contract would not give', () => {
    const bad = { kind: 'read', sha: SHA, checks: [{ name: '' }] } as unknown as CiRunsRead;
    expect(() => fakeCiRuns([{ target: { pr: 1 }, answer: bad }])).toThrow();
  });

  ciRunsConformance('the fake', () => fakeCiRuns([{ target: { pr: 7 }, answer: read }]).port, {
    project: PROJECT,
    repo: REPO,
    target: { pr: 7 },
  });
  ciRunsConformance('the fake, nothing scripted', () => fakeCiRuns([]).port, {
    project: PROJECT,
    repo: REPO,
    target: { pr: 7 },
  });
  ciRunsConformance(
    'the real port',
    async () => {
      const github = new FakeGithub();
      seedCi(github, {
        pr: 7,
        runs: [ghRun({ id: 100 })],
        jobs: { 100: [ghJob({ id: 1001, name: 'unit', start: 3, end: 50 })] },
      });
      return await boot(github);
    },
    { project: PROJECT, repo: REPO, target: { pr: 7 } },
  );
});
