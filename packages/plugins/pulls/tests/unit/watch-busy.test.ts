import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-26T20:10:00Z';
const REPOS = 10;
const HOT = 3;
const HOUR = 3_600_000;
const TICK = 20_000;
/** Real CI moves nearly every look (each job changes `updated_at` and the checks): so it moves at EVERY look here. */
const MOVE_EVERY = TICK;

const name = (n: number) => `shop${n}`;
const sha = (letter: string, n: number) => `${letter}${String(n).padStart(2, '0')}`.padEnd(40, letter);

/** A repository whose newest commit and, when hot, whose one open PR have CI that moves (a new check list) every 5 minutes. */
function serve(github: FakeGithub, n: number, hot: boolean, step: number, moving = false): void {
  /** What never changes is served once; only the CI that moves is served again (a re-served path costs a charged question, as on GitHub). */
  const fixed = (path: string, value: unknown): void => {
    if (!moving) github.set(path, value);
  };
  const base = `/repos/anna/${name(n)}`;
  const pr = sha('d', n);
  const main = sha('e', n);
  const ci = [{ status: hot ? 'in_progress' : 'completed', conclusion: hot ? null : 'success', name: `job${step}` }];
  fixed(
    `${base}/pulls?state=open&sort=updated&direction=desc&per_page=30`,
    hot
      ? [
          {
            number: 1,
            title: 'Change',
            state: 'open',
            html_url: `https://github.com/anna/${name(n)}/pull/1`,
            user: { login: 'anna' },
            created_at: AT,
            updated_at: AT,
            head: { sha: pr, ref: 'work' },
            base: { ref: 'main' },
          },
        ]
      : [],
  );
  github.set(`${base}/commits/${pr}/check-runs?per_page=100`, { check_runs: ci });
  github.set(`${base}/actions/runs?head_sha=${pr}&per_page=50`, { workflow_runs: [] });
  fixed(`${base}/pulls/1/reviews?per_page=100`, []);
  fixed(`${base}/issues/1/comments?per_page=100`, []);
  // WHOLE runs, as GitHub sends them (every field the tab reads), 30 of them; the newest is the one that runs and moves.
  const whole = Array.from({ length: 30 }, (_, k) => ({
    id: 1000 + k,
    name: 'ci',
    display_title: `Change ${k}`,
    head_branch: k === 0 ? 'main' : 'work',
    head_sha: k === 0 ? main : pr,
    event: 'push',
    status: hot && k === 0 ? 'in_progress' : 'completed',
    conclusion: hot && k === 0 ? null : 'success',
    created_at: AT,
    run_started_at: AT,
    updated_at:
      k === 0
        ? `2026-12-26T20:${String(10 + (step % 40)).padStart(2, '0')}:${String(step % 60).padStart(2, '0')}Z`
        : AT,
    html_url: `https://github.com/anna/${name(n)}/actions/runs/${1000 + k}`,
    actor: { login: 'anna' },
  }));
  github.set(`${base}/actions/runs?per_page=30`, { workflow_runs: whole });
  github.set(`${base}/actions/runs?per_page=20`, { workflow_runs: whole.slice(0, 20) });
  fixed(base, { default_branch: 'main' });
  fixed(`${base}/commits?per_page=5`, [
    { sha: main, commit: { message: 'Fix', committer: { date: AT } }, author: { login: 'anna' } },
  ]);
  github.set(`${base}/commits/${main}/check-runs?per_page=100`, { check_runs: ci });
  github.set(`${base}/actions/runs?head_sha=${main}&per_page=50`, { workflow_runs: [] });
  fixed(`${base}/releases/latest`, {
    tag_name: 'v1',
    published_at: AT,
    html_url: `https://github.com/anna/${name(n)}/releases/tag/v1`,
  });
}

describe('watch: a busy hour', () => {
  test('10 repositories, 3 hot (CI running and moving at EVERY look), one hour: charged questions and looks are counted', async () => {
    const github = new FakeGithub();
    const project = {
      id: P1,
      name: 'shop',
      path: '/home/anna/work/shop',
      source: 'existing-folder',
      createdAt: '2026-01-01T00:00:00.000Z',
      accounts: ['github-4242'],
      repos: Array.from({ length: REPOS }, (_, n) => ({
        path: name(n),
        provider: 'github',
        remote: `https://github.com/anna/${name(n)}`,
      })),
    };
    for (let n = 0; n < REPOS; n += 1) serve(github, n, n < HOT, 0);
    const host = await testHost({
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
    const start = github.remaining;
    let step = 0;
    for (let at = 0; at < HOUR; at += TICK) {
      if (at > 0 && at % MOVE_EVERY === 0) {
        step += 1;
        for (let n = 0; n < HOT; n += 1) serve(github, n, true, step, true);
      }
      await host.runJob('pulls-watch');
      await host.clock.advance(TICK);
    }
    const charged = start - github.remaining;
    const asked = github.seen.length;
    const hotLooks = github.seen.filter(
      seen => seen.path === '/repos/anna/shop0/pulls?state=open&sort=updated&direction=desc&per_page=30',
    ).length;
    process.stderr.write(`BUSY-HOUR charged=${charged} asked=${asked} hotLooks=${hotLooks}\n`);
    expect(hotLooks).toBeGreaterThan(100);
    // The numbers are the point (they go to the readers, printed above); the target of 2,000 is what the pacer slows at.
    expect(charged).toBeLessThan(2200);
    expect(hotLooks).toBeGreaterThan(170);
  });
});
