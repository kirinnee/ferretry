import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { WATCH_STATE, WatchSnapshotSchema, type WatchOverview } from '../../contract/index.ts';
import { WatchStore } from '../../daemon/features/watch/store.ts';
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

const quiet: never = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet } as never;

const project = {
  id: P1,
  name: 'shop',
  path: '/home/anna/work/shop',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: [{ path: '.', provider: 'github', remote: 'https://github.com/anna/shop' }],
};

async function boot(github: FakeGithub, sent: unknown[] = []) {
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
    uses: { access: { buzz: async (buzz: unknown) => sent.push(buzz) } },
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

  const pullOf = (ci: string) => ({
    repo: { provider: 'github', owner: 'anna', name: 'shop' },
    number: 7,
    title: 'Fix the cart',
    author: { login: 'octo-fake' },
    state: 'open',
    draft: false,
    review: 'none',
    ci,
    headSha: SHA,
    headRef: 'fix',
    baseRef: 'main',
    createdAt: AT,
    updatedAt: AT,
    url: 'https://github.com/anna/shop/pull/7',
    mine: true,
    requestedMe: false,
    comments: 0,
  });
  const servePr = (github: FakeGithub, check: { status: string; conclusion: string | null }[]) => {
    github.set(LIST, [
      {
        number: 7,
        title: 'Fix the cart',
        state: 'open',
        html_url: 'https://github.com/anna/shop/pull/7',
        user: { login: 'octo-fake' },
        created_at: AT,
        updated_at: AT,
        head: { sha: SHA, ref: 'fix' },
        base: { ref: 'main' },
      },
    ]);
    github.set(`${BASE}/commits/${SHA}/check-runs?per_page=100`, { check_runs: check });
    github.set(`${BASE}/actions/runs?head_sha=${SHA}&per_page=50`, { workflow_runs: [] });
    github.set(`${BASE}/pulls/7/reviews?per_page=100`, []);
    github.set(`${BASE}/issues/7/comments?per_page=100`, []);
    github.set(RUNS, { workflow_runs: [] });
    github.set(BASE, { default_branch: 'main' });
    github.set(COMMITS, []);
  };
  const stored = (format: number) =>
    JSON.stringify({
      format,
      repos: [
        {
          repo: { provider: 'github', owner: 'anna', name: 'shop' },
          account: 'github-4242',
          login: 'octo-fake',
          pulls: [pullOf('running')],
          checkedAt: AT,
        },
      ],
    });

  test('UPDATE: a real format 1 file keeps its PR whole, so a change after the update is told ONCE and nothing is told again', async () => {
    const github = new FakeGithub();
    servePr(github, [{ status: 'completed', conclusion: 'failure' }]);
    const sent: unknown[] = [];
    const host = await boot(github, sent);
    host.state('pulls').plant(WATCH_STATE, stored(1), P1);
    await host.runJob('pulls-watch');
    // The held PR was running (format 1, read through the step); GitHub now says failing: told once, because the baseline was READ.
    expect(sent.length).toBe(1);
    const repo = await view(host);
    expect([repo?.pulls[0]?.number, repo?.pulls[0]?.mine, repo?.pulls[0]?.ci]).toEqual([7, true, 'failing']);
    await host.clock.advance(STEP);
    await host.runJob('pulls-watch');
    expect(sent.length).toBe(1);
    expect(JSON.parse(host.state('pulls').raw(WATCH_STATE, P1) ?? '{}').format).toBe(2);
  });

  test('THE WAY BACK: a file of a newer format is not used by a build that does not know it: a silent baseline, and the watch goes on', async () => {
    const github = new FakeGithub();
    servePr(github, [{ status: 'completed', conclusion: 'failure' }]);
    const sent: unknown[] = [];
    const host = await boot(github, sent);
    host.state('pulls').plant(WATCH_STATE, stored(3), P1);
    await host.runJob('pulls-watch');
    // Nothing is told (the first look is a baseline), and the PR is held from GitHub's own answer.
    expect(sent.length).toBe(0);
    expect((await view(host))?.pulls[0]?.ci).toBe('failing');
  });

  test('the REAL bytes a format 1 release wrote (tests/fixtures/upgrade/watch.v1.json) open through the step with both PRs whole', async () => {
    const github = new FakeGithub();
    servePr(github, [{ status: 'completed', conclusion: 'success' }]);
    const host = await boot(github);
    host
      .state('pulls')
      .plant(WATCH_STATE, readFileSync(new URL('../fixtures/upgrade/watch.v1.json', import.meta.url), 'utf8'), P1);
    const held = await new WatchStore(host.state('pulls').port([WATCH_STATE]), quiet).read(P1);
    expect(held?.repos[0]?.pulls.map(each => [each.number, each.mine, each.ci])).toEqual([
      [7, true, 'running'],
      [9, false, 'passing'],
    ]);
  });
});
