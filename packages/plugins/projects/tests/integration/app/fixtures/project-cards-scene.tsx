/**
 * Browser entry for r11 S9 (the Projects list as cards) over FAKE data: Projects' REAL hub, drawn from a registry of
 * `?projects=<n>` projects (the first has a repository, the second an active ferret) and two discoveries. No network.
 *
 *   ?projects=<n>   how many projects are registered (default 2)      ?discoveries=<n>   default 2
 *   ?machines=1     the same projects on other machines too: project-1 is on this machine and "box", and on "tablet", which is away;
 *                   a third project only "box" holds (owner Q3: one row, a chip per machine)
 *   ?missing=1      project-2's folder is not on this machine: its row says "Folder not found" (a fake daemon answers the folder reads)
 *   ?theme=<family>-<mode>
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import { ProjectInfoSchema } from '../../../../contract/index.ts';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import { groupProjects, type MachineProjects } from '../../../../app/lib/machine-groups.ts';
import { suggestedRows } from '../../../../app/lib/suggestions-model.ts';
import type { FerretRow } from '../../../../app/lib/ferrets.ts';
import type { ProjectsSlice } from '../../../../app/lib/projects-store.ts';
import { ProjectsHub } from '../../../../app/views/projects-hub.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const count = Number(params.get('projects') ?? '2');
const found = Number(params.get('discoveries') ?? '2');

const id = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const projects = Array.from({ length: count }, (_, index) =>
  ProjectInfoSchema.parse({
    id: id(index + 1),
    name: `project-${index + 1}`,
    path: `/fake/p${index + 1}`,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...(index === 0
      ? {
          repos: [{ path: '.', remote: 'https://github.com/fake-org/site', provider: 'github' }],
          git: { commonDirectory: '/fake/p1/.git' },
          lastActivity: '2026-08-06T10:00:00.000Z',
        }
      : {}),
  }),
);
const slice: ProjectsSlice = { projects, status: 'ready', error: null, readAt: null };
const ferrets: FerretRow[] = [
  {
    id: 'f1',
    name: 'ms-1',
    harness: 'claude',
    folder: '/fake/p2',
    state: 'working',
    stateAt: '2026-08-06T10:00:00.000Z',
  },
  { id: 'f2', name: 'ms-2', harness: 'claude', folder: '/fake/p2', state: 'idle', stateAt: '2026-08-06T10:00:00.000Z' },
  {
    id: 'f3',
    name: 'ms-3',
    harness: 'claude',
    folder: '/fake/p2',
    state: 'stopped',
    stateAt: '2026-08-06T10:00:00.000Z',
  },
];
const discoveries = Array.from({ length: found }, (_, index) => ({
  kind: 'recent' as const,
  tier: 'plain' as const,
  name: `scratch-${index + 1}`,
  path: `/fake/d${index + 1}`,
  repoCount: 0,
  repoNames: [],
  ferretsRan: true,
  lastActivity: '2026-08-06T10:00:00.000Z' as never,
}));

// Other machines' copies of the same projects, by shared repo address. Fake names and data only.
const elsewhere = (index: number, name: string, remote: string) =>
  ProjectInfoSchema.parse({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name,
    path: `/fake/${name}`,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    repos: [{ path: '.', remote, provider: 'github' }],
  });
const machines: readonly MachineProjects[] = [
  { daemon: 'fake', machine: 'laptop', reachable: true, readAt: Date.parse('2026-08-06T12:00:00.000Z'), projects },
  {
    daemon: 'box',
    machine: 'box',
    reachable: true,
    readAt: Date.parse('2026-08-06T12:00:00.000Z'),
    projects: [
      elsewhere(101, 'project-1', 'https://github.com/Fake-Org/site.git'),
      elsewhere(102, 'box-only', 'https://github.com/fake-org/box-only'),
    ],
  },
  {
    daemon: 'tablet',
    machine: 'tablet',
    reachable: false,
    readAt: Date.parse('2026-08-06T09:00:00.000Z'),
    projects: [elsewhere(201, 'project-1', 'https://github.com/fake-org/site')],
  },
];
const groups = params.get('machines') === '1' ? groupProjects(machines, 'fake') : undefined;
// The one route the rows read: whether each project's folder is there. Project 2's is not.
const missingClient: ProjectsClient | undefined =
  params.get('missing') === '1'
    ? {
        call: async <Answer,>(route: string, init?: { params?: Record<string, string> }): Promise<Answer> => {
          if (route !== 'GET /v1/projects/:id/folder') throw new Error(`no route ${route}`);
          return { present: init?.params?.id !== id(2) } as Answer;
        },
      }
    : undefined;

(window as unknown as { __navigated: string[] }).__navigated = [];
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      <RouterProvider>
        <ProjectsHub
          slice={slice}
          suggestions={suggestedRows({ suggestions: discoveries, dismissed: [], folded: [], scanning: false })}
          suggestionsError={null}
          ferrets={ferrets}
          daemon="fake"
          {...(groups === undefined ? {} : { groups })}
          {...(missingClient === undefined ? {} : { client: missingClient })}
          status={null}
          onRegister={async () => true}
          onDismiss={() => undefined}
          projectHref={projectId => `/d/fake/projects/${projectId}`}
          onNavigate={to => {
            (window as unknown as { __navigated: string[] }).__navigated.push(to);
          }}
          now={Date.parse('2026-08-06T12:00:00.000Z')}
        />
      </RouterProvider>
    </div>,
  );
