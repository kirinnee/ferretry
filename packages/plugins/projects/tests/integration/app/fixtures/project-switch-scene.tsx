/**
 * Browser entry for the project switch sheet and pins over FAKE data: Projects' REAL project page (its name opens the sheet)
 * and REAL Projects list (pinned cards lead, each card has a pin), over a daemon that answers from memory. No network.
 *
 *   ?view=project   the project page of project-1     ?view=list   the Projects list
 *   ?projects=<n>   how many projects the fake daemon registers (default 7)
 *   ?pinned=<n>     how many of the LAST projects start pinned on this device (default 0)
 *   ?theme=<family>-<mode>
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import { ProjectInfoSchema } from '../../../../contract/index.ts';
import { projectPageRoutes } from './project-page-routes.ts';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import { devicePins, useProjectPins } from '../../../../app/features/project-switch/pins-store.ts';
import { pinKey } from '../../../../app/features/project-switch/switch-model.ts';
import { ProjectDetailPage } from '../../../../app/views/project-detail.tsx';
import { ProjectsHub } from '../../../../app/views/projects-hub.tsx';
import { useProjectsSlice } from '../../../../app/hooks/use-projects.ts';
import { projectsStoreFor } from '../../../../app/views/context.ts';
import { CORE, renderSettingsShellOf } from '@ferretry/app/testing/settings-shell';
import projectsApp from '../../../../app/index.ts';
import manifest from '../../../../manifest.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'project';
const count = Number(params.get('projects') ?? '7');
const pinned = Number(params.get('pinned') ?? '0');
const NAMES = ['site', 'api', 'docs', 'mobile-app', 'infra', 'design-system', 'a-project-with-a-rather-long-name'];

const id = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const PROJECTS = Array.from({ length: count }, (_, index) =>
  ProjectInfoSchema.parse({
    id: id(index + 1),
    name: NAMES[index] ?? `project-${index + 1}`,
    path: `/fake/work/${NAMES[index] ?? `project-${index + 1}`}`,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...(index < 4
      ? { lastActivity: new Date(Date.parse('2026-09-20T10:00:00.000Z') - (index + 1) * 5 * 3_600_000).toISOString() }
      : {}),
    ...(index % 3 === 0
      ? { repos: [{ path: '.', remote: `https://github.com/fake-org/repo-${index}`, provider: 'github' }] }
      : {}),
  }),
);

for (const project of PROJECTS.slice(Math.max(0, PROJECTS.length - pinned))) {
  const key = pinKey(view === 'nav' ? 'ws' : 'fake', project.id);
  if (!devicePins.snapshot().includes(key)) devicePins.toggle(key);
}

const client = {
  call: async <Answer,>(route: string): Promise<Answer> => {
    // The folder is there: Start waits for it to be confirmed.
    if (route === 'GET /v1/projects/:id/folder') return { present: true } as Answer;
    if (route === 'GET /v1/projects') return PROJECTS as Answer;
    if (route === 'GET /v1/ferrets') return [] as Answer;
    const answer = projectPageRoutes({
      id: id(1),
      name: PROJECTS[0]?.name ?? 'site',
      path: PROJECTS[0]?.path ?? '/fake',
    })[route];
    if (answer !== undefined)
      return (typeof answer === 'function' ? (answer as (call: object) => unknown)({}) : answer) as Answer;
    throw new Error(`no route ${route}`);
  },
} as unknown as ProjectsClient;

function List() {
  const slice = useProjectsSlice(projectsStoreFor(client));
  const { pins, toggle } = useProjectPins();
  return (
    <ProjectsHub
      slice={slice}
      suggestions={[]}
      suggestionsError={null}
      status={null}
      onRegister={() => Promise.resolve(true)}
      onDismiss={() => {}}
      now={Date.parse('2026-09-20T10:00:00.000Z')}
      daemon="fake"
      pins={{ keys: pins, toggle }}
      projectHref={projectId => `/d/fake/projects/${projectId}`}
    />
  );
}

const root = document.getElementById('root');
if (view === 'nav') {
  window.history.replaceState({}, '', `/d/ws/projects/${id(1)}${window.location.search}`);
  renderSettingsShellOf(
    [
      ...CORE,
      {
        id: manifest.id,
        title: manifest.title,
        core: false,
        contract: 'fake-projects',
        consumes: [],
        manifest,
        app: projectsApp,
      },
    ],
    {
      deviceLayout: {
        nav: { items: ['daemons', 'projects.projects', 'settings'] },
        'composer.tools': [],
        panels: { 'ferret.side': [] },
        side: { holds: 'none' },
        phone: { nav: { side: 'bottom' } },
      },
      answer: request => {
        if (request.path.endsWith('/repos/scan'))
          return {
            status: 202,
            headers: {},
            body: {
              id: id(99),
              kind: 'scan',
              phase: 'done',
              repos: { repos: [], truncated: false },
              startedAt: '2026-09-20T10:00:00.000Z',
            },
          };
        const body = request.path === '/v1/projects' ? PROJECTS : request.path === '/v1/ferrets' ? [] : undefined;
        return body === undefined ? undefined : { status: 200, headers: {}, body };
      },
    },
  );
} else if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      {view === 'list' ? (
        <List />
      ) : (
        <RouterProvider>
          <ProjectDetailPage client={client} daemon="fake" projectId={id(1)} />
        </RouterProvider>
      )}
    </div>,
  );
