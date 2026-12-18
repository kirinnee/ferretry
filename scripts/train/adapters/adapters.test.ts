import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../tests/world.ts';
import { parseManifest, formatManifest } from '../lib/manifest.ts';
import { EMPTY_STATE } from '../lib/types.ts';
import { parseArgs } from '../train.ts';
import { GhApi, GhError, parseResponse, type EtagCache } from './api.ts';
import {
  failedTestFiles,
  failureReport,
  gateFiles,
  runnerLost,
  vcpuMinutes,
  vcpuOf,
  type RawJob,
} from './ci-report.ts';
import { FyAdapter } from './fy.ts';
import { GhAdapter } from './gh.ts';
import { GitAdapter } from './git.ts';
import { NamespaceAdapter } from './namespace.ts';
import { type Runner, type RunResult, bunRunner } from './runner.ts';
import { FileEtags, FileState } from './state.ts';

const config = loadConfig();
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'train-'));
  made.push(dir);
  return dir;
};

const response = (status: number, headers: Record<string, string>, body: string): RunResult => ({
  status: status >= 400 ? 1 : 0,
  stdout: `HTTP/2.0 ${status} X\n${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n\n${body}`,
  stderr: '',
});

/** A runner that answers from a queue and remembers what it was asked. */
function script(answers: RunResult[]): Runner & { calls: string[][]; inputs: (string | undefined)[] } {
  const calls: string[][] = [];
  const inputs: (string | undefined)[] = [];
  return {
    calls,
    inputs,
    async run(command, options) {
      calls.push([...command]);
      inputs.push(options?.input);
      const next = answers.shift();
      if (next === undefined) throw new Error(`unexpected call: ${command.join(' ')}`);
      return next;
    },
  };
}

function clock() {
  const state = { t: 1_000_000, slept: [] as number[] };
  return {
    state,
    sleeper: {
      now: () => state.t,
      sleep: async (ms: number): Promise<void> => {
        state.slept.push(ms);
        state.t += ms;
      },
    },
  };
}

const memoryEtags = (): EtagCache & { map: Map<string, { etag: string; body: unknown }> } => {
  const map = new Map<string, { etag: string; body: unknown }>();
  return { map, get: path => map.get(path), set: (path, etag, body) => void map.set(path, { etag, body }) };
};

describe('GhApi', () => {
  test('2: coloured CI logs are read as data even when gh defaults to refusing terminal escapes', async () => {
    const log = '\u001b[31mpackages/plugins/a/tests/unit/x.test.ts:\u001b[0m\n(fail) regression';
    const runner = script([{ status: 0, stdout: log, stderr: '' }]);
    const api = new GhApi(config, runner, clock().sleeper, memoryEtags());
    expect(failedTestFiles(await api.getText('repos/x/actions/jobs/1/logs'))).toEqual([
      'packages/plugins/a/tests/unit/x.test.ts',
    ]);
    expect(runner.calls[0]).toContain('--allow-escape-sequences');
  });
  test('a response is split into status, headers and body', () => {
    const parsed = parseResponse('HTTP/2.0 304 Not Modified\nEtag: "abc"\nRetry-After: 7\n\n');
    expect(parsed.status).toBe(304);
    expect(parsed.headers.get('etag')).toBe('"abc"');
    expect(parsed.headers.get('retry-after')).toBe('7');
  });

  test('a conditional read sends the stored ETag, and a 304 answers from the cache for free', async () => {
    const etags = memoryEtags();
    const runner = script([response(200, { ETag: '"v1"' }, '{"n":1}'), response(304, {}, '')]);
    const api = new GhApi(config, runner, clock().sleeper, etags);
    expect(await api.get('repos/x/actions/runs', { conditional: true })).toEqual({ n: 1 });
    expect(await api.get('repos/x/actions/runs', { conditional: true })).toEqual({ n: 1 });
    expect(runner.calls[0]).not.toContain('If-None-Match: "v1"');
    expect(runner.calls[1]).toContain('If-None-Match: "v1"');
  });

  test('writes are serial and at least 1 s apart', async () => {
    const c = clock();
    const runner = script([response(201, {}, '{}'), response(201, {}, '{}'), response(201, {}, '{}')]);
    const api = new GhApi(config, runner, c.sleeper, memoryEtags());
    await api.write('POST', 'a', {});
    await api.write('POST', 'b', {});
    await api.write('POST', 'c', {});
    expect(c.state.slept).toEqual([1000, 1000]);
  });

  test('a rate limit waits for Retry-After (never less than the configured back-off) and retries', async () => {
    const c = clock();
    const runner = script([
      response(403, { 'Retry-After': '5' }, '{"message":"secondary rate limit"}'),
      response(201, {}, '{"ok":true}'),
    ]);
    const api = new GhApi(config, runner, c.sleeper, memoryEtags());
    expect(await api.write('POST', 'a', {})).toEqual({ ok: true });
    expect(c.state.slept).toEqual([60_000]); // max(5 s asked, 60 s configured)
    const slow = script([response(429, { 'Retry-After': '120' }, ''), response(201, {}, '{}')]);
    const c2 = clock();
    await new GhApi(config, slow, c2.sleeper, memoryEtags()).write('POST', 'a', {});
    expect(c2.state.slept).toEqual([120_000]);
  });

  test('a real refusal throws with the status; deleting what is already gone is fine', async () => {
    const api = new GhApi(config, script([response(422, {}, '{"message":"no"}')]), clock().sleeper, memoryEtags());
    await expect(api.write('POST', 'a', {})).rejects.toBeInstanceOf(GhError);
    const gone = new GhApi(config, script([response(404, {}, '{}')]), clock().sleeper, memoryEtags());
    expect(await gone.write('DELETE', 'a')).toBeUndefined();
  });
});

