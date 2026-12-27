/**
 * The browser entry for "Create a project" over FAKE data (no daemon, no account, no real folder): the REAL folder
 * explorer, the REAL create flow and the REAL account links, driven by a client that answers from a tiny fake home.
 *
 *   ?theme=<family>-<mode>&stage=<before|explorer|links|flow|repos|repos-scanning|clone-progress|github-pick|github-empty|github-none|hub-empty|hub-list>[&view=card|list][&at=<folder>][&source=clone]
 *   stage=defaults-reading (the runtimes never answer) and stage=defaults-failed (they are refused) show the Defaults step's waits.
 */
import { swatchAttributes } from '@ferretry/app';
import { useState } from 'react';
import { WhereFolder } from '../../../../app/views/new-ferret-where-folder.tsx';
import { createRoot } from 'react-dom/client';
import { AccountLinksView } from '../../../../app/features/create-project/account-links.tsx';
import { CreateProjectFlow } from '../../../../app/features/create-project/create-project-flow.tsx';
import { NameStep } from '../../../../app/features/create-project/name-step.tsx';
import {
  CREATE_STEPS,
  createProgress,
  emptyCreateDraft,
} from '../../../../app/features/create-project/create-project-model.ts';
import { CREATE_STEPS as STEPS } from '../../../../app/features/create-project/create-project-model.ts';
import { GithubStep } from '../../../../app/features/create-project/github-step.tsx';
import { useGitAccounts } from '../../../../app/features/create-project/use-git-accounts.ts';
import { FolderExplorer } from '../../../../app/features/folder-explorer/folder-explorer.tsx';
import { FolderPicker } from '../../../../app/features/folder-explorer/folder-picker.tsx';
import { explorerViewPreference } from '../../../../app/features/folder-explorer/explorer-view-preference.ts';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import { suggestedRows } from '../../../../app/lib/suggestions-model.ts';
import {
  emptyProjectRegistrationDraft,
  type ProjectRegistrationStatus,
} from '../../../../app/lib/registration-model.ts';
import { AddProjectForm } from '../../../../app/views/add-project-form.tsx';
import { ProjectsHub } from '../../../../app/views/projects-hub.tsx';
import {
  type ProjectsConnectAccountProps,
  ProjectInfoSchema,
  ProjectJobSchema,
  ProjectRefSchema,
  type RegisterProjectRequest,
} from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
{
  const name = params.get('theme') ?? 'watercolour-light';
  const root = document.documentElement;
  const look = swatchAttributes(name);
  root.setAttribute('data-style', look['data-style']);
  root.setAttribute('data-palette', look['data-palette']);
  root.setAttribute('data-mode', look['data-mode']);
  root.setAttribute('data-theme', name);
}
const stage = params.get('stage') ?? 'flow';
const view = params.get('view');
if (view === 'card' || view === 'list') explorerViewPreference.write(view);
const startAt = params.get('at') ?? undefined;
const source = params.get('source') === 'clone' ? 'clone' : 'folder';

const at = '2026-08-01T10:00:00.000Z';
const entry = (name: string, kind: 'folder' | 'file' = 'folder', isRepo = false) => ({
  name,
  kind,
  isRepo,
  hidden: false,
  modifiedAt: at,
});
const HOME = '/home/sam';
const TREE: Record<string, readonly ReturnType<typeof entry>[]> = {
  [HOME]: [
    entry('Documents'),
    entry('Downloads'),
    entry('notes', 'folder'),
    entry('work'),
    entry('ferretry-demo', 'folder', true),
    entry('todo.txt', 'file'),
    entry('recipes.md', 'file'),
  ],
  [`${HOME}/work`]: [entry('clients'), entry('ferretry-demo', 'folder', true), entry('scratch')],
  [`${HOME}/work/clients`]: [entry('acme', 'folder', true), entry('globex'), entry('initech', 'folder', true)],
  [`${HOME}/work/clients/acme`]: [
    entry('api', 'folder', true),
    entry('web', 'folder', true),
    entry('README.md', 'file'),
  ],
};
TREE[`${HOME}/many`] = Array.from({ length: 40 }, (_, i) => entry(`project-${String(i + 1).padStart(2, '0')}`, 'folder', i % 7 === 0));
const crumbsFor = (path: string) => {
  const parts = path.slice(HOME.length).split('/').filter(Boolean);
  return [
    { name: '~', path: HOME },
    ...parts.map((name, index) => ({ name, path: `${HOME}/${parts.slice(0, index + 1).join('/')}` })),
  ];
};

