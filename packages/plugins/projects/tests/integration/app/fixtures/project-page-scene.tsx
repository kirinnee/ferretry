/**
 * Browser entry for the project page (header facts, "needs you" strip, tabs) over FAKE data: Projects' REAL project page,
 * with the other plugins' hooks stood in by small fakes (a plugin's tests may not import another plugin's views; the real
 * Board and PRs panels are proved in their own suites). No network.
 *
 *   ?tab=<overview|prs|ci|board|files|ferrets|issues|releases|settings>   the tab the address names
 *   ?needs=<both|asks|failed|none>             which "needs you" sources answer (default both); failed: the PRs read failed
 *   ?plugins=<all|none>                        whether Board and PRs & CI are provided (default all)
 *   ?theme=<family>-<mode>
 */
import { WithAppHooks } from '@ferretry/app/testing/settings-shell';
import { RouterProvider } from '@ferretry/app/testing/router';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ProjectInfoSchema,
  PROJECTS_BOARD_HOOK,
  PROJECTS_OVERVIEW_PARTS_HOOK,
  PROJECTS_INSIGHTS_HOOK,
  PROJECTS_ISSUES_HOOK,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
  PROJECTS_RELEASES_HOOK,
  PROJECTS_RUNS_HOOK,
  type ProjectsNeedsSourceProps,
} from '../../../../contract/index.ts';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../../app/views/project-detail.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const needs = params.get('needs') ?? 'both';
const prCount = Number(params.get('prs') ?? '0');
const ferretCount = Number(params.get('ferrets') ?? '2');
const plugins = params.get('plugins') ?? 'all';

const ID = '00000000-0000-4000-8000-000000000001';
const PROJECT = ProjectInfoSchema.parse({
  id: ID,
  name: 'lantern',
  path: '/fake/lantern',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
  lastActivity: new Date(Date.now() - 40_000).toISOString(),
  accounts: ['github-fake-octo'],
  repos: [
    { path: '.', remote: 'https://github.com/fake-org/zinc', provider: 'github' },
    { path: 'argon', remote: 'https://github.com/fake-org/argon', provider: 'github' },
  ],
});

const client = {
  call: async <Answer,>(route: string): Promise<Answer> => {
    // The folder is there: Start waits for it to be confirmed.
    if (route === 'GET /v1/projects/:id/folder') return { present: true } as Answer;
    if (route === 'GET /v1/projects') return [PROJECT] as Answer;
    if (route === 'GET /v1/ferrets')
      return [
        ...Array.from({ length: Math.max(0, ferretCount - 2) }, (_, index) => ({
          id: `x${index}`,
          name: `ferret-${index + 3}`,
          harness: 'claude',
          folder: '/fake/lantern',
          state: 'working',
          stateAt: '2026-08-06T10:00:00.000Z',
        })),
        {
          id: 'f1',
          name: 'hayden',
          harness: 'claude',
          folder: '/fake/lantern',
          state: 'working',
          stateAt: '2026-08-06T10:00:00.000Z',
        },
        {
          id: 'f2',
          name: 'a-ferret-with-a-rather-long-callsign-for-the-row',
          harness: 'codex',
          folder: '/fake/lantern',
          state: 'idle',
          stateAt: '2026-08-06T10:00:00.000Z',
        },
      ] as Answer;
    throw new Error(`no route ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as ProjectsClient;

/** Stand-in for a plugin's tab panel: a few honest rows in the position and width the real one has. */
const rows = (title: string) => ({
  title,
  panel: () => (
    <section className="kt-panel grid gap-sm p-panel" aria-label={title}>
      <h2 className="m-0 text-title font-semibold text-fg">{title}</h2>
      <ul className="m-0 grid list-none gap-xs p-0">
        {['Fix the flaky retry in the sync worker', 'Add the export button', 'Docs pass'].map(each => (
          <li
            className="flex min-h-[44px] items-center rounded-panel border border-border-strong bg-surface-2 px-panel text-ui"
            key={each}
          >
            {each}
          </li>
        ))}
      </ul>
    </section>
  ),
});

const source = (count: number, to: string) => ({
  source: function Source({ report }: ProjectsNeedsSourceProps) {
    useEffect(() => {
      report({ state: 'ready', need: { count, to } });
    }, [report]);
    return null;
  },
});

/** A source whose read failed with nothing known: "Couldn’t check PRs", never "nothing needs you". */
const failed = {
  source: function Source({ report }: ProjectsNeedsSourceProps) {
    useEffect(() => {
      report({ state: 'failed' });
    }, [report]);
    return null;
  },
};

const provided: Record<string, unknown> = {
  ...(prCount === 0
    ? {}
    : {
        [PROJECTS_OVERVIEW_PARTS_HOOK]: {
          repositories: () => null,
          latest: () => null,
          openPulls: () => (
            <section aria-label="Open PRs" className="kt-panel grid gap-sm p-panel">
              <h2 className="m-0 text-title font-semibold text-fg">Open PRs</h2>
              <ul className="m-0 grid list-none gap-xs p-0">
                {Array.from({ length: prCount }, (_, index) => 100 + index).map(number => (
                  <li
                    className="flex min-h-[44px] items-center rounded-panel border border-border-strong bg-surface-2 px-panel text-ui"
                    key={number}
                  >
                    #{number} Make the sync worker retry with a backoff
                  </li>
                ))}
              </ul>
            </section>
          ),
        },
      }),
  ...(plugins === 'all'
    ? {
        [PROJECTS_BOARD_HOOK]: rows('Board'),
        [PROJECTS_INSIGHTS_HOOK]: rows('PRs & CI'),
        [PROJECTS_RUNS_HOOK]: rows('CI'),
        [PROJECTS_ISSUES_HOOK]: rows('Issues'),
        [PROJECTS_RELEASES_HOOK]: rows('Releases'),
      }
    : {}),
  ...(needs === 'none' || plugins === 'none'
    ? {}
    : {
        [PROJECTS_NEEDS_ASKS_HOOK]: source(2, '/fake/agenda'),
        ...(needs === 'both' ? { [PROJECTS_NEEDS_CHECKS_HOOK]: source(1, '/fake/pulls') } : {}),
        ...(needs === 'failed' ? { [PROJECTS_NEEDS_CHECKS_HOOK]: failed } : {}),
      }),
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      <WithAppHooks provided={provided}>
        <RouterProvider>
          <ProjectDetailPage client={client} daemon="fake" projectId={ID} />
        </RouterProvider>
      </WithAppHooks>
    </div>,
  );
