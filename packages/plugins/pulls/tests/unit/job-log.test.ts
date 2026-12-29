import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { device, ferret, fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { CiJobLogSchema, JOB_LOG_STEP_MAX, PULLS_CODES } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { splitJobLog, stripAnsi } from '../../daemon/features/ci/log-parse.ts';
import { GitAccountDisconnected } from '@ferretry/plugin-git-accounts/contract';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';
import { T0, at, ghJob, ghStep } from '../fixtures/fake-github/ci.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const ESC = String.fromCharCode(27);
/** A line at a second and a fraction of it: GitHub gives a step's start in whole seconds, and a line in fractions of one. */
const stamp = (sec: number, text: string, fraction = '1234567') => `${at(sec).replace('Z', `.${fraction}Z`)} ${text}`;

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
  // The step after it "starts" in the same second as the reason is written.
  stamp(9, '##[error]Process completed with exit code 1.', '0500000'),
  stamp(9, 'Cleaning up orphan processes', '0600000'),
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
    expect(steps[2]?.text).toBe('Cleaning up orphan processes');
    // A part of one step says one number.
    expect(steps.some(step => 'numbers' in step)).toBe(false);
  });

  const step = (number: number, name: string, start: number, conclusion = 'success') => ({
    name,
    number,
    status: 'completed',
    conclusion,
    startedAt: at(start),
    completedAt: at(start + 1),
  });
  const cut = (lines: readonly string[], steps: readonly ReturnType<typeof step>[]) =>
    splitJobLog(
      lines.join('\n'),
      steps,
      steps.some(each => each.conclusion === 'failure'),
    ).map(part => [part.number, part.failed, part.text]);

  test('a failed step keeps its reason, written in the second the next step starts in, and the next keeps its first line', () => {
    for (const [begin, shown] of [
      ['##[group]Run upload the pictures', '▸ Run upload the pictures'],
      ['Prepare all required actions', 'Prepare all required actions'],
      ['Post job cleanup.', 'Post job cleanup.'],
      ['Cleaning up orphan processes', 'Cleaning up orphan processes'],
    ] as const)
      expect(
        cut(
          [
            stamp(0, '##[group]Run water the beds'),
            // A run inside the action, in that very second, is no new step: the error comes behind it.
            stamp(4, '##[group]Run open the tap', '0500000'),
            stamp(4, 'bed 9: no water', '1000000'),
            '    a line without a time',
            stamp(4, '##[error]The pump gave up.', '1100000'),
            stamp(4, '##[error]Process completed with exit code 1.', '1200000'),
            stamp(4, 'a last word', '1300000'),
            stamp(4, begin, '3000000'),
            stamp(5, 'its own line'),
          ],
          [step(1, 'Water the beds', 0, 'failure'), step(2, 'Then', 4)],
        ),
      ).toEqual([
        [
          1,
          true,
          '▸ Run water the beds\n▸ Run open the tap\nbed 9: no water\n    a line without a time\n##[error]The pump gave up.\n##[error]Process completed with exit code 1.\na last word',
        ],
        [2, false, `${shown}\nits own line`],
      ]);
  });

  test('two failed steps one behind the other: each keeps its own reason; the last step loses nothing', () => {
    expect(
      cut(
        [
          stamp(0, '##[group]Run one'),
          stamp(3, '##[error]one broke', '1000000'),
          stamp(3, '##[group]Run two', '2000000'),
          stamp(3, '##[error]two broke', '9000000'),
        ],
        [step(1, 'One', 0, 'failure'), step(2, 'Two', 3, 'failure')],
      ),
    ).toEqual([
      [1, true, '▸ Run one\n##[error]one broke'],
      [2, true, '▸ Run two\n##[error]two broke'],
    ]);
  });

  test('a step that passed keeps its last lines and its own "##[error]", and a skipped one takes no line', () => {
    expect(
      cut(
        [
          stamp(0, '##[group]Run one'),
          stamp(2, '##[error]only said, not meant', '1000000'),
          stamp(2, 'one is done', '2000000'),
          stamp(3, '##[group]Run three', '0100000'),
          stamp(3, '##[error]three says it too', '5000000'),
          stamp(5, 'three is done', '1000000'),
          stamp(5, 'Post job cleanup.', '2000000'),
        ],
        [step(1, 'One', 0), step(2, 'Two', 2, 'skipped'), step(3, 'Three', 3), step(4, 'Post one', 5)],
      ),
    ).toEqual([
      [1, false, '▸ Run one\n##[error]only said, not meant\none is done'],
      [3, false, '▸ Run three\n##[error]three says it too\nthree is done'],
      [4, false, 'Post job cleanup.'],
    ]);
  });

  test('a step whose first line comes a second later leaves that whole second to the one before', () => {
    expect(
      cut(
        [
          stamp(0, '##[group]Run one'),
          stamp(4, 'one is done', '9000000'),
          stamp(5, '##[group]Run two', '0100000'),
          stamp(5, 'two is done', '5000000'),
        ],
        [step(1, 'One', 0), step(2, 'Two', 4)],
      ),
    ).toEqual([
      [1, false, '▸ Run one\none is done'],
      [2, false, '▸ Run two\ntwo is done'],
    ]);
  });

  test('where no line says that a step begins, only the reason of a failed one is moved', () => {
    const lines = [
      stamp(0, 'one'),
      stamp(4, '##[error]one broke', '1000000'),
      stamp(4, '##[error]exit code 1', '1500000'),
      stamp(4, 'two', '2000000'),
      stamp(7, 'two is done'),
      // Far behind the second: a beginning inside the step, not its own.
      stamp(8, '##[group]Run inside two'),
    ];
    expect(cut(lines, [step(1, 'One', 0, 'failure'), step(2, 'Two', 4)])).toEqual([
      [1, true, 'one\n##[error]one broke\n##[error]exit code 1'],
      [2, false, 'two\ntwo is done\n▸ Run inside two'],
    ]);
    expect(cut(lines, [step(1, 'One', 0), step(2, 'Two', 4)])).toEqual([
      [1, false, 'one'],
      [2, false, '##[error]one broke\n##[error]exit code 1\ntwo\ntwo is done\n▸ Run inside two'],
    ]);
  });

  test('a start given to the fraction is taken at its word', () => {
    expect(
      cut(
        [stamp(0, 'one'), stamp(4, 'two', '6000000'), stamp(4, 'Post job cleanup.', '7000000')],
        [step(1, 'One', 0), step(2, 'Two', 4.5)],
      ),
    ).toEqual([
      [1, false, 'one'],
      [2, false, 'two\nPost job cleanup.'],
    ]);
  });

  test('without step times it falls back to the ##[group] sections and marks the one with an error', () => {
    const steps = splitJobLog(LOG, [], true);
    expect(steps.map(step => step.name)).toEqual(['Log', 'Run bun test']);
    expect(steps.map(step => step.failed)).toEqual([false, true]);
  });

  test('steps that started at the same instant are ONE part named for all, failed if any failed, whatever the groups say', () => {
    const same = (name: string, number: number, conclusion: string, start = 3) => ({
      name,
      number,
      status: 'completed',
      conclusion,
      startedAt: at(start),
      completedAt: at(5),
    });
    const both = [same('Lint', 1, 'failure'), same('Cleanup', 2, 'success')];
    // As many groups as steps, but Lint writes two and fails inside the second: the error is never filed under Cleanup.
    const grouped = [
      stamp(3, '##[group]Run lint'),
      stamp(3, '##[endgroup]'),
      stamp(3, '##[group]Run lint again'),
      stamp(3, '##[error]lint broke'),
      stamp(3, '##[endgroup]'),
      stamp(3, 'cleaned'),
    ].join('\n');
    const split = splitJobLog(grouped, both, true);
    expect(split).toHaveLength(1);
    expect(split[0]).toMatchObject({ number: 1, numbers: [1, 2], name: 'Lint + Cleanup', failed: true });
    expect(CiJobLogSchema.shape.steps.safeParse(split).success).toBe(true);
    expect(split[0]?.text).toContain('lint broke');
    expect(split[0]?.text).toContain('cleaned');
    // One group per step in order gives no more evidence: still one part.
    const oneEach = [stamp(3, '##[group]Run lint'), stamp(3, '##[error]lint broke'), stamp(3, '##[group]Run cleanup')];
    expect(splitJobLog(oneEach.join('\n'), both, true)).toHaveLength(1);
    // Fractional starts are kept: the same second, different instants, are two parts, split at the fraction.
    const halves = [same('Lint', 1, 'failure', 3), same('Cleanup', 2, 'success', 3.5)];
    const fractional = [
      `${at(3).replace('Z', '.1000000Z')} lint output`,
      `${at(3).replace('Z', '.4000000Z')} ##[error]lint broke`,
      `${at(3).replace('Z', '.6000000Z')} cleaned`,
    ].join('\n');
    const apart = splitJobLog(fractional, halves, true);
    expect(apart.map(step => [step.name, step.failed])).toEqual([
      ['Lint', true],
      ['Cleanup', false],
    ]);
    expect(apart[0]?.text).toBe('lint output\n##[error]lint broke');
    expect(apart[1]?.text).toBe('cleaned');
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
    // Every step it belongs to is told by its number, in the order they ran, also the ones the name leaves out.
    expect([three[0]?.number, three[0]?.numbers]).toEqual([2, [1, 2, 3, 4]]);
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

  test('a dense group near the 2 MiB cap folds without overflowing the stack', () => {
    const small = Array.from({ length: 1000 }, (_, index) => `##[group]g ${index}\nx\n##[endgroup]`).join('\n');
    const line = 'ab';
    const count = Math.floor((2 * 1024 * 1024 - small.length - 40) / (line.length + 1));
    const dense = `##[group]dense\n${Array.from({ length: count }, () => line).join('\n')}\n##[error]boom`;
    const raw = `${small}\n${dense}`;
    expect(raw.length).toBeGreaterThan(1_900_000);
    expect(raw.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    const steps = splitJobLog(raw, [], true);
    expect(steps).toHaveLength(1001);
    const last = steps.at(-1);
    expect(last?.failed).toBe(true);
    expect(last?.text.split('\n').length).toBeGreaterThan(count);
    expect(last?.text.endsWith('##[error]boom')).toBe(true);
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
async function boot(
  github: FakeGithub,
  jobLog: (...args: unknown[]) => Promise<unknown>,
  realGate = false,
  more: Pick<Parameters<typeof testHost>[0], 'redaction'> = {},
) {
  return await testHost({
    ...more,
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

  test('a value this machine keeps secret leaves as a mark, one saved after the log was read too, and never past the bound', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ conclusion: 'failure' }));
    let calls = 0;
    let mask = (text: string): string => text;
    const host = await boot(
      github,
      async () => {
        calls += 1;
        return { text: LOG, truncated: false, endMissing: false, totalBytes: 1 };
      },
      false,
      { redaction: { read: async fn => await fn({ text: (text: string) => mask(text) } as never) } },
    );
    const read = async () => CiJobLogSchema.parse((await host.request('GET', path(55), { as: owner() })).json());
    expect(JSON.stringify(await read())).toContain('expected 2 got 3');
    mask = text => text.replaceAll('2 got 3', '[secret:PUMP]').replaceAll('Run tests', '[secret:NAME]');
    const later = await read();
    expect(calls).toBe(1);
    expect(JSON.stringify(later)).not.toContain('2 got 3');
    expect(later.steps.find(step => step.failed)?.name).toBe('[secret:NAME]');
    expect(later.steps.find(step => step.failed)?.text).toContain('expected [secret:PUMP]');
    mask = text => `${'#'.repeat(JOB_LOG_STEP_MAX)}${text}`;
    const long = await read();
    expect(long.steps[1]?.text).toHaveLength(JOB_LOG_STEP_MAX);
    expect(long.steps[1]?.text.endsWith('exit code 1.')).toBe(true);
  });

  test('a step’s name is masked whole and cut after: a value that stands across the cut is hidden too', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', { ...job({ conclusion: 'failure' }), steps: [] });
    const hidden = 'the green door by the pond';
    const lead = 'x'.repeat(490);
    const host = await boot(
      github,
      async () => ({
        text: [stamp(1, `##[group]${lead}${hidden}`), stamp(2, 'ran'), stamp(3, '##[error]no')].join('\n'),
        truncated: false,
        endMissing: false,
        totalBytes: 1,
      }),
      false,
      {
        redaction: {
          read: async fn => await fn({ text: (text: string) => text.replaceAll(hidden, '[secret:PUMP]') } as never),
        },
      },
    );
    const log = CiJobLogSchema.parse((await host.request('GET', path(55), { as: owner() })).json());
    const name = log.steps.find(step => step.name.startsWith('xxx'))?.name;
    expect(name).toBe(`${lead}[secret:PUMP]`.slice(0, 500));
    expect(JSON.stringify(log)).not.toContain('the green');
  });

  test('a masker that cannot answer refuses the log', async () => {
    const github = new FakeGithub();
    github.set('/repos/octo/hello/actions/jobs/55', job({ conclusion: 'failure' }));
    const host = await boot(
      github,
      async () => ({ text: LOG, truncated: false, endMissing: false, totalBytes: 1 }),
      false,
      {
        redaction: {
          read: async () => {
            throw new Error('the vault is shut');
          },
        },
      },
    );
    const answer = await host.request('GET', path(55), { as: owner() });
    expect(answer.status).toBeGreaterThanOrEqual(500);
    expect(String(answer.body)).not.toContain('got 3');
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
    const denied = await host.request('GET', path(55), { as: owner() });
    expect([denied.status, denied.json<{ code?: string }>().code]).toEqual([502, PULLS_CODES.denied]);
    // Which permission is missing, for which repository, and that signing in again is not the cure.
    for (const words of ['“repo” permission', 'octo/hello', 'Connecting the account again changes nothing'])
      expect(denied.body).toContain(words);
    expect(denied.body).not.toContain('Connect the account again');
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
