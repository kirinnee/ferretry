/** THROWAWAY (never committed to a PR branch): the project page with the REAL PRs & CI parts over a fake watch. Invented names only. */
import { ScreenHrefProvider } from '@ferretry/app';
import { WithAppHooks } from '@ferretry/app/testing/settings-shell';
import { RouterProvider } from '@ferretry/app/testing/router';
import { createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ProjectInfoSchema,
  PROJECTS_BOARD_HOOK,
  PROJECTS_INSIGHTS_HOOK,
  PROJECTS_ISSUES_HOOK,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
  PROJECTS_OVERVIEW_PARTS_HOOK,
  PROJECTS_PHONE_NEWS_HOOK,
  PROJECTS_PR_COUNT_HOOK,
  PROJECTS_RELEASES_HOOK,
  PROJECTS_RUNS_HOOK,
  type ProjectsNeedsSourceProps,
} from '../../../../contract/index.ts';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../../app/views/project-detail.tsx';
import {
  OverviewLatest,
  OverviewOpenPulls,
  OverviewRepositories,
  ProjectChecksSourceInShell,
  ProjectIssuesInShell,
  ProjectPhoneNewsInShell,
  ProjectPrCountSourceInShell,
  ProjectPullsInShell,
  ProjectReleasesInShell,
  ProjectRunsInShell,
} from '../../../../../pulls/app/features/list/screen.tsx';
import { WatchOverviewSchema, WatchedPullSchema } from '../../../../../pulls/contract/index.ts';

const NOTIFY = { ciFailed: true, reviewRequested: true, changesRequested: true, approved: true, ciPassed: false, comment: false, closed: false };
const pull = (number: number, over: Record<string, unknown> = {}) =>
  WatchedPullSchema.parse({
    repo: { provider: 'github', owner: 'tidewell', name: 'harbor-web' }, number, title: `Change number ${number}`, author: { login: 'jonas-fake' },
    state: 'open', draft: false, review: 'none', ci: 'passing', headSha: 'a'.repeat(40), headRef: `branch-${number}`, baseRef: 'main',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), url: `https://github.com/tidewell/harbor-web/pull/${number}`,
    mine: false, requestedMe: false, comments: 0, ...over,
  });
const view = (over: Record<string, unknown>) => ({ project: '', watch: true, watchedBy: 'you', notify: NOTIFY, repos: [], needsAccount: [], ...over });
const overview = (...views: Record<string, unknown>[]) => WatchOverviewSchema.parse({ projects: views });

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'full'; // full | quiet | empty | many
const ID = '00000000-0000-4000-8000-000000000001';

const REPOS = state === 'empty' ? [] : [
  { path: '.', remote: 'https://github.com/tidewell/harbor-web', provider: 'github' },
  { path: 'api', remote: 'https://github.com/tidewell/harbor-api', provider: 'github' },
  { path: 'docs', remote: 'https://github.com/tidewell/harbor-docs', provider: 'github' },
];
const PROJECT = ProjectInfoSchema.parse({
  id: ID,
  name: 'harbor',
  path: '/fake/harbor',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
  lastActivity: new Date(Date.now() - 40_000).toISOString(),
  accounts: ['github-fake-octo'],
  repos: REPOS,
});

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const ref = (name: string) => ({ provider: 'github', owner: 'tidewell', name }) as const;
const sha = (n: number) => String(n).repeat(7).slice(0, 7);
const run = (id: number, name: string, branch: string, headSha: string, ci: string, minutes: number, title: string) => ({
  id, name, title, branch, headSha, event: 'push', ci, startedAt: ago(minutes + 3), updatedAt: ago(minutes), by: 'mina-fake',
});
const p = (repoName: string, n: number, over: Record<string, unknown>) =>
  pull(n, { repo: ref(repoName), url: `https://github.com/tidewell/${repoName}/pull/${n}`, updatedAt: ago(n * 7), createdAt: ago(n * 300), ...over });

const quiet = state === 'quiet';
const repoRow = (name: string, over: Record<string, unknown>) => ({
  repo: ref(name), account: 'github-1', login: 'mina-fake', checkedAt: ago(1), pulls: [], ...over,
});
const watch = overview(
  view({
    project: ID,
    repos: state === 'empty' ? [] : [
      repoRow('harbor-web', {
        pulls: [
          p('harbor-web', 41, { title: 'Fix the flaky tide table sync', mine: true, ci: quiet ? 'passing' : 'failing', author: { login: 'mina-fake' } }),
          p('harbor-web', 40, { title: 'Add the export button to the quay list', requestedMe: !quiet, ci: 'running', author: { login: 'jonas-fake' } }),
          p('harbor-web', 38, { title: 'Draft: try a new harbour layout', draft: true, ci: 'queued', author: { login: 'mina-fake' }, mine: true }),
        ],
        runs: [
          run(1, 'build', 'main', sha(1), quiet ? 'passing' : 'failing', 12, 'Merge pull request #39 from tidewell/lighthouse'),
          run(2, 'lint', 'main', sha(1), 'passing', 12, 'Merge pull request #39 from tidewell/lighthouse'),
          run(3, 'build', 'fix-sync', sha(2), 'failing', 20, 'Fix the flaky tide table sync'),
          run(4, 'build', 'export-button', sha(3), 'running', 3, 'Add the export button'),
        ],
        runsAt: ago(1),
        main: { branch: 'main', commits: [
          { sha: sha(1), line: 'Merge pull request #39 from tidewell/lighthouse', by: 'jonas-fake', at: ago(12) },
          { sha: sha(4), line: 'Bump the chart library', by: 'mina-fake', at: ago(300) },
        ], ci: quiet ? 'passing' : 'failing', lookedAt: ago(1) },
        release: { tag: 'v3.2.0', at: ago(60 * 30), lookedAt: ago(1) },
      }),
      repoRow('harbor-api', {
        pulls: [p('harbor-api', 112, { title: 'Return the tide in metres', ci: 'passing', author: { login: 'jonas-fake' }, comments: 2 })],
        runs: [run(10, 'test', 'main', sha(5), 'passing', 90, 'Return the tide in metres')],
        runsAt: ago(1),
        main: { branch: 'main', commits: [{ sha: sha(5), line: 'Return the tide in metres', by: 'jonas-fake', at: ago(90) }], ci: 'passing', lookedAt: ago(1) },
        release: { tag: 'v2.4.0', at: ago(60 * 48), lookedAt: ago(1) },
      }),
      repoRow('harbor-docs', {
        pulls: [],
        runs: [run(20, 'pages', 'main', sha(6), 'running', 2, 'Document the harbour bell')],
        runsAt: ago(1),
        main: { branch: 'main', commits: [{ sha: sha(6), line: 'Document the harbour bell', by: 'mina-fake', at: ago(2) }], ci: 'running', lookedAt: ago(1) },
        release: { lookedAt: ago(1) },
      }),
    ],
  }),
);

