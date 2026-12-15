import { describe, expect, test } from 'bun:test';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { CallStanding } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type { WatchOverview } from '../../contract/index.ts';
import { changesThisPull } from '../../app/lib/live.ts';
import daemon from '../../daemon/index.ts';
import { BACKGROUND_CEILING } from '../../daemon/features/watch/pacing.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const SHA = 'abcdef1234567';
const LIST = (repo: string) => `/repos/octo/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=30`;
const BRANCH = (repo: string, branch: string) =>
  `/repos/octo/${repo}/pulls?state=all&head=octo%3A${branch}&sort=updated&direction=desc&per_page=5`;

const repoOf = (name: string) => ({ path: name, provider: 'github', remote: `https://github.com/octo/${name}` });
const project = (id: string, repos: string[], over: Record<string, unknown> = {}) => ({
  id,
  name: `p-${id.slice(0, 2)}`,
  path: `/work/${id.slice(0, 2)}`,
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: repos.map(repoOf),
  ...over,
});

const rawPull = (number: number, over: Record<string, unknown> = {}) => ({
  number,
  title: `PR ${number}`,
  state: 'open',
  draft: false,
  html_url: `https://github.com/octo/r/pull/${number}`,
  user: { login: 'octo-fake' },
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-02T00:00:00Z',
  head: { sha: SHA, ref: 'fix' },
  base: { ref: 'main' },
  ...over,
});

/** Everything a repository's look reads, as the fake serves it; `list` is the open list. */
function serve(github: FakeGithub, repo: string, list: unknown[], checks: unknown[] = []): void {
  const base = `/repos/octo/${repo}`;
  github.set(LIST(repo), list);
  github.set(`${base}/actions/runs?per_page=20`, { workflow_runs: [] });
  for (const pull of list as { number: number; head: { sha: string } }[]) {
    github.set(`${base}/commits/${pull.head.sha}/check-runs?per_page=100`, { check_runs: checks });
    github.set(`${base}/actions/runs?head_sha=${pull.head.sha}&per_page=50`, { workflow_runs: [] });
    github.set(`${base}/pulls/${pull.number}/reviews?per_page=100`, []);
    github.set(`${base}/issues/${pull.number}/comments?per_page=100`, []);
  }
}

interface Boot {
  projects: unknown[];
  folders?: Record<string, string>;
  config?: unknown;
  buzzes?: unknown[];
}
async function boot(github: FakeGithub, options: Boot) {
  let standing: CallStanding = ownerStanding();
  const buzzes = options.buzzes ?? [];
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => standing),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => options.projects, find: async () => undefined },
    },
    uses: {
      access: {
        buzz: async (buzz: unknown) => {
          buzzes.push(buzz);
          return 1;
        },
      },
      ferrets: {
        get: async (id: string) => (options.folders?.[id] === undefined ? undefined : { folder: options.folders[id] }),
      },
    },
    config: {
      'pulls.yaml': options.config ?? {
        projects: Object.fromEntries(
          (options.projects as { id: string }[]).map(each => [each.id, { watch: true, notify: { closed: true } }]),
        ),
      },
    },
  });
  return {
    host,
    buzzes,
    asFerret: (id: string) => {
      standing = ferretStanding(id as FerretId);
    },
    poke: async (body: object) =>
      await host.request('POST', '/v1/pulls/poke', { body: { reason: 'push', owner: 'octo', ...body } }),
    pass: async (advance = 0) => {
      if (advance > 0) await host.clock.advance(advance);
      await host.runJob('pulls-watch');
    },
  };
}
const lists = (github: FakeGithub, repo: string) => github.seen.filter(seen => seen.path === LIST(repo)).length;