const project = ProjectInfoSchema.parse({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'acme',
  path: `${HOME}/work/clients/acme`,
  source: 'existing-folder',
  createdAt: at,
  git: { commonDirectory: `${HOME}/work/clients/acme/.git` },
});
const ACCOUNTS = [
  { id: 'github-101', login: 'sam-dev' },
  { id: 'github-202', login: 'sam-at-work' },
];

/**
 * A STAND-IN for Git accounts' connect card, which a plugin's suite cannot import (another package is reached only through
 * its contract). The flow mounts whatever provides `projects.connect-account`; the real card's own shots (consent words,
 * code, countdown) are Git accounts', so here it is only its idle button, in the position and size the real one has.
 */
const connectProvider = {
  /** The provider's public key record says the project's key is complete: the sentence appears only then. */
  projectKeyStatus: async () => ({ phase: 'ready' as const }),
  panel: ({ connected }: ProjectsConnectAccountProps) => (
    <div>
      <button type="button" className="kt-btn min-h-[44px]" data-fake-connect-card="">
        {connected === 0 ? 'Connect a GitHub account' : 'Connect another GitHub account'}
      </button>
    </div>
  ),
};

/** lantern-shaped: repos checked out many times, a long address that must wrap, one off GitHub, one local only. */
const REPOS = {
  repos: [
    {
      path: 'zinc',
      remote: 'https://github.com/AcmeHarbor/lantern.zinc',
      provider: 'github',
      via: 'github-acorn',
      checkouts: 4,
    },
    {
      path: 'helium',
      remote: 'https://github.com/AcmeHarbor/lantern.helium.with-a-very-long-name-that-has-to-wrap',
      provider: 'github',
      via: 'github-acorn',
      checkouts: 2,
    },
    { path: 'docs', remote: 'https://gitlab.com/acorn/docs' },
    { path: 'scratch' },
  ],
  truncated: true,
  truncatedBy: 'folders',
};

const runtimeRow = (name: string, launch: object = { available: true }, disabled?: object) => ({
  id: `rt-${name}`,
  name,
  wrapper: name,
  harness: 'claude-code',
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
  launch,
  ...(disabled === undefined ? {} : { disabled }),
  sameAs: [],
});
const RUNTIMES = {
  format: 'present',
  runtimes: [
    runtimeRow('claude-opus'),
    runtimeRow('claude-zai-glm'),
    runtimeRow('dsh-deepseek', { available: false, reason: 'Not installed' }),
    runtimeRow('opencode-glm', { available: false, reason: 'Sign in to launch' }),
  ],
};
const worktree = (path: string, branch: string, extra: object = {}, detached = false) => ({
  path,
  main: false,
  bare: false,
  tracked: 'none',
  live: {
    branch,
    detached,
    status: {
      staged: false,
      unstaged: false,
      untracked: false,
      ignored: false,
      conflicted: false,
      dirtySubmodule: false,
      truncated: false,
    },
    undetermined: [],
  },
  ...extra,
});
const WORKTREES = [
  worktree(`${HOME}/work/clients/acme`, 'main', { main: true }),
  worktree(`${HOME}/old/acme-fix-login-with-a-long-folder-name`, 'fix/login'),
  worktree(`${HOME}/old/acme-spike`, 'spike/search'),
  worktree(`${HOME}/old/acme-detached`, 'HEAD', {}, true),
];

