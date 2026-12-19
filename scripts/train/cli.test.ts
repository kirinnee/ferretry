import { afterEach, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { World } from './tests/world.ts';
import { Cutter } from './service.ts';
import { loadConfig } from './tests/world.ts';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Launch the actual CLI: real Gh/Git/State/Namespace classes, only external programs are stubbed. */
test('5: CLI dry-run preserves class reads and writes neither logs, state, locks nor conditional ETag caches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-cli-'));
  made.push(root);
  const home = join(root, 'home');
  const calls = join(root, 'calls');
  const fixture = join(root, 'snapshot.json');
  const put = (name: string, text: string) => {
    writeFileSync(join(root, name), text);
    chmodSync(join(root, name), 0o755);
  };
  put(
    'gh',
    `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
const input = args.includes('--input') ? await Bun.stdin.text() : '';
appendFileSync(process.env.TRAIN_TEST_CALLS, JSON.stringify({ args, input }) + '\\n');
const path = args.find(arg => arg === 'graphql' || arg.startsWith('repos/'));
let answer;
if (path === 'graphql') {
  const query = JSON.parse(input).query;
  answer = { data: query.includes('viewer') ? JSON.parse(readFileSync(process.env.TRAIN_TEST_SNAPSHOT, 'utf8')) : { search: { nodes: [] } } };
} else if (path.includes('/actions/runs/42/attempts/1/jobs')) {
  answer = { jobs: [
    { id: 1, name: 'Quick Checks', conclusion: 'timed_out', labels: ['nscloud-8x16'], steps: [] },
    { id: 2, name: 'Full CI', conclusion: 'failure', labels: [], steps: [{ conclusion: 'failure' }] }
  ] };
} else if (path.includes('/actions/runs/42')) {
  answer = { id: 42, head_sha: 'train-head', run_attempt: 1, status: 'completed', conclusion: 'failure', html_url: 'https://github.com/kirinnee/ferretry/actions/runs/42' };
} else { answer = { workflow_runs: [] }; }
console.log('HTTP/2.0 200 OK\\nETag: "v1"\\n\\n' + JSON.stringify(answer));
`,
  );
  put('git', `#!/bin/sh\nprintf '%s\\n' ba5e0001\n`);
  const now = new Date().toISOString();
  const node = (n: number) => ({
    number: n,
    title: `PR ${n}`,
    body: '',
    url: `https://github.com/kirinnee/ferretry/pull/${n}`,
    isDraft: false,
    createdAt: '2026-01-01T00:00:00Z',
    headRefName: `feat/${n}`,
    headRefOid: `ab${n}c0de1`,
    baseRefName: 'rebuild/5.0-after',
    headRepository: { nameWithOwner: 'kirinnee/ferretry' },
    labels: { nodes: [{ name: 'ready' }] },
    timelineItems: { nodes: [{ createdAt: '2026-01-01T00:00:00Z', label: { name: 'ready' } }] },
    commits: {
      nodes: [
        {
          commit: {
            oid: `ab${n}c0de1`,
            message: 'member',
            committedDate: now,
            status: { contexts: [{ context: 'Ready CI', state: 'SUCCESS', createdAt: now }] },
          },
        },
      ],
    },
  });
  const writeSnapshot = (nodes: unknown[]) =>
    writeFileSync(
      fixture,
      JSON.stringify({
        viewer: { login: 'kirinnee' },
        repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } },
      }),
    );
  const run = async (verb: string) => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'train.ts'), verb, '--dry-run'], {
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        FY_TRAIN_HOME: home,
        FY_TRAIN_BUILD: root,
        TRAIN_TEST_CALLS: calls,
        TRAIN_TEST_SNAPSHOT: fixture,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ code, err }).toEqual({ code: 0, err: '' });
    return out;
  };
  writeSnapshot([1, 2, 3, 4].map(node));
  expect(await run('cut')).toContain('would: open PR train/1');
  expect(existsSync(home)).toBe(false);

  // A red train exercises the conditional run read (with a real FileEtags instance) and the infra classification.
  const w = new World();
  for (const n of [1, 2, 3, 4]) w.ready(n, { waited: 130 });
  await new Cutter(loadConfig(), w.ports()).tick();
  const train = w.state.current!;
  mkdirSync(home);
  writeFileSync(join(home, 'state.json'), JSON.stringify({ ...w.state, current: { ...train, headSha: 'train-head' } }));
  writeFileSync(join(home, 'etags.json'), '{}');
  const before = new Map(
    readdirSync(home).map(file => [
      file,
      { text: readFileSync(join(home, file), 'utf8'), mtime: statSync(join(home, file)).mtimeMs },
    ]),
  );
  const trainNode = node(train.prNumber);
  writeSnapshot([
    ...[1, 2, 3, 4].map(node),
    {
      ...trainNode,
      headRefName: 'train/1',
      headRefOid: 'train-head',
      labels: { nodes: [{ name: 'train' }] },
      commits: {
        nodes: [
          {
            commit: {
              oid: 'train-head',
              message: w.train!.headMessage,
              committedDate: now,
              status: {
                contexts: [
                  {
                    context: 'Train CI',
                    state: 'FAILURE',
                    createdAt: now,
                    targetUrl: 'https://github.com/kirinnee/ferretry/actions/runs/42',
                  },
                ],
              },
            },
          },
        ],
      },
    },
  ]);
  expect(await run('tick')).toContain('would: rerun failed jobs of run 42');
  expect(readdirSync(home).sort()).toEqual([...before.keys()].sort());
  for (const [file, saved] of before) {
    expect(readFileSync(join(home, file), 'utf8')).toBe(saved.text);
    expect(statSync(join(home, file)).mtimeMs).toBe(saved.mtime);
  }
  const invoked = readFileSync(calls, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { args: string[] });
  expect(invoked.every(call => call.args.includes('GET') || call.args.includes('graphql'))).toBe(true);
});
