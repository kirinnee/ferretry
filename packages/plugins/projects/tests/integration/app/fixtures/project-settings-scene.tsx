/**
 * Browser entry for B5-19 S11 (a project's Settings screen, the "finish setting up" banner): Projects' REAL screens over a
 * scripted daemon. Fake names, no network.
 *
 *   ?view=settings|detail   the Settings screen (default) or the project page
 *   ?setup=none|done        whether the project's settings file says the setup was finished (default: none)
 *   ?rename=ok|refused      how the daemon answers a rename
 *   ?repos=unscanned|scanning  the record holds no repos (registered, never scanned): the scan finds three / is still walking
 *   ?loops=broken  the Loops file does not check (the daemon names its first problem)
 *   ?grants=read  a device that may read but not change what the other domains keep
 *   ?theme=<palette>-<mode>
 */
import { RouterProvider, WithViewPlace } from '@ferretry/app/testing/router';
import type { ViewPlace } from '@ferretry/app';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import { createRoot } from 'react-dom/client';
import { type ProjectInfo, ProjectInfoSchema } from '../../../../contract/index.ts';
import { ProjectDetailPage } from '../../../../app/views/project-detail.tsx';
import { ProjectSettingsPage } from '../../../../app/views/project-settings-page.tsx';
import { answerFor, FILES, summaryOf } from '../../../unit/app/support/finder-fixtures.ts';
import { PROJECT, scripted } from '../../../unit/app/support/client.ts';
import { ANSWERS, LIST, listAnswer } from '../../../unit/app/support/worktree-fixtures.ts';
import { projectPageRoutes } from './project-page-routes.ts';

const params = new URLSearchParams(window.location.search);
// The page draws the tab its address names (`?tab=`); the detail view is about the more tab, so it opens there.
if (!params.has('tab')) {
  params.set('tab', 'more');
  window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
}
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'settings';
const done = params.get('setup') === 'done';
const refuseRename = params.get('rename') === 'refused';
const brokenLoops = params.get('loops') === 'broken';
const readOnly = params.get('grants') === 'read';
/** A device that holds the machine's reads but none of its configure grants: every route that changes a file is refused. */
const readOnlyPlace: ViewPlace = {
  daemon: 'fake',
  machine: 'workstation',
  online: true,
  authority: () => ({ kind: 'refused', refusal: 'not-granted' }),
  authorityOf: route => (route.startsWith('GET ') ? { kind: 'open' } : { kind: 'refused', refusal: 'not-granted' }),
  press: act => act(),
};

const unscanned = params.get('repos');
const repoRecords = ['zinc', 'docs', 'infra'].map(path => ({
  path,
  remote: `https://github.com/fake-org/nitroso.${path}`,
  provider: 'github' as const,
  ...(path === 'zinc' ? { checkouts: 3 } : {}),
}));
let held: ProjectInfo = ProjectInfoSchema.parse({
  ...PROJECT,
  name: 'nitroso',
  accounts: ['github-1'],
  ...(unscanned === null ? { repos: repoRecords } : {}),
});
/** The scan job the daemon would run: it keeps what it finds on the record, or (`scanning`) is still walking. */
const scanJob = (phase: 'scanning' | 'done') => ({
  id: '44444444-4444-4444-8444-444444444444',
  kind: 'scan',
  phase,
  startedAt: '2026-12-12T10:00:00.000Z',
  foldersChecked: 312,
  reposFound: 3,
  ...(phase === 'done' ? { endedAt: '2026-12-12T10:00:01.000Z', repos: { repos: repoRecords, truncated: false } } : {}),
});

