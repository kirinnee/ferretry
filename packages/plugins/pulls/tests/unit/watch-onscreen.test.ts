import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { GitApiCall } from '@ferretry/plugin-git-accounts/contract';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

/** Two projects of 12 hot repositories each: a pass looks at 8, and the project a screen shows is looked at first. */
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const serve = (github: FakeGithub, owner: string, n: number): void => {
  const b = `/repos/${owner}/r${n}`;
  const sha = `abcdef${String(n).padStart(6, '0')}`;
  github.set(`${b}/pulls?state=open&sort=updated&direction=desc&per_page=30`, [
    {
      number: 1,
      title: `Change ${n}`,
      state: 'open',
      draft: false,
      html_url: `https://github.com/${owner}/r${n}/pull/1`,
      user: { login: 'octo-fake' },
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-02T00:00:00Z',
      head: { sha, ref: 'fix' },
      base: { ref: 'main' },
      requested_reviewers: [],
    },
  ]);
  github.set(`${b}/commits/${sha}/check-runs?per_page=100`, { check_runs: [] });
  github.set(`${b}/actions/runs?head_sha=${sha}&per_page=50`, { workflow_runs: [] });
  github.set(`${b}/actions/runs?per_page=30`, { workflow_runs: [] });
  github.set(b, { default_branch: 'main' });
  github.set(`${b}/commits?per_page=5`, []);
  github.set(`${b}/releases/latest`, {
    tag_name: 'v1',
    published_at: '2026-11-01T00:00:00Z',
    html_url: 'https://github.com/x/y',
  });
  github.set(`${b}/pulls/1/reviews?per_page=100`, []);
  github.set(`${b}/issues/1/comments?per_page=100`, []);
};

const projectOf = (id: string, owner: string) => ({
  id,
  name: owner,
  path: `/work/${owner}`,
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: Array.from({ length: 12 }, (_, n) => ({
    path: `r${n}`,
    provider: 'github',
    remote: `https://github.com/${owner}/r${n}`,
  })),
});

const boot = async (github: FakeGithub) =>
  await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        api: async (id: never, call: GitApiCall) => await github.accounts.api(id, call),
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [projectOf(A, 'alpha'), projectOf(B, 'bravo')], find: async () => undefined },
    },
    uses: { access: { buzz: async () => 1 } },
    config: { 'pulls.yaml': { projects: { [A]: { watch: true }, [B]: { watch: true } } } },
  });

const ownersLooked = (github: FakeGithub): string[] =>
  github.seen.filter(seen => seen.path.includes('/pulls?state=open')).map(seen => seen.path.split('/')[2] as string);

describe('the project on a screen is looked at first', () => {
  test('with none named, the first pass goes in the order it always did; naming a project moves its repositories to the front', async () => {
    const plain = new FakeGithub();
    for (let n = 0; n < 12; n += 1) {
      serve(plain, 'alpha', n);
      serve(plain, 'bravo', n);
    }
    const first = await boot(plain);
    await first.runJob('pulls-watch');
    expect(new Set(ownersLooked(plain))).toEqual(new Set(['alpha']));

    const named = new FakeGithub();
    for (let n = 0; n < 12; n += 1) {
      serve(named, 'alpha', n);
      serve(named, 'bravo', n);
    }
    const host = await boot(named);
    const read = await host.request('GET', '/v1/pulls/watch', { query: { passive: '1', project: B } });
    expect(read.status).toBe(200);
    await host.runJob('pulls-watch');
    const looked = ownersLooked(named);
    expect(looked).toHaveLength(8);
    expect(new Set(looked)).toEqual(new Set(['bravo']));
  });

  test('the project parameter names a project id and nothing else, once; a passive read that names one stays passive', async () => {
    const github = new FakeGithub();
    const host = await boot(github);
    const refused: Record<string, string | readonly string[]>[] = [
      { project: 'not-an-id' },
      { project: [A, B] },
      { project: A, other: '1' },
      { project: '' },
    ];
    for (const query of refused) expect((await host.request('GET', '/v1/pulls/watch', { query })).status).toBe(400);
    expect((await host.request('GET', '/v1/pulls/watch', { query: { project: A } })).status).toBe(200);
  });
});