const pullsClient = {
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') return watch;
    if (route === 'GET /v1/projects') return [PROJECT];
    throw new Error(`no route ${route}`);
  }) as never,
};
const withClient = (Component: (props: never) => unknown) => (props: Record<string, unknown>) =>
  createElement(Component as never, { ...props, client: pullsClient });

const client = {
  call: async <Answer,>(route: string): Promise<Answer> => {
    if (route === 'GET /v1/projects/:id/folder') return { present: true } as Answer;
    if (route === 'GET /v1/projects') return [PROJECT] as Answer;
    if (route === 'GET /v1/ferrets')
      return [
        { id: 'f1', name: 'hayden', harness: 'claude', folder: '/fake/harbor', state: 'working', stateAt: ago(3) },
        { id: 'f2', name: 'tansy', harness: 'codex', folder: '/fake/harbor', state: 'working', stateAt: ago(8) },
        { id: 'f3', name: 'linden', harness: 'claude', folder: '/fake/harbor', state: 'idle', stateAt: ago(50) },
      ] as Answer;
    if (/git-accounts|repositories|github/iu.test(route)) return { accounts: [], repositories: [], jobs: [] } as Answer;
    throw new Error(`no route ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as ProjectsClient;

const rows = (title: string) => ({
  title,
  panel: () => createElement('section', { className: 'kt-panel p-panel', 'aria-label': title }, `${title} (stand-in)`),
});
const asks = {
  source: function Source({ report }: ProjectsNeedsSourceProps) {
    useEffect(() => {
      report({ state: 'ready', need: { count: quiet ? 0 : 1, to: '/fake/agenda', items: quiet ? [] : [{ id: 'ask-tansy', words: 'tansy asks: merge the export button?', to: '/fake/agenda' }] } });
    }, [report]);
    return null;
  },
};
const provided: Record<string, unknown> = {
  'projects.ferret-pr': { pr: async (id: string) => ({ f1: 'PR #41 · CI fails', f2: 'PR #40 · checks running' })[id] },
  'ferrets.doing': { doing: async (id: string) => ({ f1: 'Fixing the flaky tide table sync', f2: 'Reviewing the export button', f3: undefined })[id] },
  [PROJECTS_BOARD_HOOK]: rows('Board'),
  [PROJECTS_INSIGHTS_HOOK]: { title: 'PRs & CI', panel: withClient(ProjectPullsInShell as never) },
  [PROJECTS_RUNS_HOOK]: { title: 'CI', panel: withClient(ProjectRunsInShell as never) },
  [PROJECTS_ISSUES_HOOK]: { title: 'Issues', panel: withClient(ProjectIssuesInShell as never) },
  [PROJECTS_RELEASES_HOOK]: { title: 'Releases', panel: withClient(ProjectReleasesInShell as never) },
  [PROJECTS_PHONE_NEWS_HOOK]: { title: 'News on your phone', panel: withClient(ProjectPhoneNewsInShell as never) },
  [PROJECTS_PR_COUNT_HOOK]: { source: withClient(ProjectPrCountSourceInShell as never) },
  [PROJECTS_NEEDS_CHECKS_HOOK]: { source: withClient(ProjectChecksSourceInShell as never) },
  [PROJECTS_NEEDS_ASKS_HOOK]: asks,
  [PROJECTS_OVERVIEW_PARTS_HOOK]: {
    repositories: withClient(OverviewRepositories as never),
    openPulls: withClient(OverviewOpenPulls as never),
    latest: withClient(OverviewLatest as never),
  },
};

const href = (_daemon: string, _plugin: string, screen: string, p2: Readonly<Record<string, string>> = {}) =>
  `/d/fake/${screen}/${p2.runId ?? p2.number ?? ''}`;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      <WithAppHooks provided={provided}>
        <RouterProvider>
          <ScreenHrefProvider href={href}>
            <ProjectDetailPage client={client} daemon="fake" projectId={ID} />
          </ScreenHrefProvider>
        </RouterProvider>
      </WithAppHooks>
    </div>,
  );