const runtime = (name: string) => ({
  id: `rt-${name}`,
  name,
  wrapper: name,
  harness: 'claude-code' as const,
  credential: { id: `login-${name}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
});
const catalog = RuntimeCatalogSchema.parse({
  format: 'present',
  runtimes: [runtime('claude-opus'), runtime('codex-default')],
});

const client = scripted({
  // Merging and Remove read routes of their own: answered, so no section says it could not read.
  ...projectPageRoutes(PROJECT),
  'GET /v1/projects': () => [held],
  'PATCH /v1/projects/:id': (call: { body?: unknown }) => {
    if (refuseRename) throw Object.assign(new Error('This device may not rename projects.'), { status: 403 });
    held = { ...held, name: (call.body as { name: string }).name };
    return held;
  },
  'POST /v1/projects/:id/repos/scan': () => scanJob('scanning'),
  // The merge order: the daemon answers the order it now keeps.
  'PUT /v1/projects/:id/repo-order': (call: { body?: unknown }) => ({
    order: (call.body as { order: string[] }).order,
  }),
  'GET /v1/projects/jobs/:id': () => {
    if (unscanned === 'scanning') return scanJob('scanning');
    held = ProjectInfoSchema.parse({ ...held, repos: repoRecords });
    return scanJob('done');
  },
  'GET /v1/ferrets': [],
  // The folder is there: Start waits for it to be confirmed.
  'GET /v1/projects/:id/folder': { present: true },
  // Tools' project-filtered read: names only (a slot's pointer is never drawn).
  'GET /v1/tools': {
    packages: [],
    installs: [
      {
        project: { id: PROJECT.id, name: 'nitroso' },
        tool: 'aws',
        install: 'work',
        label: 'aws · work',
        default: true,
      },
      { project: { id: PROJECT.id, name: 'nitroso' }, tool: 'gh', install: 'fake', label: 'gh · fake', default: false },
    ],
  },
  'GET /v1/board/projects/:projectId/switch': { projectId: PROJECT.id, on: false, setBy: 'default', setAt: null },
  // Pulls' watch overview: the PR-alerts panel reads this project's row.
  'GET /v1/pulls/watch': {
    projects: [
      {
        project: PROJECT.id,
        watch: true,
        watchedBy: 'you',
        notify: { ciFailed: true, approved: true, comment: false },
      },
    ],
  },
  [FILES]: (call: { query?: Readonly<Record<string, string>> }) =>
    answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
  'GET /v1/git-accounts': [{ id: 'github-1', login: 'fake-octocat', keys: { ssh: { id: 1 } } }],
  'GET /v1/config/file': (call: { query?: Readonly<Record<string, string>> }) =>
    (call.query?.path ?? '').startsWith('projects/')
      ? {
          path: call.query?.path,
          exists: done,
          text: done
            ? 'setup:\n  completedAt: "2026-12-12T10:00:00.000Z"\ndefaults:\n  runtime: "claude-opus"\nbrowser:\n  homeProfile: "work"\n'
            : '',
          etag: 'e1',
        }
      : brokenLoops && (call.query?.path ?? '').startsWith('loop-projects/')
        ? {
            path: call.query?.path,
            exists: true,
            text: 'run:\n  minutes: soon\n',
            etag: 'e2',
            state: 'invalid',
            issues: [{ path: 'run.minutes', severity: 'error', message: 'run.minutes must be a number of minutes' }],
          }
        : { path: call.query?.path, exists: false, text: '', etag: 'absent' },
  'GET /v1/browser/identities': {
    identities: [
      { identity: 'agent', builtIn: true },
      { identity: 'work', builtIn: false },
      { identity: 'client-a', builtIn: false },
    ],
    maxRunning: 4,
  },
  'GET /v1/runtimes': catalog,
  'GET /v1/runtimes/machine': { defaultRuntime: 'claude-opus' },
  'GET /v1/worktrees': { worktrees: [], managedRoot: '/home/fake/.ferretry-worktrees' },
  [LIST]: (call: { query?: Readonly<Record<string, string>> }) =>
    listAnswer(call.query?.commonDir ?? '', ANSWERS[call.query?.commonDir ?? ''] ?? []),
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      <RouterProvider>
        {view === 'detail' ? (
          <ProjectDetailPage client={client} daemon="fake" projectId={PROJECT.id} />
        ) : readOnly ? (
          <WithViewPlace place={readOnlyPlace}>
            <ProjectSettingsPage client={client} daemon="fake" projectId={PROJECT.id} />
          </WithViewPlace>
        ) : (
          <ProjectSettingsPage client={client} daemon="fake" projectId={PROJECT.id} />
        )}
      </RouterProvider>
    </div>,
  );

document.head.append(Object.assign(document.createElement('style'), { textContent: 'body::after{content:"";display:block;width:3000px;height:1px}' }));
