/** THROWAWAY picture scene (never committed to the PR): the real project page and the real PRs & CI overview parts over made-up data. */
import { ScreenHrefProvider } from '@ferretry/app';
import { WithAppHooks } from '@ferretry/app/testing/settings-shell';
import { RouterProvider } from '@ferretry/app/testing/router';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ProjectInfoSchema,
  PROJECTS_BOARD_HOOK,
  PROJECTS_INSIGHTS_HOOK,
  PROJECTS_ISSUES_HOOK,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
  PROJECTS_OVERVIEW_PARTS_HOOK,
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
} from '../../../../../pulls/app/features/overview/overview-parts.tsx';
import { ProjectChecksSource, ProjectPrCountSource } from '../../../../../pulls/app/features/list/project-ci.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const repoCount = Number(params.get('repos') ?? '3');
const pullCount = Number(params.get('prs') ?? '12');
const ID = '00000000-0000-4000-8000-000000000001';
const PROJECT = ProjectInfoSchema.parse({
  id: ID,
  name: 'studio',
  path: '/work/studio',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
  accounts: ['github-anna'],
  repos: Array.from({ length: repoCount }, (_, i) => ({ path: `r${i}`, remote: `https://github.com/shop-co/repo-${i}`, provider: 'github' })),
});
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const NAMES = ['storefront', 'checkout', 'catalog', 'search', 'payments', 'mailer', 'admin', 'images', 'reports', 'docs'];
const CI = ['passing', 'failing', 'running', 'passing', 'queued', 'passing'] as const;
const watchRepos = Array.from({ length: repoCount }, (_, i) => ({
  repo: { provider: 'github', owner: 'shop-co', name: NAMES[i % NAMES.length] },
  account: 'github-anna',
  login: 'anna',
  checkedAt: ago(1),
  pulls: Array.from({ length: Math.ceil(pullCount / repoCount) }, (_, j) => ({
    repo: { provider: 'github', owner: 'shop-co', name: NAMES[i % NAMES.length] },
    number: 100 + i * 20 + j,
    title: ['Retry the sync worker', 'Add the export button', 'Docs pass for checkout', 'Bump the image resizer'][(i + j) % 4],
    author: { login: ['ben', 'cleo', 'dana', 'anna'][(i + j) % 4] },
    state: 'open',
    draft: j % 5 === 4,
    review: 'none',
    ci: CI[(i + j) % CI.length],
    headSha: 'a'.repeat(40),
    headRef: `b-${i}-${j}`,
    baseRef: 'main',
    createdAt: ago(600),
    updatedAt: ago(10 + i * 7 + j * 31),
    url: `https://github.com/shop-co/x/pull/${100 + i * 20 + j}`,
    mine: j % 4 === 3,
    requestedMe: i === 0 && j === 0,
    comments: j === 2 ? 2 : 0,
  })),
  main: {
    branch: 'main',
    commits: [{ sha: 'b'.repeat(7), line: ['Fix the flaky retry', 'Tidy the cart totals', 'Cache the catalog page'][i % 3], by: 'ben', at: ago(30 + i * 90) }],
    ci: CI[i % CI.length],
    lookedAt: ago(1),
  },
  release: i % 2 === 0 ? { tag: `v1.${i}.0`, at: ago(2000 + i * 100), lookedAt: ago(1) } : { lookedAt: ago(1) },
}));
const overview = { projects: [{ project: ID, watch: true, watchedBy: 'default', notify: { ciFailed: true, reviewRequested: true, changesRequested: true, approved: true, ciPassed: false, comment: false, closed: false }, repos: watchRepos, needsAccount: [] }] };
const pulls = { call: async (route: string) => { if (route === 'GET /v1/pulls/watch') return overview; throw new Error(`no ${route}`); }, subscribe: () => () => undefined } as never;
const client = {
  call: async <A,>(route: string): Promise<A> => {
    if (route === 'GET /v1/projects/:id/folder') return { present: true } as A;
    if (route === 'GET /v1/projects') return [PROJECT] as A;
    if (route === 'GET /v1/ferrets')
      return [
        { id: 'f1', name: 'hayden', harness: 'claude', folder: '/work/studio', state: 'working', stateAt: ago(3) },
        { id: 'f2', name: 'tansy', harness: 'codex', folder: '/work/studio', state: 'idle', stateAt: ago(40) },
      ] as A;
    throw new Error(`no route ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as ProjectsClient;
const rows = (title: string) => ({ title, panel: () => <section className="kt-panel p-panel">{title}</section> });
const part = (Part: (p: never) => unknown) => (props: { project: string; daemon: string; layout: 'wide' | 'narrow'; onNavigate: (to: string) => void }) => <Part {...({ ...props, client: pulls } as never)} />;
const asks = { source: function S({ report }: ProjectsNeedsSourceProps) { useEffect(() => { report({ state: 'ready', need: { count: 1, to: '/x' } }); }, [report]); return null; } };
const provided: Record<string, unknown> = {
  [PROJECTS_BOARD_HOOK]: rows('Board'),
  [PROJECTS_INSIGHTS_HOOK]: rows('PRs'),
  [PROJECTS_RUNS_HOOK]: rows('CI'),
  [PROJECTS_ISSUES_HOOK]: rows('Issues'),
  [PROJECTS_RELEASES_HOOK]: rows('Releases'),
  [PROJECTS_NEEDS_ASKS_HOOK]: asks,
  [PROJECTS_NEEDS_CHECKS_HOOK]: { source: (p: never) => <ProjectChecksSource {...({ ...(p as object), client: pulls } as never)} /> },
  [PROJECTS_PR_COUNT_HOOK]: { source: (p: never) => <ProjectPrCountSource {...({ ...(p as object), client: pulls } as never)} /> },
  [PROJECTS_OVERVIEW_PARTS_HOOK]: {
    repositories: part(OverviewRepositories as never),
    openPulls: part(OverviewOpenPulls as never),
    latest: part(OverviewLatest as never),
  },
};
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={params.get('full') === '1' ? undefined : { height: '100dvh' }}>
      <WithAppHooks provided={provided}>
        <RouterProvider>
          <ScreenHrefProvider href={(d: string, p: string, s: string, a: Record<string, string>) => `/d/${d}/${p}/${s}/${a.repo ?? ''}/${a.number ?? ''}`}>
            <ProjectDetailPage client={client} daemon="fake" projectId={ID} />
          </ScreenHrefProvider>
        </RouterProvider>
      </WithAppHooks>
    </div>,
  );
