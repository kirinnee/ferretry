/**
 * Browser entry for "Copy settings to…" (Projects design, "Same project elsewhere") over FAKE data: the REAL dialog, the REAL
 * "waiting for you" card and the REAL project row, each from a client that answers from nothing but this file. No network.
 *
 *   ?theme=<family>-<mode>&view=dialog|waiting|sent|row
 *   dialog: pick a machine (one is away) and read what goes and what is left out; sent: the same after Send;
 *   waiting: the other machine's card with its diff; row: a project row with its machine chips and the button.
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import { ProjectInfoSchema, type SettingsProposal } from '../../../../contract/index.ts';
import type { CopyEnd } from '../../../../app/features/settings-copy/copy-ends.ts';
import { CopySettingsDialog } from '../../../../app/features/settings-copy/copy-dialog.tsx';
import { ProposalCard } from '../../../../app/features/settings-copy/proposal-card.tsx';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import type { MachineChip, ProjectGroup } from '../../../../app/lib/machine-groups.ts';
import { ProjectCard } from '../../../../app/views/project-card.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'dialog';

const id = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const project = (index: number) =>
  ProjectInfoSchema.parse({
    id: id(index),
    name: 'site',
    path: '/fake/site',
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    repos: [{ path: '.', remote: 'https://github.com/fake-org/site', provider: 'github' }],
  });
const chip = (daemon: string, index: number, over: Partial<MachineChip> = {}): MachineChip => ({
  daemon,
  machine: daemon,
  project: project(index),
  reachable: true,
  lastSeenAt: Date.parse('2026-08-06T12:00:00.000Z'),
  here: daemon === 'laptop',
  ...over,
});

const FILES: Record<string, string> = {
  [`projects/${id(1)}.yaml`]: 'consent:\n  merge: ask\ndefaults:\n  runtime: fake-runtime\n',
  [`loop-projects/${id(1)}.yaml`]: 'review:\n  rounds: 2\n  token: ghp_0123456789abcdef0123456789abcdef0123\n',
  [`projects/${id(2)}.yaml`]: 'consent:\n  merge: ask\nsetup:\n  completedAt: 2026-08-01T10:00:00.000Z\n',
  [`loop-projects/${id(2)}.yaml`]: '',
};
const client = (answer: (route: string, query?: Record<string, string>) => unknown): ProjectsClient =>
  ({
    call: async (route: string, init?: { query?: Record<string, string> }) => answer(route, init?.query),
  }) as unknown as ProjectsClient;

const source: CopyEnd = {
  chip: chip('laptop', 1),
  press: async act => await act(),
  client: client((_route, query) => {
    if (view === 'invalid')
      return {
        exists: true,
        text: query?.path?.startsWith('projects/') ? 'defaults: {runtime: 2}\n' : 'review:\n  rounds: 2\n',
        etag: 'e',
      };
    const text = FILES[query?.path ?? ''];
    return text === undefined || text === ''
      ? { exists: false, text: '', etag: 'absent' }
      : { exists: true, text, etag: 'e' };
  }),
};
const sendable = (daemon: string): CopyEnd => ({
  chip: chip(daemon, 2),
  press: async act => await act(),
  client: client(() => ({ proposal: proposal })),
});
const proposal: SettingsProposal = {
  from: 'laptop',
  receivedAt: '2026-08-06T12:00:00.000Z' as SettingsProposal['receivedAt'],
  revision: '11111111-1111-4111-8111-111111111111',
  files: [
    { collection: 'projects', text: 'consent:\n  merge: always\ndefaults:\n  runtime: fake-runtime\n' },
    { collection: 'loop-projects', text: 'review:\n  rounds: 2\n' },
  ],
};
const targets: readonly CopyEnd[] = [
  sendable('box'),
  sendable('desk'),
  { ...sendable('tablet'), chip: chip('tablet', 3, { reachable: false }) },
];

const waitingClient = client((route, query) => {
  if (route === 'GET /v1/projects/:id/settings-proposal') return { proposal };
  if (route === 'PUT /v1/config/file')
    throw Object.assign(new Error('The file changed since it was read.'), { status: 409 });
  if (view === 'malformed' && query?.path?.startsWith('projects/'))
    return { exists: true, text: 'setup: [unclosed', etag: 'malformed-etag' };
  const text = FILES[query?.path ?? ''];
  return text === undefined || text === ''
    ? { exists: false, text: '', etag: 'absent' }
    : { exists: true, text, etag: 'e' };
});

const group: ProjectGroup = {
  key: 'k',
  chips: [chip('laptop', 1), chip('box', 2), chip('tablet', 3, { reachable: false })],
  primary: chip('laptop', 1),
};

const App = () => {
  if (view === 'waiting' || view === 'refused' || view === 'malformed')
    return (
      <main className="grid gap-panel p-panel" data-scene-main="">
        <ProposalCard client={waitingClient} projectId={id(2)} />
      </main>
    );
  if (view === 'row')
    return (
      <ul className="fy-pcards p-panel" data-scene-main="">
        <ProjectCard
          project={project(1)}
          activeFerrets={0}
          daemon="laptop"
          href="/d/laptop/projects/x"
          group={group}
          now={Date.parse('2026-08-06T12:00:00.000Z')}
          onCopySettings={() => undefined}
          onNavigate={() => undefined}
        />
      </ul>
    );
  return <CopySettingsDialog open onClose={() => undefined} source={source} targets={targets} />;
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      <RouterProvider>
        <App />
      </RouterProvider>
    </div>,
  );
