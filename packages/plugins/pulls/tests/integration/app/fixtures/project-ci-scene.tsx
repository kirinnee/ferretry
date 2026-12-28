/** The project page's CI tab (`ProjectRuns`) over a scripted client and made-up data, on a fixed clock. ?theme=<family>-<mode> */
import { ScreenHrefProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import type { PullsClient } from '../../../../app/lib/client.ts';
import { ProjectRuns } from '../../../../app/features/list/project-ci.tsx';
import { WatchOverviewSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const NOW = Date.parse('2026-02-03T12:00:00Z');
const PROJECT = '11111111-1111-4111-8111-111111111111';
const NOTIFY = {
  ciFailed: true,
  reviewRequested: true,
  changesRequested: true,
  approved: true,
  ciPassed: false,
  comment: false,
  closed: false,
};
const sha = (c: string) => c.repeat(40);
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const run = (id: number, over: Record<string, unknown>) => ({
  id,
  name: 'test',
  title: `Change ${id}`,
  branch: 'main',
  headSha: sha('a'),
  event: 'push',
  ci: 'passing',
  startedAt: at(30),
  updatedAt: at(27),
  ...over,
});
const repo = (name: string, runs: unknown[], main: unknown) => ({
  repo: { provider: 'github', owner: 'octo', name },
  account: 'github-1',
  login: 'me',
  pulls: [],
  checkedAt: at(1),
  runs,
  runsAt: at(1),
  main,
});
const demo = repo(
  'harbor-books',
  [
    run(11, {
      headSha: sha('b'),
      ci: 'running',
      name: 'test',
      title: 'Fix the cart rounding on a split order',
      branch: 'fix-cart-rounding',
      startedAt: at(4),
      updatedAt: at(1),
    }),
    run(12, {
      headSha: sha('b'),
      ci: 'passing',
      name: 'lint',
      title: 'Fix the cart rounding on a split order',
      branch: 'fix-cart-rounding',
      startedAt: at(6),
      updatedAt: at(5),
    }),
    run(9, {
      headSha: sha('c'),
      ci: 'failing',
      name: 'test',
      title: 'Move the invoice footer into its own component and drop the old print stylesheet',
      branch: 'invoice-footer',
      startedAt: at(52),
      updatedAt: at(47),
    }),
    run(10, {
      headSha: sha('c'),
      ci: 'passing',
      name: 'lint',
      title: 'Move the invoice footer into its own component and drop the old print stylesheet',
      branch: 'invoice-footer',
      startedAt: at(52),
      updatedAt: at(50),
    }),
    run(8, {
      headSha: sha('d'),
      ci: 'passing',
      name: 'test',
      title: 'Bump the date library',
      branch: 'main',
      startedAt: at(190),
      updatedAt: at(183),
    }),
    run(7, {
      headSha: sha('e'),
      ci: 'cancelled',
      name: 'test',
      title: 'Try a new retry schedule',
      branch: 'retry-schedule',
      startedAt: at(300),
      updatedAt: at(299),
    }),
    run(6, {
      headSha: sha('f'),
      ci: 'passing',
      name: 'test',
      title: 'Docs pass',
      branch: 'main',
      startedAt: at(60 * 26),
      updatedAt: at(60 * 26 - 8),
    }),
    run(5, {
      headSha: sha('1'),
      ci: 'failing',
      name: 'test',
      title: 'Reset link for a new password',
      branch: 'main',
      startedAt: at(60 * 24 * 3),
      updatedAt: at(60 * 24 * 3 - 9),
    }),
  ],
  {
    branch: 'main',
    commits: [{ sha: sha('d'), line: 'Bump the date library', by: 'anna', at: at(190) }],
    ci: 'passing',
    lookedAt: at(1),
  },
);
const argon = repo(
  'argon',
  [
    run(21, {
      headSha: sha('2'),
      ci: 'failing',
      name: 'build',
      title: 'Switch the bundler',
      branch: 'main',
      startedAt: at(75),
      updatedAt: at(70),
    }),
    run(20, {
      headSha: sha('3'),
      ci: 'passing',
      name: 'build',
      title: 'Fix the favicon',
      branch: 'main',
      startedAt: at(60 * 5),
      updatedAt: at(60 * 5 - 6),
    }),
  ],
  {
    branch: 'main',
    commits: [{ sha: sha('2'), line: 'Switch the bundler', by: 'bob', at: at(75) }],
    ci: 'failing',
    lookedAt: at(1),
  },
);
const overview = WatchOverviewSchema.parse({
  projects: [
    { project: PROJECT, watch: true, watchedBy: 'you', notify: NOTIFY, repos: [demo, argon], needsAccount: [] },
  ],
});
const client: PullsClient = {
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') return overview;
    if (route === 'GET /v1/projects') return [];
    return { view: {} };
  }) as PullsClient['call'],
};
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <ScreenHrefProvider href={(_d, _p, screen, p = {}) => `/${screen}/${p.runId ?? ''}`}>
    <div data-scene-ready="" style={{ height: '100%' }}>
      <main className="mx-auto w-full max-w-5xl p-panel">
        <section className="kt-panel grid gap-sm p-panel">
          <ProjectRuns
            client={client}
            daemon="workstation"
            nowMs={NOW}
            onNavigate={() => undefined}
            project={PROJECT}
          />
        </section>
      </main>
    </div>
  </ScreenHrefProvider>,
);
