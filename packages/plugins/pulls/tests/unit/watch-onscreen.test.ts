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

const projectOf = (id: string, owner: string, count = 12) => ({
  id,
  name: owner,
  path: `/work/${owner}`,
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: Array.from({ length: count }, (_, n) => ({
    path: `r${n}`,
    provider: 'github',
    remote: `https://github.com/${owner}/r${n}`,
  })),
});

const boot = async (github: FakeGithub, alphaRepos = 12) =>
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
      projects: {
        list: async () => [projectOf(A, 'alpha', alphaRepos), projectOf(B, 'bravo')],
        find: async () => undefined,
      },
    },
    uses: { access: { buzz: async () => 1 } },
    config: { 'pulls.yaml': { projects: { [A]: { watch: true }, [B]: { watch: true } } } },
  });

const ownersLooked = (github: FakeGithub): string[] =>
  github.seen.filter(seen => seen.path.includes('/pulls?state=open')).map(seen => seen.path.split('/')[2] as string);

describe('the project on a screen is looked at first', () => {
  test('with none named, the first pass goes in the order it always did; naming a project moves its repositories to the front, five of the eight places', async () => {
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
    // The shown project takes five of the eight places; the other project is still looked at (never starved by a big one left open).
    expect(looked.filter(owner => owner === 'bravo')).toHaveLength(5);
    expect(looked.filter(owner => owner === 'alpha')).toHaveLength(3);
  });

  test('a big project left open (100 hot repositories) never keeps the other project from being looked at', async () => {
    const github = new FakeGithub();
    for (let n = 0; n < 100; n += 1) serve(github, 'alpha', n);
    for (let n = 0; n < 12; n += 1) serve(github, 'bravo', n);
    const host = await boot(github, 100);
    await host.request('GET', '/v1/pulls/watch', { query: { passive: '1', project: A } });
    for (let pass = 0; pass < 4; pass += 1) {
      const before = ownersLooked(github).length;
      await host.runJob('pulls-watch');
      const now = ownersLooked(github).slice(before);
      expect(now.filter(owner => owner === 'bravo').length, `pass ${String(pass)}`).toBeGreaterThanOrEqual(3);
      await host.clock.advance(5_000);
    }
    expect(new Set(ownersLooked(github).filter(owner => owner === 'bravo')).size).toBe(1);
    expect(ownersLooked(github).filter(owner => owner === 'bravo')).toHaveLength(12);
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

  test('a repository GitHub refuses from the first look (renamed, deleted, no access) is counted apart, never "not read yet" for ever', async () => {
    const github = new FakeGithub();
    // Eight of bravo's twelve answer; the other four are not there at all.
    for (let n = 0; n < 8; n += 1) serve(github, 'bravo', n);
    for (let n = 0; n < 12; n += 1) serve(github, 'alpha', n);
    const host = await boot(github);
    for (let pass = 0; pass < 6; pass += 1) {
      await host.request('GET', '/v1/pulls/watch', { query: { passive: '1', project: B } });
      await host.runJob('pulls-watch');
      await host.clock.advance(5_000);
    }
    const answer = (await host.request('GET', '/v1/pulls/watch', { query: { passive: '1', project: B } })).json() as {
      projects: {
        project: string;
        repos: unknown[];
        waiting?: number;
        unreadable?: { repo: { owner: string; name: string }; code: string }[];
      }[];
    };
    const bravo = answer.projects.find(each => each.project === B);
    expect(bravo?.repos).toHaveLength(8);
    // Each is named, with why: a count alone could not say which repository or what to do.
    expect(bravo?.unreadable).toHaveLength(4);
    expect(new Set(bravo?.unreadable?.map(each => each.code))).toEqual(new Set(['pulls_not_found']));
    expect(bravo?.unreadable?.every(each => each.repo.owner !== '' && each.repo.name !== '')).toBe(true);
    expect(bravo?.waiting).toBeUndefined();
  });
});
