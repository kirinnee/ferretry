import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { WatchSnapshotSchema, type WatchOverview } from '../../contract/index.ts';
import { addMainRunsRelease } from '../../contract/watch.upgrade.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const BASE = '/repos/anna/shop';
const LIST = `${BASE}/pulls?state=open&sort=updated&direction=desc&per_page=30`;
const COMMITS = `${BASE}/commits?per_page=5`;
const RUNS = `${BASE}/actions/runs?per_page=30`;
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const STEP = 301_000;
const AT = '2026-12-26T20:10:00Z';

const project = {
  id: P1,
  name: 'shop',
  path: '/home/anna/work/shop',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: [{ path: '.', provider: 'github', remote: 'https://github.com/anna/shop' }],
};

async function boot(github: FakeGithub) {
  return await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [project], find: async () => undefined },
    },
    uses: { access: { buzz: async () => 1 } },
    config: { 'pulls.yaml': { projects: { [P1]: { watch: true } } } },
  });
}

const commit = (message: string, sha = SHA) => ({
  sha,
  html_url: `https://github.com/anna/shop/commit/${sha}`,
  commit: { message, committer: { date: AT } },
  author: { login: 'anna' },
});
const run = (over: Record<string, unknown> = {}) => ({
  id: 901,
  name: 'ci',
  display_title: 'Fix cart',
  head_branch: 'main',
  head_sha: SHA,
  event: 'push',
  status: 'completed',
  conclusion: 'failure',
  created_at: AT,
  run_started_at: AT,
  updated_at: '2026-12-26T20:14:00Z',
  html_url: 'https://github.com/anna/shop/actions/runs/901',
  actor: { login: 'anna' },
  ...over,
});

/** A repository with no open PR, a default branch `main`, and a newest commit whose check is `ci`. */
function serve(
  github: FakeGithub,
  ci: { status: string; conclusion: string | null }[] = [],
  runs: unknown[] = [],
): void {
  github.set(LIST, []);
  github.set(BASE, { default_branch: 'main' });
  github.set(COMMITS, [commit('Fix cart\n\nlong body')]);
  github.set(`${BASE}/commits/${SHA}/check-runs?per_page=100`, { check_runs: ci });
  github.set(`${BASE}/actions/runs?head_sha=${SHA}&per_page=50`, { workflow_runs: [] });
  github.set(RUNS, { workflow_runs: runs });
}
const view = async (host: Awaited<ReturnType<typeof boot>>) =>
  (await host.request('GET', '/v1/pulls/watch')).json<WatchOverview>().projects[0]?.repos[0];