describe('GhAdapter.snapshot', () => {
  const node = (number: number, over: Record<string, unknown> = {}) => ({
    number,
    title: `t${number}`,
    body: '',
    url: `https://github.com/kirinnee/ferretry/pull/${number}`,
    isDraft: false,
    createdAt: '2026-12-18T10:00:00Z',
    headRefName: `feat/${number}`,
    headRefOid: `abc${number}`,
    headRepository: { nameWithOwner: 'kirinnee/ferretry' },
    baseRefName: 'rebuild/5.0-after',
    labels: { nodes: [{ name: 'ready' }] },
    timelineItems: {
      nodes: [
        { createdAt: '2026-12-18T11:00:00Z', label: { name: 'ready' } },
        { createdAt: '2026-12-18T12:00:00Z', label: { name: 'reviewing' } },
        { createdAt: '2026-12-18T13:00:00Z', label: { name: 'ready' } },
      ],
    },
    commits: {
      nodes: [
        {
          commit: {
            oid: `abc${number}`,
            message: 'm',
            committedDate: '2026-12-18T13:00:00Z',
            status: {
              contexts: [
                { context: 'Ready CI', state: 'SUCCESS', createdAt: '2026-12-18T13:05:00Z', targetUrl: 'https://run' },
              ],
            },
          },
        },
      ],
    },
    ...over,
  });
  const page = (nodes: unknown[], hasNextPage: boolean) =>
    response(
      200,
      {},
      JSON.stringify({
        data: {
          viewer: { login: 'kirinnee' },
          repository: { pullRequests: { pageInfo: { hasNextPage, endCursor: hasNextPage ? 'c1' : null }, nodes } },
        },
      }),
    );

  test('pages of 100 are followed to the end; PRs and train PRs are split; the label time is the LAST ready', async () => {
    const train = node(9000, {
      headRefName: 'train/12',
      commits: {
        nodes: [
          {
            commit: {
              oid: 't',
              message: 'chore(train): manifest\n\nTrain: 12',
              committedDate: '2026-12-18T14:00:00Z',
              status: {
                contexts: [
                  { context: 'Train CI', state: 'SUCCESS', createdAt: '2026-12-18T14:30:00Z' },
                  { context: 'Full CI', state: 'PENDING', createdAt: '2026-12-18T14:01:00Z' },
                ],
              },
            },
          },
        ],
      },
    });
    const runner = script([page([node(1)], true), page([node(2, { isDraft: true }), train], false)]);
    const gh = new GhAdapter(
      config,
      new GhApi(config, runner, clock().sleeper, memoryEtags()),
      runner,
      clock().sleeper,
    );
    const snap = await gh.snapshot();
    expect(snap.viewer).toBe('kirinnee');
    expect(snap.prs.map(p => p.number)).toEqual([1, 2]);
    expect(snap.prs[0]?.readyAt).toBe('2026-12-18T13:00:00Z');
    expect(snap.prs[0]?.readyCi).toEqual({ state: 'success', at: '2026-12-18T13:05:00Z', url: 'https://run' });
    expect(snap.prs[1]?.draft).toBe(true);
    expect(snap.trains).toHaveLength(1);
    expect(snap.trains[0]?.trainCi.state).toBe('success');
    expect(snap.trains[0]?.fullCi.state).toBe('pending');
    expect(snap.trains[0]?.headMessage).toContain('Train: 12');
    expect(runner.calls).toHaveLength(2);
    expect(JSON.parse(runner.inputs[1] ?? '{}').variables.after).toBe('c1');
  });

  test('a graphql error is loud', async () => {
    const runner = script([response(200, {}, JSON.stringify({ errors: [{ message: 'bad' }] }))]);
    await expect(
      new GhAdapter(
        config,
        new GhApi(config, runner, clock().sleeper, memoryEtags()),
        runner,
        clock().sleeper,
      ).snapshot(),
    ).rejects.toThrow('bad');
  });

  test('7: train candidates must target the configured base and have a same-repository head', async () => {
    const runner = script([
      page(
        [
          node(1, { headRefName: 'train/1', baseRefName: 'main' }),
          node(2, { headRefName: 'train/2', headRepository: { nameWithOwner: 'fork/ferretry' } }),
          node(3, { headRefName: 'train/3' }),
        ],
        false,
      ),
    ]);
    const snap = await new GhAdapter(
      config,
      new GhApi(config, runner, clock().sleeper, memoryEtags()),
      runner,
      clock().sleeper,
    ).snapshot();
    expect(snap.trains.map(pr => pr.number)).toEqual([3]);
  });
});