const client: ProjectsClient = {
  call: async <Answer,>(route: string, init?: { query?: Record<string, string>; body?: unknown }): Promise<Answer> => {
    if (route === 'GET /v1/runtimes') {
      if (stage === 'defaults-reading') return new Promise<Answer>(() => {});
      if (stage === 'defaults-failed')
        throw new Error('The daemon could not read its runtimes: the catalog is locked.');
      return RUNTIMES as Answer;
    }
    if (route === 'GET /v1/runtimes/machine') return { defaultRuntime: 'claude-opus' } as Answer;
    if (route === 'GET /v1/config/file')
      return { path: init?.query?.path, exists: false, text: '', etag: 'absent' } as Answer;
    if (route === 'PUT /v1/config/file') return { path: 'projects/x.yaml', etag: 'e1', outcome: 'applied' } as Answer;
    if (route === 'GET /v1/worktrees') return { worktrees: [], managedRoot: `${HOME}/.ferretry-worktrees` } as Answer;
    if (route === 'GET /v1/worktrees/repo')
      return {
        commonDirectory: `${HOME}/work/clients/acme/.git`,
        worktrees: WORKTREES,
        total: WORKTREES.length,
        truncated: false,
      } as Answer;
    if (route === 'POST /v1/worktrees/adopt') return {} as Answer;
    if (route === 'GET /v1/projects/folders') {
      const path = init?.query?.path ?? HOME;
      const gate = (globalThis as { __slowList?: Promise<void> }).__slowList;
      if (gate !== undefined && path === `${HOME}/work`) await gate;
      if (path === '/etc') throw Object.assign(new Error('that folder is not there, or cannot be listed'), { status: 403 });
      return { path, crumbs: crumbsFor(path), entries: TREE[path] ?? [], truncated: false } as Answer;
    }
    if (route === 'POST /v1/projects/folders') {
      const body = init?.body as { parent: string; name: string };
      if (body.name === 'taken') throw Object.assign(new Error('a folder named taken already exists'), { status: 422 });
      TREE[`${body.parent}/${body.name}`] = [];
      return { path: `${body.parent}/${body.name}` } as Answer;
    }
    if (route === 'POST /v1/projects/:id/repos/scan') {
      const job = { id: '77777777-7777-4777-8777-777777777777', kind: 'scan', startedAt: at };
      // Still walking: the live counts, and the job never ends.
      if (stage === 'repos-scanning')
        return { ...job, phase: 'scanning', foldersChecked: 312, reposFound: 3 } as Answer;
      return { ...job, phase: 'done', repos: REPOS } as Answer;
    }
    if (route === 'GET /v1/projects/jobs/:id') return new Promise<Answer>(() => {});
    if (route === 'GET /v1/git-accounts') return (stage === 'github-empty' ? [] : ACCOUNTS) as Answer;
    if (route === 'GET /v1/config/file') return { exists: false, text: '', etag: 'absent' } as Answer;
    if (route === 'PUT /v1/config/file') return { outcome: 'applied' } as Answer;
    if (route === 'PUT /v1/projects/:id/accounts')
      return { ...project, accounts: (init?.body as { accounts: string[] } | undefined)?.accounts ?? [] } as Answer;
    throw new Error(`no route ${route}`);
  },
};

function Flow() {
  const [status, setStatus] = useState<ProjectRegistrationStatus | null>(null);
  const onRegister = async (request: RegisterProjectRequest): Promise<boolean> => {
    setStatus({ phase: 'registered', request, project, alreadyRegistered: false });
    return true;
  };
  return (
    <CreateProjectFlow
      client={client}
      connectAccount={connectProvider}
      initialSource={source}
      daemon="demo"
      {...(stage === 'repos' || stage === 'repos-scanning' || stage.startsWith('defaults-')
        ? {
            existing: {
              ...project,
              name: 'lantern',
              contains: [ProjectRefSchema.parse({ id: '99999999-9999-4999-8999-999999999999', name: 'zinc' })],
            },
          }
        : {})}
      status={status}
      onRegister={onRegister}
      onClose={() => {}}
      projectHref={id => `/d/demo/projects/${id}`}
      onNavigate={() => {}}
    />
  );
}