describe('watch: main, runs and release', () => {
  test('main red while no PR is open: the newest commit, its words and the failing CI word', async () => {
    const github = new FakeGithub();
    serve(github, [{ status: 'completed', conclusion: 'failure' }]);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const repo = await view(host);
    expect(repo?.pulls).toEqual([]);
    expect(repo?.main).toMatchObject({ branch: 'main', ci: 'failing' });
    expect(repo?.main?.commits[0]).toMatchObject({ sha: SHA, line: 'Fix cart', by: 'anna' });
  });

  test('a run on main with no PR is kept, with its commit and event', async () => {
    const github = new FakeGithub();
    serve(github, [], [run({ id: 5, event: 'schedule', head_sha: 'b'.repeat(40) }), run()]);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const repo = await view(host);
    expect(repo?.runs?.map(each => [each.id, each.event, each.ci, each.branch])).toEqual([
      [5, 'schedule', 'failing', 'main'],
      [901, 'push', 'failing', 'main'],
    ]);
    expect(repo?.runs?.[1]?.headSha).toBe(SHA);
  });

  test('a newest commit with no run at all reads "none", never the green before it', async () => {
    const github = new FakeGithub();
    serve(github);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    expect((await view(host))?.main?.ci).toBe('none');
  });

  test('Actions off (404 on the runs) is looked-and-none: runs is empty with a time, and nothing fails', async () => {
    const github = new FakeGithub();
    serve(github);
    github.fail(RUNS, 404);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const repo = await view(host);
    expect(repo?.runs).toEqual([]);
    expect(repo?.runsAt).toBeDefined();
    expect(repo?.runsProblem).toBeUndefined();
    expect(repo?.problem).toBeUndefined();
  });

  test('a repository with no commit (409) is looked-and-empty; no release (404) is looked-and-none', async () => {
    const github = new FakeGithub();
    serve(github);
    github.fail(COMMITS, 409);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const repo = await view(host);
    expect(repo?.main).toMatchObject({ commits: [], ci: 'none' });
    expect(repo?.release?.tag).toBeUndefined();
    expect(repo?.release?.lookedAt).toBeDefined();
  });

  test('the newest release is kept with its tag and time', async () => {
    const github = new FakeGithub();
    serve(github);
    github.set(`${BASE}/releases/latest`, {
      tag_name: 'v1.2.0',
      published_at: AT,
      html_url: 'https://github.com/anna/shop/releases/tag/v1.2.0',
    });
    const host = await boot(github);
    await host.runJob('pulls-watch');
    expect((await view(host))?.release).toMatchObject({ tag: 'v1.2.0', at: AT });
  });

  test('a hostile commit line is cleaned and cut like a PR title', async () => {
    const github = new FakeGithub();
    serve(github);
    github.set(COMMITS, [commit(`\u202Eevil\u0007 line ${'x'.repeat(400)}\nsecond`)]);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const line = (await view(host))?.main?.commits[0]?.line ?? '';
    expect(line.startsWith('evil line')).toBe(true);
    expect(line.length).toBe(200);
    expect(/[\p{Cc}\p{Cf}]/u.test(line)).toBe(false);
  });

  test('a failed read of main keeps the old commits and says why; the PRs stay and nobody is buzzed', async () => {
    const github = new FakeGithub();
    serve(github, [{ status: 'completed', conclusion: 'success' }]);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    github.fail(COMMITS, 403);
    await host.clock.advance(STEP);
    await host.runJob('pulls-watch');
    const repo = await view(host);
    expect(repo?.main?.commits[0]?.line).toBe('Fix cart');
    expect(repo?.main?.ci).toBe('passing');
    expect(repo?.main?.problem).toBeDefined();
    expect(repo?.problem).toBeUndefined();
  });

  test('a failed read of the runs keeps the old runs and the PR look goes on', async () => {
    const github = new FakeGithub();
    serve(github, [], [run()]);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    github.fail(RUNS, 500);
    await host.clock.advance(STEP);
    await host.runJob('pulls-watch');
    const repo = await view(host);
    expect(repo?.runs?.map(each => each.id)).toEqual([901]);
    expect(repo?.runsProblem).toBeDefined();
  });

  test('a stored watch from before these parts still reads', () => {
    const old = {
      repos: [
        {
          repo: { provider: 'github', owner: 'anna', name: 'shop' },
          account: 'github-4242',
          login: 'anna',
          pulls: [],
          checkedAt: AT,
          activeRuns: 1,
        },
      ],
    };
    expect(WatchSnapshotSchema.safeParse(old).success).toBe(true);
    // The format 1 -> 2 step hands the body on (every new part is optional) and refuses what is not a snapshot.
    expect(WatchSnapshotSchema.safeParse(addMainRunsRelease(old)).success).toBe(true);
    expect(() => addMainRunsRelease({ nothing: true })).toThrow();
  });

  test('COST: a quiet repository costs 7 questions on the first look and 7 on a later one, all later ones conditional (before: 2)', async () => {
    const github = new FakeGithub();
    serve(github, [{ status: 'completed', conclusion: 'success' }]);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const first = github.seen.length;
    await host.clock.advance(STEP);
    await host.runJob('pulls-watch');
    const second = github.seen.slice(first);
    expect([first, second.length]).toEqual([7, 7]);
    // Every question of the later look is a conditional one that GitHub answers with a free 304.
    expect(second.filter(each => each.ifNoneMatch !== undefined).length).toBe(second.length - 1);
  });

  test('a check page that fails keeps the held word and the last GOOD look for the same commit; another commit has no word', async () => {
    const github = new FakeGithub();
    serve(github, [{ status: 'completed', conclusion: 'success' }]);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const good = (await view(host))?.main?.lookedAt;
    github.fail(`${BASE}/commits/${SHA}/check-runs?per_page=100`, 500);
    await host.clock.advance(STEP);
    await host.runJob('pulls-watch');
    const same = (await view(host))?.main;
    expect([same?.ci, same?.lookedAt === good, same?.problem !== undefined]).toEqual(['passing', true, true]);
    // A new commit whose check page fails: its commits are fresh, it has no word, and "since" is still the last good look.
    const sha2 = 'c'.repeat(40);
    github.set(COMMITS, [commit('Newer', sha2), commit('Fix cart')]);
    github.fail(`${BASE}/commits/${sha2}/check-runs?per_page=100`, 500);
    await host.clock.advance(STEP);
    await host.runJob('pulls-watch');
    const other = (await view(host))?.main;
    expect([other?.commits[0]?.line, other?.ci, other?.lookedAt === good]).toEqual(['Newer', undefined, true]);
  });

  test('more than 30 open PRs: the list answer says there is a next page, with no extra question', async () => {
    const github = new FakeGithub();
    serve(github);
    const pulls = Array.from({ length: 35 }, (_, n) => ({
      number: n + 1,
      title: `PR ${n + 1}`,
      state: 'open',
      html_url: `https://github.com/anna/shop/pull/${n + 1}`,
      user: { login: 'anna' },
      created_at: AT,
      updated_at: AT,
      head: { sha: SHA, ref: `b${n}` },
      base: { ref: 'main' },
    }));
    github.setPaged(LIST, pulls, 30);
    const host = await boot(github);
    await host.runJob('pulls-watch');
    const repo = await view(host);
    expect([repo?.pulls.length, repo?.morePulls]).toEqual([30, true]);
    expect(github.seen.filter(seen => seen.path.includes('/pulls?')).length).toBe(1);
  });
});