describe('finding 1: the background watch keeps its share of the account hour', () => {
  test('ten hot repositories whose answers keep changing stay inside the background ceiling and leave reserve', async () => {
    const github = new FakeGithub();
    const names = Array.from({ length: 10 }, (_, index) => `r${index}`);
    let version = 0;
    // Every answer is a fresh 200 with no validator: nothing is ever a free 304.
    for (const name of names) {
      const base = `/repos/octo/${name}`;
      const ok = (body: unknown) => () => ({ status: 200, body });
      github.on('GET', `${base}/pulls`, () => {
        version += 1;
        return { status: 200, body: [rawPull(7, { title: `PR ${version}` })] };
      });
      github.on('GET', `${base}/commits/${SHA}/check-runs`, ok({ check_runs: [{ status: 'in_progress', name: 'a' }] }));
      github.on('GET', `${base}/actions/runs`, ok({ workflow_runs: [] }));
      github.on('GET', `${base}/pulls/7/reviews`, ok([]));
      github.on('GET', `${base}/issues/7/comments`, ok([]));
    }
    const { host, pass } = await boot(github, { projects: [project(P1, names)] });
    const started = github.remaining;
    // One simulated hour in 5 s passes.
    for (let step = 0; step < 720; step += 1) await pass(5_000);
    const charged = started - github.remaining;
    // Unpaced this is over 10,000; paced it cannot pass the ceiling (plus the one look in flight when it was crossed).
    expect(charged).toBeLessThanOrEqual(BACKGROUND_CEILING + 60);
    expect(charged).toBeGreaterThan(1000);
    // The account is not paused, and a person's read (an open PR page) still answers.
    const view = (await host.request('GET', '/v1/pulls/watch')).json<WatchOverview>();
    expect(view.projects[0]?.pausedUntil).toBeUndefined();
    expect(github.remaining).toBeGreaterThan(5000 * 0.35);
    const read = await github.accounts.api('github-4242' as never, { method: 'GET', path: '/repos/octo/r0/pulls/7' });
    expect(read.status).not.toBe(403);
  });
});

describe('finding 2: a poke is limited to its own project, and one account+repository is one wish', () => {
  const folders = { fer1: '/work/11/sub', fer2: '/work/22' };

  test('a ferret reaches its own project only; another project, a fan-out it was not placed for and an unknown ferret are refused', async () => {
    const github = new FakeGithub();
    serve(github, 'a', []);
    serve(github, 'b', []);
    const t = await boot(github, { projects: [project(P1, ['a']), project(P2, ['b'])], folders });
    await t.pass();
    await t.host.clock.advance(60_000);
    t.asFerret('fer1');
    expect((await t.poke({ repo: 'b' })).json()).toEqual({ outcome: 'unwatched' });
    expect((await t.poke({ repo: 'a', project: P2 })).status).toBe(403);
    t.asFerret('nobody');
    expect((await t.poke({ repo: 'a' })).status).toBe(403);
    await t.pass();
    expect([lists(github, 'a'), lists(github, 'b')]).toEqual([1, 1]);
    t.asFerret('fer1');
    expect((await t.poke({ repo: 'a' })).json()).toEqual({ outcome: 'scheduled' });
    await t.pass();
    expect([lists(github, 'a'), lists(github, 'b')]).toEqual([2, 1]);
  });

  test('one repository linked by two projects is ONE look for one poke, and one wish', async () => {
    const github = new FakeGithub();
    serve(github, 'a', []);
    const t = await boot(github, { projects: [project(P1, ['a']), project(P2, ['a'])], folders });
    await t.pass();
    expect(lists(github, 'a')).toBe(1);
    await t.host.clock.advance(60_000);
    expect(((await t.poke({ repo: 'a' })).json() as { outcome: string }).outcome).toBe('scheduled');
    await t.pass();
    expect(lists(github, 'a')).toBe(2);
    // The follow-up bursts are one per repository too, not one per project.
    await t.pass(5_000);
    await t.pass(5_000);
    expect(lists(github, 'a')).toBe(3);
  });
});

describe('finding 3: one check moving is a change the page hears of', () => {
  test('two running checks, one passes: the folded word is the same, the watch still wakes THIS PR page', async () => {
    const github = new FakeGithub();
    const two = [
      { id: 1, name: 'unit', status: 'in_progress', conclusion: null },
      { id: 2, name: 'lint', status: 'in_progress', conclusion: null },
    ];
    serve(github, 'a', [rawPull(7)], two);
    const t = await boot(github, { projects: [project(P1, ['a'])] });
    await t.pass();
    const changes = () => t.host.published.filter(each => each.event === 'pulls.changed');
    const before = changes().length;
    serve(github, 'a', [rawPull(7)], [{ ...two[0], status: 'completed', conclusion: 'success' }, two[1]]);
    await t.pass(31_000);
    const view = (await t.host.request('GET', '/v1/pulls/watch')).json<WatchOverview>();
    // Still "running" as one word...
    expect(view.projects[0]?.repos[0]?.pulls[0]?.ci).toBe('running');
    // ...but the PR page is woken: the event names PR 7, and the page's own rule says it reads again.
    const woke = changes().slice(before).at(-1)?.payload as { project: string; repo: string; numbers: number[] };
    expect(woke.numbers).toEqual([7]);
    expect(changesThisPull(woke, { project: P1, owner: 'octo', name: 'a', number: 7 })).toBe(true);
    // An unchanged look wakes nothing.
    const quiet = changes().length;
    await t.pass(31_000);
    expect(changes()).toHaveLength(quiet);
  });
});

