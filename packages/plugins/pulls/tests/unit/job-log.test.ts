import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { device, ferret, fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { CiJobLogSchema, PULLS_CODES } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { splitJobLog, stripAnsi } from '../../daemon/features/ci/log-parse.ts';
import { GitAccountDisconnected } from '@ferretry/plugin-git-accounts/contract';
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

  test('steps that started in the same second: one section each when the groups say so, else ONE part named for all, failed if any failed', () => {
    const same = (name: string, number: number, conclusion: string) => ({
      name,
      number,
      status: 'completed',
      conclusion,
      startedAt: at(3),
      completedAt: at(5),
    });
    const both = [same('Lint', 1, 'failure'), same('Cleanup', 2, 'success')];
    const grouped = [
      stamp(3, '##[group]Run lint'),
      stamp(3, '##[endgroup]'),
      stamp(3, '##[error]lint broke'),
      stamp(3, '##[group]Run cleanup'),
      stamp(3, 'cleaned'),
    ].join('\n');
    const split = splitJobLog(grouped, both, true);
    expect(split.map(step => [step.number, step.name, step.failed])).toEqual([
      [1, 'Lint', true],
      [2, 'Cleanup', false],
    ]);
    expect(split[0]?.text).toContain('lint broke');
    // No groups to tell them apart: the failure is never filed under the passing step.
    const plain = splitJobLog([stamp(3, '##[error]lint broke'), stamp(3, 'cleaned')].join('\n'), both, true);
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ number: 1, name: 'Lint + Cleanup', failed: true });
    expect(plain[0]?.text).toContain('lint broke');
    // Three steps in one second with a failed one in the middle: it stays named first and marked.
    const three = splitJobLog(
      stamp(3, '##[error]x'),
      [same('A', 1, 'success'), same('B', 2, 'failure'), same('C', 3, 'success'), same('D', 4, 'success')],
      true,
    );
    expect(three[0]?.name).toBe('B + A + C + 1 more');
    expect(three[0]?.failed).toBe(true);
  });

  test('a log with more groups than the wire allows is folded into one last part that keeps its failure', () => {
    const groups = Array.from({ length: 1002 }, (_, index) =>
      [`##[group]test ${index}`, `ran ${index}`, index === 1001 ? '##[error]boom' : '##[endgroup]'].join('\n'),
    ).join('\n');
    const steps = splitJobLog(groups, [], true);
    expect(steps.length).toBeLessThanOrEqual(1001);
    expect(CiJobLogSchema.shape.steps.safeParse(steps).success).toBe(true);
    const last = steps.at(-1);
    expect(last?.failed).toBe(true);
    expect(last?.text).toContain('boom');
    expect(last?.text).toContain('ran 1000');
    expect(steps.map(step => step.text).join('\n')).toContain('ran 5');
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

/** `realGate`: the host's own admission (a ferret or a device is judged as it would be), not a stand-in that admits the owner. */
async function boot(github: FakeGithub, jobLog: (...args: unknown[]) => Promise<unknown>, realGate = false) {
  return await testHost({
    plugins: [daemon],
    ...(realGate ? {} : { gate: new StandInAdmission(() => ownerStanding()) }),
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
      return { text: LOG, truncated: true, endMissing: false, totalBytes: 9999 };
    });
    const first = await host.request('GET', path(55), { as: owner() });
    expect(first.status).toBe(200);
    const log = CiJobLogSchema.parse(first.json());
    expect(log).toMatchObject({ jobId: 55, truncated: true, endMissing: false, totalBytes: 9999 });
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
      return { text: LOG, truncated: false, endMissing: false, totalBytes: 1 };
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
  });

  test('a ferret is refused and a device without the pulls read is refused, before GitHub or the seam is asked', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ conclusion: 'failure' }));
    let asked = 0;
    const host = await boot(
      github,
      async () => {
        asked += 1;
        return { text: LOG, truncated: false, endMissing: false, totalBytes: 1 };
      },
      true,
    );
    const asFerret = await host.request('GET', path(55), { as: ferret('f1') });
    expect(asFerret.status).toBeGreaterThanOrEqual(400);
    expect(asFerret.status).toBeLessThan(500);
    const asDevice = await host.request('GET', path(55), { as: device('d1', []) });
    expect([401, 403]).toContain(asDevice.status);
    expect(asked).toBe(0);
    expect(github.seen).toEqual([]);
  });

  test('a log being read while its account is removed (and reconnected under the same id) is neither kept nor served', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ conclusion: 'failure' }));
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let calls = 0;
    const host = await boot(github, async () => {
      calls += 1;
      if (calls === 1) await held;
      return { text: LOG, truncated: false, endMissing: false, totalBytes: 1 };
    });
    const pending = host.request('GET', path(55), { as: owner() });
    await host.settle();
    host.emit(GitAccountDisconnected, { id: FAKE_ACCOUNT as never });
    await host.settle();
    release();
    const stale = await pending;
    expect(stale.status).toBe(409);
    // The reconnected account asks again: nothing of the old read was kept, so the seam is asked, not a cache.
    const fresh = await host.request('GET', path(55), { as: owner() });
    expect(fresh.status).toBe(200);
    expect(calls).toBe(2);
    expect((await host.request('GET', path(55), { as: owner() })).status).toBe(200);
    expect(calls).toBe(2);
  });

  test('says when the end of a very long log was never read', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ conclusion: 'failure' }));
    const host = await boot(github, async () => ({
      text: LOG,
      truncated: true,
      endMissing: true,
      totalBytes: 64 << 20,
    }));
    const log = CiJobLogSchema.parse((await host.request('GET', path(55), { as: owner() })).json());
    expect(log).toMatchObject({ truncated: true, endMissing: true });
  });
});