const NOW = Date.parse(at) + 3_600_000;
const DISCOVERY = [
  {
    kind: 'recent' as const,
    tier: 'plain' as const,
    name: 'globex',
    path: `${HOME}/work/clients/globex`,
    repoCount: 0,
    repoNames: [],
    ferretsRan: true,
    lastActivity: at as never,
  },
];
function Hub({ projects, open }: { readonly projects: readonly (typeof project)[]; readonly open: boolean }) {
  const [status, setStatus] = useState<ProjectRegistrationStatus | null>(null);
  return (
    <div style={{ height: '100dvh' }} data-scene-ready="">
      <ProjectsHub
        slice={{ projects, status: 'ready', error: null, readAt: null }}
        suggestions={suggestedRows({ suggestions: DISCOVERY, dismissed: [], folded: [], scanning: false })}
        suggestionsError={null}
        status={status}
        onRegister={async request => {
          setStatus({ phase: 'registered', request, project, alreadyRegistered: false });
          return true;
        }}
        onDismiss={() => setStatus(null)}
        projectHref={id => `/d/demo/projects/${id}`}
        now={NOW}
        client={client}
        connectAccount={connectProvider}
        initiallyOpen={open}
      />
    </div>
  );
}

/** The Name step with a clone running: git's own phase and percent, the time, and that leaving does not stop it. */
function CloneProgressScene() {
  const draft = {
    ...emptyCreateDraft,
    source: 'clone' as const,
    folder: `${HOME}/work`,
    url: 'https://github.com/AcmeHarbor/lantern.zinc.git',
  };
  const request = { kind: 'clone' as const, url: draft.url, path: `${HOME}/work/lantern.zinc` };
  const job = ProjectJobSchema.parse({
    id: '66666666-6666-4666-8666-666666666666',
    kind: 'clone',
    phase: 'receiving',
    percent: 45,
    startedAt: at,
  });
  return (
    <NameStep
      draft={draft}
      progress={createProgress('name', CREATE_STEPS)}
      onDraftChange={() => {}}
      status={{ phase: 'submitting', request, job }}
      onBack={() => {}}
      onCreate={() => {}}
    />
  );
}

/** The GitHub step on its own, for the states a flow does not reach in one run. */
function GithubScene() {
  const accounts = useGitAccounts(client);
  const repos = stage === 'github-none' ? [{ path: 'x' }] : REPOS.repos;
  return (
    <GithubStep
      client={client}
      connectAccount={connectProvider}
      project={project}
      repos={repos as never}
      progress={createProgress('github', STEPS)}
      accounts={accounts}
      onLinked={() => {}}
      onNext={() => {}}
    />
  );
}

function Scene() {
  if (stage.startsWith('github-')) return <GithubScene />;
  if (stage === 'clone-progress') return <CloneProgressScene />;
  if (stage === 'hub-empty') return <Hub projects={[]} open={false} />;
  if (stage === 'hub-list') return <Hub projects={[project]} open={false} />;
  if (stage === 'hub-open') return <Hub projects={[project]} open />;
  if (stage === 'before')
    return (
      <AddProjectForm
        draft={emptyProjectRegistrationDraft}
        onDraftChange={() => {}}
        onSubmit={() => {}}
        onCancel={() => {}}
        status={null}
      />
    );
  if (stage === 'where')
    return (
      <WhereFolder
        client={client}
        id="where"
        value={startAt ?? `${HOME}/work/clients/acme`}
        recent={[`${HOME}/work`, `${HOME}/notes`]}
        onPick={() => {}}
        other={<span className="text-meta text-muted">Pick a project instead</span>}
      />
    );
  if (stage === 'explorer')
    return <FolderPicker client={client} {...(startAt === undefined ? {} : { startAt })} onChoose={() => {}} />;
  if (stage === 'links')
    return (
      <AccountLinksView
        project={{ accounts: ['github-101', 'github-404'] }}
        existing={[{ id: 'github-101', login: 'sam-dev' }]}
        error={null}
      />
    );
  if (stage === 'listing')
    return (
      <FolderExplorer
        listing={null}
        loading
        error={null}
        view="list"
        onViewChange={() => {}}
        showHidden={false}
        onShowHiddenChange={() => {}}
        onOpen={() => {}}
        onChoose={() => {}}
        onMakeFolder={async () => null}
      />
    );
  return <Flow />;
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    stage.startsWith('hub-') ? (
      <Scene />
    ) : (
      <div className="mx-auto max-w-[760px] p-4" data-scene-ready="">
        <div className="kt-panel grid gap-panel p-panel">
          <Scene />
        </div>
      </div>
    ),
  );