describe('finding 4: CI with no open PR is hot', () => {
  test('a branch workflow running on a repository with no open PR earns the 20 s cadence, then falls back', async () => {
    const github = new FakeGithub();
    serve(github, 'a', []);
    const active = { workflow_runs: [{ id: 5, name: 'ci', status: 'in_progress', conclusion: null }] };
    github.set('/repos/octo/a/actions/runs?per_page=20', active);
    const t = await boot(github, { projects: [project(P1, ['a'])] });
    await t.pass();
    expect(lists(github, 'a')).toBe(1);
    await t.pass(20_000);
    expect(lists(github, 'a')).toBe(2);
    await t.pass(20_000);
    expect(lists(github, 'a')).toBe(3);
    // The run ends: the next look sees none, and the repository goes back to its 5 minutes.
    github.set('/repos/octo/a/actions/runs?per_page=20', {
      workflow_runs: [{ id: 5, name: 'ci', status: 'completed', conclusion: 'success' }],
    });
    await t.pass(20_000);
    expect(lists(github, 'a')).toBe(4);
    await t.pass(60_000);
    expect(lists(github, 'a')).toBe(4);
  });
});

describe('finding 5: the poked branch keeps its place in the look', () => {
  test('an open PR past the newest-30 window is found by its branch, kept, and told as Merged when it merges', async () => {
    const github = new FakeGithub();
    serve(github, 'a', []);
    const far = rawPull(99, { head: { sha: SHA, ref: 'feature' } });
    const base = '/repos/octo/a';
    github.set(BRANCH('a', 'feature'), [far]);
    github.set(`${base}/commits/${SHA}/check-runs?per_page=100`, { check_runs: [] });
    github.set(`${base}/actions/runs?head_sha=${SHA}&per_page=50`, { workflow_runs: [] });
    github.set(`${base}/pulls/99/reviews?per_page=100`, []);
    github.set(`${base}/issues/99/comments?per_page=100`, []);
    const buzzes: { title: string }[] = [];
    const t = await boot(github, { projects: [project(P1, ['a'])], buzzes });
    await t.pass();
    const numbers = async () =>
      ((await t.host.request('GET', '/v1/pulls/watch')).json<WatchOverview>().projects[0]?.repos[0]?.pulls ?? []).map(
        pull => pull.number,
      );
    expect(await numbers()).toEqual([]);

    await t.host.clock.advance(60_000);
    expect((await t.poke({ repo: 'a', branch: 'feature', reason: 'pr_opened' })).status).toBe(202);
    await t.pass();
    expect(await numbers()).toEqual([99]);

    // It merges: the PR is no longer on the open list, and the merge poke names the branch again.
    github.set(BRANCH('a', 'feature'), [{ ...far, state: 'closed', merged_at: '2026-11-03T00:00:00Z' }]);
    github.set(`${base}/pulls/99`, { ...far, state: 'closed', merged_at: '2026-11-03T00:00:00Z' });
    await t.poke({ repo: 'a', branch: 'feature', reason: 'pr_merged' });
    await t.pass(6_000);
    expect(buzzes.map(buzz => buzz.title)).toEqual(['Merged: #99']);
    expect(await numbers()).toEqual([]);
  });

  test('a PR that merged before the watch ever saw it open is still told, from the branch alone', async () => {
    const github = new FakeGithub();
    serve(github, 'a', []);
    const base = '/repos/octo/a';
    const done = rawPull(5, { state: 'closed', merged_at: '2026-11-03T00:00:00Z', head: { sha: SHA, ref: 'quick' } });
    github.set(BRANCH('a', 'quick'), [done]);
    github.set(`${base}/commits/${SHA}/check-runs?per_page=100`, { check_runs: [] });
    github.set(`${base}/actions/runs?head_sha=${SHA}&per_page=50`, { workflow_runs: [] });
    github.set(`${base}/pulls/5/reviews?per_page=100`, []);
    github.set(`${base}/issues/5/comments?per_page=100`, []);
    const buzzes: { title: string }[] = [];
    const t = await boot(github, { projects: [project(P1, ['a'])], buzzes });
    await t.pass();
    await t.host.clock.advance(60_000);
    await t.poke({ repo: 'a', branch: 'quick', reason: 'pr_merged' });
    await t.pass();
    expect(buzzes.map(buzz => buzz.title)).toEqual(['Merged: #5']);
  });
});