describe('2: the report belongs to the run behind the current Train CI status', () => {
  const verdict = { state: 'failure' as const, url: 'https://github.com/kirinnee/ferretry/actions/runs/42' };
  const run = (attempt = 1, over: object = {}) =>
    response(
      200,
      {},
      JSON.stringify({
        id: 42,
        run_attempt: attempt,
        head_sha: 'sha',
        status: 'completed',
        conclusion: 'failure',
        html_url: verdict.url,
        ...over,
      }),
    );
  const adapter = (runner: Runner) =>
    new GhAdapter(config, new GhApi(config, runner, clock().sleeper, memoryEtags()), runner, clock().sleeper);

  test('Quick Checks logs supply unit failures, and aggregate Full CI does not mask infrastructure', async () => {
    const jobs = (quick: string) =>
      response(
        200,
        {},
        JSON.stringify({
          jobs: [
            { id: 7, name: 'Quick Checks', conclusion: quick, labels: [], steps: [{ conclusion: 'failure' }] },
            { id: 8, name: 'Full CI', conclusion: 'failure', labels: [], steps: [{ conclusion: 'failure' }] },
          ],
        }),
      );
    const runner = script([
      run(),
      jobs('failure'),
      { status: 0, stdout: 'packages/plugins/a/tests/unit/x.test.ts:\n(fail) regression', stderr: '' },
    ]);
    const report = await adapter(runner).failureReport('sha', verdict);
    expect(report?.jobs).toHaveLength(1);
    expect(report?.jobs[0]?.files).toEqual(['packages/plugins/a/tests/unit/x.test.ts']);
    expect(runner.calls[0]?.join(' ')).toContain('actions/runs/42');
    expect(runner.calls.some(call => call.join(' ').includes('head_sha='))).toBe(false);
    const infra = await adapter(script([run(), jobs('timed_out')])).failureReport('sha', verdict);
    expect(infra?.jobs.map(job => [job.name, job.conclusion])).toEqual([['Quick Checks', 'timed_out']]);
  });

  test('an infra rerun waits for its next completed attempt and rejects an unrelated head', async () => {
    const runner = script([run(), run(2, { status: 'in_progress' }), run(2), response(200, {}, '{"jobs":[]}')]);
    const gh = adapter(runner);
    expect(await gh.failureReport('sha', verdict, { id: 42, attempt: 1 })).toBeUndefined();
    expect(await gh.failureReport('sha', verdict, { id: 42, attempt: 1 })).toBeUndefined();
    expect((await gh.failureReport('sha', verdict, { id: 42, attempt: 1 }))?.attempt).toBe(2);
    expect(runner.calls.at(-1)?.join(' ')).toContain('/42/attempts/2/jobs');
    expect(await adapter(script([run(1, { head_sha: 'other' })])).failureReport('sha', verdict)).toBeUndefined();
    expect(
      await adapter(script([])).failureReport('sha', {
        state: 'failure',
        url: 'https://github.com/other/repo/actions/runs/42',
      }),
    ).toBeUndefined();
  });
});

test('8: an in-progress workflow can still have a queued Namespace job', async () => {
  const runner = script([
    response(200, {}, '{"workflow_runs":[]}'),
    response(200, {}, '{"workflow_runs":[{"id":42}]}'),
    response(
      200,
      {},
      JSON.stringify({
        jobs: [
          { status: 'completed', labels: [], created_at: '2026-12-18T10:00:00Z' },
          { status: 'queued', labels: ['nscloud-ubuntu-24.04-amd64-8x16'], created_at: '2026-12-18T10:05:00Z' },
        ],
      }),
    ),
  ]);
  const ns = new NamespaceAdapter(
    config.repo,
    new GhApi(config, runner, clock().sleeper, memoryEtags()),
    () => new Date('2026-12-18T10:10:00Z'),
  );
  expect(await ns.oldestQueuedMinutes()).toBe(5);
  expect(runner.calls[1]?.join(' ')).toContain('status=in_progress');
});

