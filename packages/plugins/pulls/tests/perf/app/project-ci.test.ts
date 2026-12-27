import { describe, expect, test } from 'bun:test';
import { ciTab } from '../../../app/features/list/project-ci-model.ts';
import { overview, pull, PROJECT, view } from '../../fixtures/pulls-list-views.ts';

const AT = '2026-02-03T11:30:00Z';
const BUDGET_MS = 100;
const CALLS = 21;

const run = (id: number, sha: string) => ({
  id,
  name: `workflow-${id % 3}`,
  title: `Change ${id}`,
  branch: 'main',
  headSha: sha,
  event: 'push',
  ci: 'passing',
  startedAt: AT,
  updatedAt: '2026-02-03T11:34:00Z',
});

describe('the CI tab model: speed budget', () => {
  test('10 repositories with 100 held PRs and 30 runs each fold within the budget (the median of 21 folds)', () => {
    const pulls = Array.from({ length: 100 }, (_, n) => pull(n + 1));
    const many = overview(
      view({
        repos: Array.from({ length: 10 }, (_, r) => ({
          repo: { provider: 'github', owner: 'octo', name: `repo-${r}` },
          account: 'github-1',
          login: 'me',
          checkedAt: AT,
          pulls,
          runs: Array.from({ length: 30 }, (_, n) => run(n + 1, String(n % 10).repeat(40))),
          runsAt: AT,
          main: {
            branch: 'main',
            commits: [{ sha: '0'.repeat(40), line: 'Fix cart', at: AT }],
            ci: 'passing',
            lookedAt: AT,
          },
        })),
      }),
    ).projects.find(each => each.project === PROJECT);
    if (many === undefined) throw new Error('the project');
    const times: number[] = [];
    let rows = 0;
    for (let call = 0; call < CALLS; call += 1) {
      const started = performance.now();
      rows = ciTab(many).rows.length;
      times.push(performance.now() - started);
    }
    expect(rows).toBe(100);
    expect([...times].sort((x, y) => x - y)[Math.floor(CALLS / 2)] ?? Number.POSITIVE_INFINITY).toBeLessThan(BUDGET_MS);
  });
});
