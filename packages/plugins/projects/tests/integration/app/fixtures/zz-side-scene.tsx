/** THROWAWAY (never committed to a PR branch): the panel beside a chat over a fake watch. Invented names only. */
import { ScreenHrefProvider } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ProjectSideList } from '../../../../../pulls/app/features/project-side/side-list.tsx';
import { WatchOverviewSchema, WatchedPullSchema } from '../../../../../pulls/contract/index.ts';

const NOTIFY = { ciFailed: true, reviewRequested: true, changesRequested: true, approved: true, ciPassed: false, comment: false, closed: false };
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const ref = (name: string) => ({ provider: 'github', owner: 'tidewell', name }) as const;
const sha = (n: number) => String(n).repeat(7).slice(0, 7);
const p = (repoName: string, n: number, over: Record<string, unknown>) =>
  WatchedPullSchema.parse({
    repo: ref(repoName), number: n, title: `Change number ${n}`, author: { login: 'jonas-fake' }, state: 'open', draft: false, review: 'none', ci: 'passing',
    headSha: 'a'.repeat(40), headRef: `branch-${n}`, baseRef: 'main', createdAt: ago(n * 300), updatedAt: ago(n * 7), url: `https://github.com/tidewell/${repoName}/pull/${n}`,
    mine: false, requestedMe: false, comments: 0, ...over,
  });
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'full'; // full | asks | empty
const width = params.get('width') ?? 'full';
const ID = '00000000-0000-4000-8000-000000000001';
const repoRow = (name: string, over: Record<string, unknown>) => ({ repo: ref(name), account: 'github-1', login: 'mina-fake', checkedAt: ago(1), pulls: [], ...over });
const asks = state === 'asks';
const watch = WatchOverviewSchema.parse({
  projects: [
    {
      project: ID, watch: true, watchedBy: 'you', notify: NOTIFY, needsAccount: [],
      repos: state === 'empty' ? [] : [
        repoRow('harbor-web', {
          pulls: [
            p('harbor-web', 41, { title: 'Fix the flaky tide table sync', mine: true, ci: asks ? 'failing' : 'passing', author: { login: 'mina-fake' } }),
            p('harbor-web', 40, { title: 'Add the export button to the quay list', requestedMe: asks, ci: 'running' }),
          ],
          main: { branch: 'main', commits: [{ sha: sha(1), line: 'Merge pull request #39 from tidewell/lighthouse', by: 'jonas-fake', at: ago(12) }], ci: asks ? 'failing' : 'passing', lookedAt: ago(1) },
        }),
        repoRow('harbor-api', {
          pulls: [p('harbor-api', 112, { title: 'Return the tide in metres', comments: 2 })],
          main: { branch: 'main', commits: [{ sha: sha(5), line: 'Return the tide in metres', by: 'jonas-fake', at: ago(90) }], ci: 'passing', lookedAt: ago(1) },
        }),
        repoRow('harbor-docs', {
          pulls: [],
          main: { branch: 'main', commits: [{ sha: sha(6), line: 'Document the harbour bell', by: 'mina-fake', at: ago(2) }], ci: 'running', lookedAt: ago(1) },
        }),
      ],
    },
  ],
});
const client = {
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') return watch;
    throw new Error(`no route ${route}`);
  }) as never,
};
const href = (_daemon: string, _plugin: string, screen: string, p2: Readonly<Record<string, string>> = {}) => `/d/fake/${screen}/${p2.number ?? ''}`;
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    createElement('div', { 'data-scene-ready': '', className: 'bg-bg text-fg', style: { minHeight: '100dvh', display: 'flex' } },
      createElement('div', { style: { width: width === 'narrow' ? 380 : '100%', borderRight: '1px solid var(--color-border-strong, #888)' } },
        createElement(RouterProvider as never, null,
          createElement(ScreenHrefProvider as never, { href },
            createElement(ProjectSideList as never, { client, daemon: 'fake', project: ID, shown: true, onNavigate: () => undefined })))),
    ),
  );