describe('CI report parsing', () => {
  const job = (over: Partial<RawJob>): RawJob => ({
    id: 1,
    name: 'Unit Tests',
    conclusion: 'failure',
    labels: ['nscloud-ubuntu-22.04-amd64-8x16'],
    steps: [{ conclusion: 'success' }, { conclusion: 'failure' }],
    startedAt: '2026-12-18T10:00:00Z',
    completedAt: '2026-12-18T10:10:00Z',
    ...over,
  });
  test('failing files from both log shapes, ANSI and timestamps stripped', () => {
    const log = [
      '2026-12-18T10:00:00.1Z \u001b[31m❌ shard-3 38s 12 pass 1 fail packages/plugins/a/tests/integration/x.test.ts\u001b[0m',
      '2026-12-18T10:00:01.0Z packages/plugins/b/tests/unit/y.test.ts:',
      '2026-12-18T10:00:01.1Z (pass) fine [1ms]',
      '2026-12-18T10:00:01.2Z (fail) y > breaks [2ms]',
      '2026-12-18T10:00:02.0Z packages/plugins/c/tests/unit/z.test.ts:',
      '2026-12-18T10:00:02.1Z (pass) fine [1ms]',
    ].join('\n');
    expect(failedTestFiles(log)).toEqual([
      'packages/plugins/a/tests/integration/x.test.ts',
      'packages/plugins/b/tests/unit/y.test.ts',
    ]);
  });
  test('gate files come from error lines only', () => {
    expect(
      gateFiles('ok scripts/a.ts\n❌ typecheck: scripts/train/x.ts:12 is wrong\nerror in config/train.yaml'),
    ).toEqual(['config/train.yaml', 'scripts/train/x.ts']);
  });
  test('a job that failed with no failing step lost its runner; vCPU-minutes follow the runner size', () => {
    expect(runnerLost(job({ steps: [{ conclusion: 'success' }, { conclusion: 'cancelled' }] }))).toBe(true);
    expect(runnerLost(job({}))).toBe(false);
    expect(vcpuOf(['nscloud-ubuntu-22.04-amd64-4x8'])).toBe(4);
    expect(vcpuMinutes([job({})])).toBe(80);
  });
  test('the report keeps failed jobs only, with kind, files and loss', () => {
    const report = failureReport(
      { id: 7, url: 'u' },
      [
        job({ id: 1 }),
        job({ id: 2, name: 'Format', conclusion: 'success' }),
        job({ id: 3, name: 'Integration Tests', conclusion: 'cancelled', steps: [] }),
      ],
      new Map([[1, 'packages/a/tests/unit/q.test.ts:\n(fail) q [1ms]']]),
    );
    expect(report.jobs.map(j => [j.name, j.kind, j.files, j.runnerLost])).toEqual([
      ['Unit Tests', 'unit', ['packages/a/tests/unit/q.test.ts'], false],
      ['Integration Tests', 'int', [], false],
    ]);
  });
});

describe('FyAdapter', () => {
  test('a lead that cannot be reached is false; the board line is a merge patch carrying the task revision', async () => {
    const runner = script([
      { status: 1, stdout: '', stderr: 'no such session' },
      { status: 0, stdout: 'revision: 4\ntitle: x\n', stderr: '' },
      { status: 0, stdout: '', stderr: '' },
    ]);
    const fy = new FyAdapter(runner);
    expect(await fy.send('lizzette', 'blocker', 'x')).toBe(false);
    await fy.boardStatus('F77', 'train 1: 4 PRs, testing, ETA 12:40 PM');
    expect(runner.calls[0]).toEqual(['fy', 'send', 'lizzette', '--kind', 'blocker', 'x']);
    expect(JSON.parse(runner.inputs[2] ?? '{}')).toEqual({
      revision: 4,
      status: { now: 'train 1: 4 PRs, testing, ETA 12:40 PM' },
    });
  });
});

describe('FileState', () => {
  test('a saved state loads back whole; a file that does not parse is ignored, not trusted', async () => {
    const dir = tmp();
    const logs: string[] = [];
    const state = new FileState(
      dir,
      line => logs.push(line),
      () => Date.now(),
    );
    expect(await state.load()).toEqual(EMPTY_STATE);
    const full = {
      ...EMPTY_STATE,
      lastN: 3,
      followOn: true,
      alarms: { k: 'v' },
      ejectedAt: { '3': 'abc' },
      commented: ['a'],
      history: [{ n: 1, outcome: 'landed' as const, cutAt: 'a', endedAt: 'b', wallMinutes: 12 }],
    };
    await state.save(full);
    expect(await state.load()).toEqual(JSON.parse(JSON.stringify(full)));
    writeFileSync(join(dir, 'state.json'), '{"lastN":"three"}');
    expect(await state.load()).toEqual(EMPTY_STATE);
    expect(logs[0]).toContain('state.json ignored');
  });
  test('the hold file: absent, present, and how old', async () => {
    const dir = tmp();
    const state = new FileState(
      dir,
      () => {},
      () => Date.now(),
    );
    expect((await state.hold()).present).toBe(false);
    writeFileSync(join(dir, 'hold'), '');
    const old = new Date(Date.now() - 5 * 3_600_000);
    utimesSync(join(dir, 'hold'), old, old);
    const hold = await state.hold();
    expect(hold.present).toBe(true);
    expect(hold.ageHours).toBeGreaterThan(4.9);
  });
  test('the ETag cache keeps the newest 40 entries', () => {
    const dir = tmp();
    const etags = new FileEtags(join(dir, 'e.json'));
    for (let i = 0; i < 45; i++) etags.set(`p${i}`, `e${i}`, i);
    expect(etags.get('p0')).toBeUndefined();
    expect(new FileEtags(join(dir, 'e.json')).get('p44')).toEqual({ etag: 'e44', body: 44 });
  });
});

