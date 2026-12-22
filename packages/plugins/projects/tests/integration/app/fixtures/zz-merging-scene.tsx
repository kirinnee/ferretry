/** SCRATCH (not committed): the REAL project settings screen over a made-up daemon that answers as the real one would, for the h-merging-* pictures. ?scene=waits|checking|unknown|saved&theme=studio-light|dark */
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import { ProjectInfoSchema } from '../../../../contract/index.ts';
import { ProjectSettings } from '../../../../app/features/project-setup/settings-screen.tsx';
import { useProjectsSlice } from '../../../../app/hooks/use-projects.ts';
import { projectsStoreFor } from '../../../../app/views/context.ts';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import { scripted } from '../../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'waits';

const PROJECT = ProjectInfoSchema.parse({
  id: '33333333-3333-4333-8333-333333333333',
  name: 'harbor-shop',
  path: '/work/harbor-shop',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
  repos: [{ path: '.', remote: 'https://github.com/harbor-co/harbor-shop', provider: 'github' }],
});

const state = {
  text: scene === 'saved' ? '' : scene === 'waits' || scene === 'unknown' || scene === 'checking' ? 'consent:\n  merge: always\n' : '',
  exists: scene !== 'saved',
  pending: scene === 'waits' || scene === 'unknown' || scene === 'checking',
  inForce: 'ask' as 'ask' | 'always' | 'never',
};

const consent = () => ({
  setting: state.inForce,
  repos: [
    {
      repo: 'harbor-co/harbor-shop',
      standing: state.inForce === 'ask' ? null : { kind: 'settings', value: state.inForce },
    },
  ],
});

const runtime = (name: string) => ({
  id: `rt-${name}`,
  name,
  wrapper: name,
  harness: 'claude-code' as const,
  credential: { id: `login-${name}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: { harness: 'claude-code', available: { available: true }, applied: [], skipped: [], conflicts: [], partial: [] },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
});

const calls: unknown[] = [];
(window as unknown as { __calls: unknown[] }).__calls = calls;
const client = scripted({
  'GET /v1/projects': () => [PROJECT],
  'GET /v1/config/file': (call: { query?: Record<string, string> }) =>
    (call.query?.path ?? '').startsWith('projects/')
      ? { path: call.query?.path, exists: state.exists, text: state.text, etag: 'e1', ...(state.pending ? { state: 'pending' } : {}) }
      : { path: call.query?.path, exists: false, text: '', etag: 'absent' },
  'PUT /v1/config/file': (call: { body?: unknown }) => {
    state.text = (call.body as { text: string }).text;
    state.exists = true;
    state.pending = false;
    const merge = /merge:\s*"?(\w+)/u.exec(state.text)?.[1];
    if (merge === 'ask' || merge === 'always' || merge === 'never') state.inForce = merge;
    return { path: (call.body as { path: string }).path, etag: 'e2', outcome: 'applied' };
  },
  'GET /v1/git-accounts/merge-consent/:project': () =>
    scene === 'checking'
      ? new Promise(() => undefined)
      : scene === 'unknown'
        ? Promise.reject(Object.assign(new Error('Git accounts is off'), { status: 503 }))
        : consent(),
  'GET /v1/runtimes': RuntimeCatalogSchema.parse({ format: 'present', runtimes: [runtime('claude-opus'), runtime('codex-default')] }),
  'GET /v1/runtimes/machine': { defaultRuntime: 'claude-opus' },
  'GET /v1/worktrees': { worktrees: [], managedRoot: '/home/k/.ferretry-worktrees' },
}, calls as never);

function Live() {
  const slice = useProjectsSlice(projectsStoreFor(client));
  const project = slice.projects?.find(each => each.id === PROJECT.id);
  return project === undefined ? null : (
    <div style={{ padding: 12 }}>
      <ProjectSettings client={client} daemon="workstation" project={project} onNavigate={() => undefined} />
    </div>
  );
}

createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(
  <RouterProvider>
    <Live />
  </RouterProvider>,
);
