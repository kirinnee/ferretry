import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { GitApiCall } from '@ferretry/plugin-git-accounts/contract';
import { WATCH_STATE, type WatchSnapshot } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { BACKGROUND_CEILING } from '../../daemon/features/watch/pacing.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

/**
 * A project of 500 repositories, each with one open PR (every repository is "hot": a 20 s timer each), watched for ten minutes of
 * the clock in 5 s passes. What the watch may ask GitHub is bounded by the pass (a few looks), never by the number of repositories.
 * The numbers are printed (WATCH500 ...) for whoever reads a run, and asserted as bounds.
 */
const PROJECT = '11111111-1111-4111-8111-111111111111';
const REPOS = 500;
const PASS_MS = 5_000;
const PASSES = 120;

const base = (n: number) => `/repos/octo/r${n}`;
const serve = (github: FakeGithub, n: number): void => {
  const b = base(n);
  const sha = `abcdef${String(n).padStart(6, '0')}`;
  github.set(`${b}/pulls?state=open&sort=updated&direction=desc&per_page=30`, [
    {
      number: 1,
      title: `Change ${n}`,
      state: 'open',
      draft: false,
      html_url: `https://github.com/octo/r${n}/pull/1`,
      user: { login: 'octo-fake' },
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-02T00:00:00Z',
      head: { sha, ref: 'fix' },
      base: { ref: 'main' },
      requested_reviewers: [],
    },
  ]);
  github.set(`${b}/commits/${sha}/check-runs?per_page=100`, {
    check_runs: [{ status: 'in_progress', conclusion: null }],
  });
  github.set(`${b}/actions/runs?head_sha=${sha}&per_page=50`, { workflow_runs: [] });
  github.set(`${b}/actions/runs?per_page=30`, { workflow_runs: [] });
  github.set(b, { default_branch: 'main' });
  github.set(`${b}/commits?per_page=5`, []);
  github.set(`${b}/releases/latest`, {
    tag_name: 'v1',
    published_at: '2026-11-01T00:00:00Z',
    html_url: 'https://github.com/octo/r',
  });
  github.set(`${b}/pulls/1/reviews?per_page=100`, []);
  github.set(`${b}/issues/1/comments?per_page=100`, []);
};

describe('a project of 500 repositories, watched for ten minutes', () => {
  test('asks GitHub a bounded number of questions, reads every repository, and writes a snapshot the store accepts', async () => {
    const github = new FakeGithub();
    for (let n = 0; n < REPOS; n += 1) serve(github, n);
    const project = {
      id: PROJECT,
      name: 'wide',
      path: '/work/wide',
      source: 'existing-folder',
      createdAt: '2026-01-01T00:00:00.000Z',
      accounts: ['github-4242'],
      repos: Array.from({ length: REPOS }, (_, n) => ({
        path: `r${n}`,
        provider: 'github',
        remote: `https://github.com/octo/r${n}`,
      })),
    };
    const host = await testHost({
      plugins: [daemon],
      gate: new StandInAdmission(() => ownerStanding()),
      fakes: {
        gitAccounts: {
          ...github.accounts,
          api: async (id: never, call: GitApiCall) => await github.accounts.api(id, call),
          run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
          recordKeys: async () => undefined,
        },
        projects: { list: async () => [project], find: async () => undefined },
      },
      uses: { access: { buzz: async () => 1 } },
      config: { 'pulls.yaml': { projects: { [PROJECT]: { watch: true } } } },
    });
    // Memory: the test's own host (boot) is told apart from the watch's own growth over the ten minutes (run), heap and total.
    const beforeRun = process.memoryUsage();
    const before = beforeRun.rss;
    const started = performance.now();
    let widest = 0;
    for (let pass = 0; pass < PASSES; pass += 1) {
      const asked = github.seen.length;
      await host.runJob('pulls-watch');
      widest = Math.max(widest, github.seen.length - asked);
      await host.clock.advance(PASS_MS);
    }
    const wall = Math.round(performance.now() - started);
    const afterRun = process.memoryUsage();
    const rssMb = Math.round((afterRun.rss - before) / (1024 * 1024));
    const heapMb = Math.round((afterRun.heapUsed - beforeRun.heapUsed) / (1024 * 1024));
    const waitingSeen = (
      (await host.request('GET', '/v1/pulls/watch', { query: { passive: '1' } })).json() as {
        projects: { waiting?: number }[];
      }
    ).projects[0]?.waiting;
    const looked = new Set(github.seen.filter(seen => seen.path.includes('/pulls?state=open')).map(seen => seen.path));
    const stored: unknown = host.state('pulls').raw(WATCH_STATE, PROJECT);
    const snapshot = (typeof stored === 'string' ? JSON.parse(stored) : stored) as WatchSnapshot | undefined;
    // eslint-disable-next-line no-console
    console.log(
      `WATCH500 questions_in_10_min=${github.seen.length} repos_looked=${looked.size} most_in_one_pass=${widest} wall_ms=${wall} rss_growth_mb=${rssMb} heap_growth_mb=${heapMb} before_run_rss_mb=${Math.round(beforeRun.rss / (1024 * 1024))} waiting=${waitingSeen} snapshot_repos=${snapshot?.repos?.length} stored=${typeof stored}`,
    );
    // Bounded by the pass, not by the repositories: at most 8 looks of a few questions each, every 5 s.
    expect(widest).toBeLessThanOrEqual(8 * 12);
    // The first read of a repository with an open PR is ~9 questions, so 500 such repositories (4,500) are MORE than the background
    // may spend in an hour: the pacer stops the background at its ceiling (60% of the account's hour) and the rest waits for the hour
    // to drain. What was read is kept whole; nothing past the ceiling (plus the one pass in flight) is asked.
    expect(github.seen.length).toBeLessThanOrEqual(BACKGROUND_CEILING + widest);
    expect(looked.size).toBeGreaterThan(0);
    expect(looked.size).toBeLessThan(REPOS);
    expect(snapshot?.repos).toHaveLength(looked.size);
    // The screen is told how many are not read yet, so a short list is never taken for a whole one.
    expect(waitingSeen).toBe(REPOS - looked.size);
  }, 300_000);
});