describe('GitAdapter against real git', () => {
  const git = async (cwd: string, ...args: string[]): Promise<string> => {
    const result = await bunRunner.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };

  async function repo() {
    const root = tmp();
    const origin = join(root, 'origin.git');
    const seed = join(root, 'seed');
    mkdirSync(seed);
    await git(root, 'init', '--bare', '--initial-branch=base', origin);
    await git(seed, 'init', '--initial-branch=base');
    // The adapter invokes git itself; CI has no global identity. Linked worktrees share these fixture-local settings.
    await git(seed, 'config', 'user.name', 'train-test');
    await git(seed, 'config', 'user.email', 'train-test@example.invalid');
    await git(seed, 'config', 'commit.gpgsign', 'false');
    writeFileSync(join(seed, 'a.txt'), 'one\n');
    writeFileSync(join(seed, 'c.txt'), 'c\n');
    await git(seed, 'add', '.');
    await git(seed, 'commit', '-m', 'base');
    await git(seed, 'remote', 'add', 'origin', origin);
    await git(seed, 'push', 'origin', 'base');
    const branch = async (name: string, file: string, text: string): Promise<string> => {
      await git(seed, 'switch', '--create', name, 'base');
      writeFileSync(join(seed, file), text);
      await git(seed, 'commit', '-am', name);
      const sha = await git(seed, 'rev-parse', 'HEAD');
      await git(seed, 'push', 'origin', name);
      return sha;
    };
    const a = await branch('pr-a', 'a.txt', 'A\n');
    const b = await branch('pr-b', 'a.txt', 'B\n'); // conflicts with pr-a
    const c = await branch('pr-c', 'c.txt', 'C\n');
    const build = join(root, 'build');
    const cutter = join(root, 'cutter');
    await git(seed, 'fetch', 'origin');
    await git(seed, 'worktree', 'add', '--detach', build, 'origin/base');
    await git(seed, 'worktree', 'add', '--detach', cutter, 'origin/base');
    for (const [path, role] of [
      [build, 'build'],
      [cutter, 'cutter'],
    ])
      writeFileSync(
        join(await git(path as string, 'rev-parse', '--absolute-git-dir'), 'fy-train-role'),
        role as string,
      );
    const adapter = new GitAdapter({ build, cutter, remote: 'origin', base: 'base' }, bunRunner, {
      reach: async () => ({ full: false, plugins: new Set(), changed: [] }),
      packages: async () => [],
    });
    const baseSha = await git(seed, 'rev-parse', 'base');
    return { adapter, origin, seed, build, cutter, baseSha, a, b, c, git };
  }

  test('build merges --no-ff in order, leaves out the conflict with its files, and writes the manifest as the last commit', async () => {
    const r = await repo();
    await r.adapter.fetch();
    const plan = {
      n: 1,
      baseSha: r.baseSha,
      members: [
        { pr: 1, sha: r.a },
        { pr: 2, sha: r.b },
        { pr: 3, sha: r.c },
      ],
      fixes: [],
    };
    const result = await r.adapter.build(plan);
    expect(result.merged.map(m => m.pr)).toEqual([1, 3]);
    expect(result.conflicts).toEqual([{ pr: 2, files: ['a.txt'] }]);
    const manifest = formatManifest({
      n: 1,
      baseSha: r.baseSha,
      members: [
        { pr: 1, sha: r.a },
        { pr: 3, sha: r.c },
      ],
    });
    const head = await r.adapter.commitManifest(manifest);
    expect(await r.git(r.build, 'log', '-1', '--format=%B')).toContain('Train: 1');
    expect(parseManifest(await r.git(r.build, 'log', '-1', '--format=%B'))?.members.map(m => m.pr)).toEqual([1, 3]);
    // first-parent history: one merge per PR above the manifest
    expect((await r.git(r.build, 'log', '--first-parent', '--format=%s', `${r.baseSha}..HEAD`)).split('\n')).toEqual([
      'chore(train): manifest',
      'Merge #3 into train 1',
      'Merge #1 into train 1',
    ]);
    await r.adapter.publish('train/1', undefined);
    expect(await r.git(r.origin, 'rev-parse', 'train/1')).toBe(head);
    // Re-cutting without #3: a force-with-lease against the old head works, against a stale one is refused.
    await r.adapter.build({ ...plan, members: [{ pr: 1, sha: r.a }] });
    await r.adapter.commitManifest(formatManifest({ n: 1, baseSha: r.baseSha, members: [{ pr: 1, sha: r.a }] }));
    await expect(r.adapter.publish('train/1', 'deadbeef')).rejects.toThrow();
    await r.adapter.publish('train/1', head);
    expect(await r.git(r.origin, 'log', '-1', '--format=%B', 'train/1')).not.toContain('#3');
  });

  test('a probe is the base plus the first k members and is pushed; deleting branches removes it', async () => {
    const r = await repo();
    const probe = await r.adapter.buildProbe({
      n: 1,
      k: 2,
      baseSha: r.baseSha,
      members: [
        { pr: 1, sha: r.a },
        { pr: 3, sha: r.c },
      ],
      fixes: [],
    });
    expect(probe.ref).toBe('train-probe/1-2');
    expect(await r.git(r.origin, 'rev-parse', probe.ref)).toBe(probe.sha);
    await r.adapter.deleteBranches([probe.ref]);
    expect((await bunRunner.run(['git', 'rev-parse', '--verify', probe.ref], { cwd: r.origin })).status).not.toBe(0);
  });

  test('the cutter worktree fast-forwards, and refuses when it cannot', async () => {
    const r = await repo();
    expect(await r.adapter.fastForwardCutter()).toBe('unchanged');
    await git(r.seed, 'switch', 'base');
    writeFileSync(join(r.seed, 'new.txt'), 'n');
    await git(r.seed, 'add', '.');
    await git(r.seed, 'commit', '-m', 'more');
    await git(r.seed, 'push', 'origin', 'base');
    expect(await r.adapter.fastForwardCutter()).toBe('moved');
    writeFileSync(join(r.cutter, 'local.txt'), 'x');
    await git(r.cutter, 'add', '.');
    await git(r.cutter, 'commit', '-m', 'local');
    await git(r.seed, 'switch', 'base');
    writeFileSync(join(r.seed, 'newer.txt'), 'n');
    await git(r.seed, 'add', '.');
    await git(r.seed, 'commit', '-m', 'even more');
    await git(r.seed, 'push', 'origin', 'base');
    expect(await r.adapter.fastForwardCutter()).toBe('refused');
  });

  test('the Train-Fix-For trailer is read as PR numbers', async () => {
    const r = await repo();
    await git(r.seed, 'switch', 'base');
    writeFileSync(join(r.seed, 'fix.txt'), 'f');
    await git(r.seed, 'add', '.');
    await git(r.seed, 'commit', '-m', 'fix: clash', '-m', 'Train-Fix-For: #12 #34');
    const sha = await git(r.seed, 'rev-parse', 'HEAD');
    await git(r.seed, 'push', 'origin', 'base');
    await r.adapter.fetch();
    await git(r.build, 'fetch', 'origin', sha);
    expect(await r.adapter.fixTrailer(sha)).toEqual([12, 34]);
    expect(await r.adapter.fixTrailer(r.a)).toBeUndefined();
    expect(existsSync(r.build)).toBe(true);
  });

  test('9: an unrelated or unreserved build checkout is refused before any reset', async () => {
    const r = await repo();
    const foreign = join(tmp(), 'foreign');
    await git(r.seed, 'clone', r.origin, foreign);
    writeFileSync(join(foreign, 'keep.txt'), 'human edits');
    const adapter = new GitAdapter({ build: foreign, cutter: r.cutter, remote: 'origin', base: 'base' }, bunRunner, {
      reach: async () => ({ full: false, plugins: new Set(), changed: [] }),
      packages: async () => [],
    });
    await expect(adapter.build({ n: 1, baseSha: r.baseSha, members: [], fixes: [] })).rejects.toThrow(
      'linked worktree',
    );
    expect(readFileSync(join(foreign, 'keep.txt'), 'utf8')).toBe('human edits');
    rmSync(join(await git(r.build, 'rev-parse', '--absolute-git-dir'), 'fy-train-role'));
    await expect(r.adapter.build({ n: 1, baseSha: r.baseSha, members: [], fixes: [] })).rejects.toThrow();
  });

  test('9: install provisions reserved code and build worktrees; development edits cannot change the timer code', async () => {
    const r = await repo();
    await git(r.seed, 'switch', 'base');
    mkdirSync(join(r.seed, 'config'));
    mkdirSync(join(r.seed, 'scripts/train/systemd'), { recursive: true });
    writeFileSync(join(r.seed, '.gitignore'), '.worktrees/\n');
    writeFileSync(join(r.seed, 'config/train.yaml'), 'base: base\n');
    writeFileSync(join(r.seed, 'scripts/train/train.ts'), '// proved cutter\n');
    for (const unit of ['fy-train.service', 'fy-train-alarm.service', 'fy-train.timer'])
      writeFileSync(
        join(r.seed, 'scripts/train/systemd', unit),
        readFileSync(join(import.meta.dir, '../systemd', unit), 'utf8'),
      );
    await git(r.seed, 'add', '.');
    await git(r.seed, 'commit', '-m', 'cutter on base');
    await git(r.seed, 'push', 'origin', 'base');
    const bin = tmp();
    const home = tmp();
    const calls = join(bin, 'systemctl-calls');
    writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >>"$TRAIN_INSTALL_CALLS"\n');
    writeFileSync(join(bin, 'direnv'), '#!/bin/sh\nexit 0\n');
    for (const name of ['systemctl', 'direnv']) chmodSync(join(bin, name), 0o755);
    const install = async () => {
      const child = Bun.spawn(['bash', join(import.meta.dir, '../install.sh')], {
        cwd: r.seed,
        env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, TRAIN_INSTALL_CALLS: calls },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      return { status, stderr };
    };
    expect((await install()).status).toBe(0);
    const dedicated = join(r.seed, '.worktrees/train-cutter');
    const build = join(r.seed, '.worktrees/train-build');
    expect(readFileSync(join(home, '.config/systemd/user/fy-train.service'), 'utf8')).toContain(
      `WorkingDirectory=${dedicated}`,
    );
    expect(await git(dedicated, 'rev-parse', '--git-common-dir')).toBe(
      await git(build, 'rev-parse', '--git-common-dir'),
    );
    writeFileSync(join(r.seed, 'scripts/train/train.ts'), '// unproved development edit\n');
    expect(readFileSync(join(dedicated, 'scripts/train/train.ts'), 'utf8')).toBe('// proved cutter\n');
    expect(readFileSync(calls, 'utf8')).toContain('enable --now fy-train.timer');

    // A pre-existing sibling is never silently adopted or reset; failure happens before enabling the timer.
    await git(r.seed, 'worktree', 'remove', build);
    mkdirSync(build);
    writeFileSync(join(build, 'keep.txt'), 'unrelated directory');
    rmSync(calls);
    expect((await install()).status).not.toBe(0);
    expect(existsSync(calls)).toBe(false);
    expect(readFileSync(join(build, 'keep.txt'), 'utf8')).toBe('unrelated directory');
  });
});

test('7: merge revalidates the live base and the last manifest, even after a green snapshot', async () => {
  const manifest = { n: 1, baseSha: 'ba5e0001', members: [{ pr: 1, sha: 'ab1c0de1' }] };
  const input = { matchHead: 'head', matchBase: manifest.baseSha, manifest, subject: 'land' };
  const live = {
    state: 'open',
    base: { ref: config.base, sha: manifest.baseSha },
    head: { ref: 'train/1', sha: 'head', repo: { full_name: config.repo } },
  };
  const run = (answers: RunResult[]) => {
    const runner = script(answers);
    return {
      runner,
      gh: new GhAdapter(config, new GhApi(config, runner, clock().sleeper, memoryEtags()), runner, clock().sleeper),
    };
  };
  const retarget = run([response(200, {}, JSON.stringify({ ...live, base: { ...live.base, ref: 'main' } }))]);
  await expect(retarget.gh.mergePr(1, input)).rejects.toThrow('target or head changed');
  expect(retarget.runner.calls).toHaveLength(1);
  const changed = run([
    response(200, {}, JSON.stringify(live)),
    response(200, {}, JSON.stringify({ message: 'not the manifest' })),
  ]);
  await expect(changed.gh.mergePr(1, input)).rejects.toThrow('manifest changed');
  expect(changed.runner.calls.every(call => call.includes('GET'))).toBe(true);
  const valid = run([
    response(200, {}, JSON.stringify(live)),
    response(200, {}, JSON.stringify({ message: formatManifest(manifest) })),
    response(200, {}, '{}'),
  ]);
  await valid.gh.mergePr(1, input);
  expect(valid.runner.calls.at(-1)).toContain('PUT');
});

describe('train.ts arguments', () => {
  test('verbs, flags and their errors', () => {
    expect(parseArgs(['tick', '--dry-run'])).toEqual({ verb: 'tick', dryRun: true, days: 7 });
    expect(parseArgs(['status', '--pr', '12'])).toEqual({ verb: 'status', dryRun: false, days: 7, pr: 12 });
    expect(parseArgs(['eject', '3601'])).toEqual({ verb: 'eject', dryRun: false, days: 7, pr: 3601 });
    expect(parseArgs(['fix', 'abc123'])).toEqual({ verb: 'fix', dryRun: false, days: 7, sha: 'abc123' });
    expect(parseArgs(['report', '--days', '14'])).toEqual({ verb: 'report', dryRun: false, days: 14 });
    expect(typeof parseArgs(['nope'])).toBe('string');
    expect(typeof parseArgs(['eject'])).toBe('string');
    expect(typeof parseArgs(['status', '--pr', 'x'])).toBe('string');
    expect(typeof parseArgs(['tick', '--wat'])).toBe('string');
  });
});

describe('bisect dispatch: each probe is bound to its own run', () => {
  const runList = (runs: { id: number; display_title: string }[]): RunResult =>
    response(200, {}, JSON.stringify({ workflow_runs: runs }));
  const title = (label: string, tier = 'unit'): string => `Train bisect ${tier} ${label} @ deadbeef`;
  const input = (label: string, tier: 'unit' | 'int' = 'unit') => ({
    ref: 'deadbeef',
    files: ['packages/a/tests/unit/x.test.ts'],
    tier,
    label,
  });
  const adapter = (runner: Runner) =>
    new GhAdapter(config, new GhApi(config, runner, clock().sleeper, memoryEtags()), runner, clock().sleeper);

  test('the run id the dispatch answers with is the run; the label is sent', async () => {
    const runner = script([
      runList([]),
      response(200, {}, JSON.stringify({ workflow_run_id: 777, run_url: 'u', html_url: 'h' })),
    ]);
    expect(await adapter(runner).dispatchBisect(input('train-12-p0-unit-a1'))).toBe(777);
    const sent = JSON.parse(runner.inputs[1] ?? '{}');
    expect(sent.inputs.label).toBe('train-12-p0-unit-a1');
    expect(sent.return_run_details).toBe(true);
    expect(runner.calls).toHaveLength(2);
  });

  test('two overlapping dispatches, the second run not listed yet: each finds its OWN run, never the first listed', async () => {
    const unitRun = { id: 11, display_title: title('train-12-p1-unit-a1') };
    const intRun = { id: 12, display_title: title('train-12-p1-int-a1', 'int') };
    const noBody = response(204, {}, '');
    const runner = script([
      // the unit dispatch: nothing carries its label yet; it posts; then its run appears
      runList([]),
      noBody,
      runList([unitRun]),
      // the int dispatch: the unit run is listed, the int run is not yet; it posts; polls twice; then both are listed newest first
      runList([unitRun]),
      noBody,
      runList([unitRun]),
      runList([intRun, unitRun]),
    ]);
    const gh = adapter(runner);
    const unit = await gh.dispatchBisect(input('train-12-p1-unit-a1'));
    const int = await gh.dispatchBisect(input('train-12-p1-int-a1', 'int'));
    expect([unit, int]).toEqual([11, 12]);
  });

  test('a run that already carries the label is that dispatch: nothing is posted again', async () => {
    const runner = script([runList([{ id: 31, display_title: title('train-12-p0-unit-a1') }])]);
    expect(await adapter(runner).dispatchBisect(input('train-12-p0-unit-a1'))).toBe(31);
    expect(runner.calls).toHaveLength(1);
  });

  test("a label that never appears is an error, not somebody else's run", async () => {
    const polls = Array.from({ length: 10 }, () => runList([{ id: 5, display_title: title('train-9-p0-unit-a1') }]));
    const runner = script([...polls.slice(0, 1), response(204, {}, ''), ...polls]);
    await expect(adapter(runner).dispatchBisect(input('train-12-p0-unit-a1'))).rejects.toThrow('no run carrying');
  });
});

describe('bisect result: result.json is read, the conclusion is not the answer', () => {
  const resultJson = (files: { path: string; status: string }[], over: object = {}): string =>
    JSON.stringify({
      schemaVersion: 1,
      tier: 'unit',
      sha: 'deadbeef',
      outcome: 'fail',
      processStatus: 0,
      files,
      ...over,
    });

  /** A runner that answers the run, its artifact list, and writes `result.json` where `gh run download` is told to. */
  function fake(conclusion: string, json: string | undefined, hasArtifact = true): Runner & { calls: string[][] } {
    const calls: string[][] = [];
    return {
      calls,
      async run(command) {
        calls.push([...command]);
        const joined = command.join(' ');
        if (joined.includes('run download')) {
          const dir = command[command.indexOf('--dir') + 1] as string;
          if (json !== undefined) writeFileSync(join(dir, 'result.json'), json);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (joined.includes('/artifacts'))
          return response(
            200,
            {},
            JSON.stringify({ artifacts: hasArtifact ? [{ name: 'train-bisect-result', expired: false }] : [] }),
          );
        return response(200, {}, JSON.stringify({ status: 'completed', conclusion }));
      },
    };
  }
  const read = (runner: Runner, files = ['packages/a/tests/unit/x.test.ts']) =>
    new GhAdapter(
      config,
      new GhApi(config, runner, clock().sleeper, memoryEtags()),
      runner,
      clock().sleeper,
    ).bisectResult(9, files, 'deadbeef');

  test('a failed run whose file is absent on this tree is green (a member adds it)', async () => {
    const json = resultJson([{ path: 'packages/a/tests/unit/x.test.ts', status: 'absent' }], {
      outcome: 'nothing-ran',
    });
    expect(await read(fake('failure', json))).toBe('green');
  });
  test('a successful run whose only file was skipped is unobserved', async () => {
    const json = resultJson([{ path: 'packages/a/tests/unit/x.test.ts', status: 'skipped' }], { outcome: 'pass' });
    expect(await read(fake('success', json))).toBe('unobserved');
  });
  test('a failing file is red; a run with no result is infra', async () => {
    const json = resultJson([{ path: 'packages/a/tests/unit/x.test.ts', status: 'fail' }], { processStatus: 1 });
    expect(await read(fake('failure', json))).toBe('red');
    expect(await read(fake('failure', undefined, false))).toBe('infra');
    expect(await read(fake('failure', 'garbage'))).toBe('infra');
  });
});
