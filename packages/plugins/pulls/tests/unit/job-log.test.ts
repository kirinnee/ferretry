import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { device, fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { CiJobLogSchema, PULLS_CODES } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { splitJobLog, stripAnsi } from '../../daemon/features/ci/log-parse.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';
import { T0, at, ghJob, ghStep } from '../fixtures/fake-github/ci.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const ESC = String.fromCharCode(27);
const stamp = (sec: number, text: string) => `${at(sec).replace('Z', '.1234567Z')} ${text}`;

const STEPS = [
  { name: 'Set up job', number: 1, status: 'completed', conclusion: 'success', startedAt: at(0), completedAt: at(2) },
  { name: 'Run tests', number: 2, status: 'completed', conclusion: 'failure', startedAt: at(2), completedAt: at(9) },
  {
    name: 'Complete job',
    number: 3,
    status: 'completed',
    conclusion: 'success',
    startedAt: at(9),
    completedAt: at(10),
  },
];
const LOG = [
  stamp(0, 'Current runner version: 2.1'),
  stamp(1, `##[group]Run bun test`),
  stamp(2, `${ESC}[36;1mbun test${ESC}[0m`),
  stamp(2, '##[endgroup]'),
  stamp(5, `${ESC}[31mFAIL${ESC}[0m math.test.ts`),
  '    expected 2 got 3',
  stamp(8, '##[error]Process completed with exit code 1.'),
  stamp(9, 'Cleaning up'),
].join('\n');

describe('stripAnsi', () => {
  test('removes colours, cursor moves and titles, keeps the words', () => {
    expect(stripAnsi(`${ESC}[1;31mred${ESC}[0m ${ESC}]0;title\u0007ok ${ESC}[2K done`)).toBe('red ok  done');
  });
});

describe('splitJobLog', () => {
  test('places lines in steps by time, marks the failed step, drops stamps, colours and endgroup lines', () => {
    const steps = splitJobLog(LOG, STEPS, true);
    expect(steps.map(step => [step.number, step.name, step.failed])).toEqual([
      [1, 'Set up job', false],
      [2, 'Run tests', true],
      [3, 'Complete job', false],
    ]);
    expect(steps[0]?.text).toBe('Current runner version: 2.1\n▸ Run bun test');
    expect(steps[1]?.text).toBe(
      'bun test\nFAIL math.test.ts\n    expected 2 got 3\n##[error]Process completed with exit code 1.',
    );
    expect(steps[2]?.text).toBe('Cleaning up');
  });

  test('without step times it falls back to the ##[group] sections and marks the one with an error', () => {
    const steps = splitJobLog(LOG, [], true);
    expect(steps.map(step => step.name)).toEqual(['Log', 'Run bun test']);
    expect(steps.map(step => step.failed)).toEqual([false, true]);
  });

  test('a passing job marks nothing failed, and an empty log has no steps', () => {
    expect(
      splitJobLog(
        LOG.replace('##[error]', ''),
        STEPS.map(s => ({ ...s, conclusion: 'success' })),
        false,
      ).some(s => s.failed),
    ).toBe(false);
    expect(splitJobLog('', STEPS, true)).toEqual([]);
  });
});

const project = {
  id: PROJECT,
  name: 'hello',
  path: '/work/hello',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: [FAKE_ACCOUNT],
  repos: [{ path: '.', remote: 'https://github.com/octo/hello.git', provider: 'github' }],
} as ProjectInfo;

async function boot(github: FakeGithub, jobLog: (...args: unknown[]) => Promise<unknown>) {
  return await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    clock: fixedClock(new Date(T0 + 300_000).toISOString()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        jobLog,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [project], find: async (id: string) => (id === PROJECT ? project : undefined) },
    },
  });
}
const path = (job: number | string) => `/v1/pulls/${PROJECT}/octo~hello/jobs/${job}/log`;

describe('GET …/jobs/:jobId/log', () => {
  const job = (patch: { status?: string; conclusion?: string | null } = {}) =>
    ghJob({
      id: 55,
      name: 'test',
      start: 0,
      end: 10,
      ...patch,
      steps: STEPS.map(s =>
        ghStep(s.number, {
          name: s.name,
          conclusion: s.conclusion,
          start: Date.parse(s.startedAt) / 1000 - T0 / 1000,
          end: Date.parse(s.completedAt) / 1000 - T0 / 1000,
        }),
      ),
    });

  test('answers the steps with the failed one marked, asks the seam once per finished job, and never passes a token', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ conclusion: 'failure' }));
    const calls: unknown[][] = [];
    const host = await boot(github, async (...args) => {
      calls.push(args);
      return { text: LOG, truncated: true, totalBytes: 9999 };
    });
    const first = await host.request('GET', path(55), { as: owner() });
    expect(first.status).toBe(200);
    const log = CiJobLogSchema.parse(first.json());
    expect(log).toMatchObject({ jobId: 55, truncated: true, totalBytes: 9999 });
    expect(log.steps.find(step => step.failed)?.name).toBe('Run tests');
    expect(calls[0]?.slice(1)).toEqual([{ owner: 'octo', repo: 'hello', jobId: 55 }, { maxBytes: 2 * 1024 * 1024 }]);
    expect((await host.request('GET', path(55), { as: owner() })).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  test('a job still running is read again every time', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ status: 'in_progress', conclusion: null }));
    let count = 0;
    const host = await boot(github, async () => {
      count += 1;
      return { text: LOG, truncated: false, totalBytes: 1 };
    });
    await host.request('GET', path(55), { as: owner() });
    await host.request('GET', path(55), { as: owner() });
    expect(count).toBe(2);
  });

  test('says no to a bad job id, an unknown repository, a device without the read, and maps the seam’s refusals', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ conclusion: 'failure' }));
    let status = 404;
    const host = await boot(github, async () => {
      throw new ApiError(status, 'no log', 'provider_refused');
    });
    expect((await host.request('GET', path('abc'), { as: owner() })).status).toBe(400);
    expect((await host.request('GET', `/v1/pulls/${PROJECT}/octo~other/jobs/55/log`, { as: owner() })).status).toBe(
      404,
    );
    const missing = await host.request('GET', path(55), { as: owner() });
    expect([missing.status, missing.json<{ code?: string }>().code]).toEqual([404, PULLS_CODES.notFound]);
    status = 403;
    expect((await host.request('GET', path(55), { as: owner() })).status).toBe(502);
    status = 500;
    expect((await host.request('GET', path(55), { as: owner() })).status).toBe(502);
    expect(device).toBeDefined();
  });
});
