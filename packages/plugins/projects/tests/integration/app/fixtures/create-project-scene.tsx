/**
 * The browser entry for "Create a project" over FAKE data (no daemon, no account, no real folder): the REAL folder
 * explorer, the REAL create flow and the REAL account links, driven by a client that answers from a tiny fake home.
 *
 *   ?theme=<family>-<mode>&stage=<before|explorer|links|flow|repos|repos-scanning|clone-progress|github-mixed|github-checking|github-none|hub-empty|hub-list>[&view=card|list][&at=<folder>][&source=clone]
 *   stage=defaults-reading (the runtimes never answer) and stage=defaults-failed (they are refused) show the Defaults step's waits.
 */
import { useState } from 'react';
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
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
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
  { id: 'github-101', login: 'sam-dev', keys: {} },
  { id: 'github-202', login: 'sam-at-work', keys: { ssh: { hostKeyId: '1', title: 'Ferretry' } } },
];

/**
 * A STAND-IN for Git accounts' connect card, which a plugin's suite cannot import (another package is reached only through
 * its contract). The flow mounts whatever provides `projects.connect-account`; the real card's own shots (consent words,
 * code, countdown) are Git accounts', so here it is only its idle button, in the position and size the real one has.
 */
const connectProvider = {
  panel: ({ connected }: ProjectsConnectAccountProps) => (
    <div>
      <button type="button" className="kt-btn min-h-[44px]" data-fake-connect-card="">
        {connected === 0 ? 'Connect a GitHub account' : 'Connect another GitHub account'}
      </button>
    </div>
  ),
};

/** nitroso-shaped: repos checked out many times, a long address that must wrap, one off GitHub, one local only. */
const REPOS = {
  repos: [
    {
      path: 'zinc',
      remote: 'https://github.com/AtomiCloud/nitroso.zinc',
      provider: 'github',
      via: 'github-atomi',
      checkouts: 4,
    },
    {
      path: 'helium',
      remote: 'https://github.com/AtomiCloud/nitroso.helium.with-a-very-long-name-that-has-to-wrap',
      provider: 'github',
      via: 'github-atomi',
      checkouts: 2,
    },
    { path: 'docs', remote: 'https://gitlab.com/atomi/docs' },
    { path: 'scratch' },
  ],
  truncated: true,
  truncatedBy: 'folders',
};

/** Git accounts' answer for the repos above: the nickname signs in as sam-at-work, who is connected and has a key. */
const PROPOSAL = {
  id: 'proposal-0000000001',
  status: 'done',
  checks: [{ alias: 'github-atomi', state: 'done', login: 'sam-at-work' }],
  rows: [{ owner: 'AtomiCloud', login: 'sam-at-work', accountId: 'github-202', repos: 2, via: 'github-atomi' }],
};
/** Still asking: the first nickname has answered, the second is being asked. */
const RUNNING = {
  ...PROPOSAL,
  status: 'running',
  checks: [
    { alias: 'github-atomi', state: 'done', login: 'sam-at-work' },
    { alias: 'github-durian', state: 'checking' },
  ],
  rows: [],
};
/** One of each: ready, no push key, connect as exactly that login, and a host that could not say who it is. */
const MIXED_REPOS = [
  { path: 'a', remote: 'https://github.com/AtomiCloud/nitroso.zinc', provider: 'github', via: 'github-atomi' },
  { path: 'b', remote: 'https://github.com/ProtoDurian/app', provider: 'github', via: 'github-durian' },
  { path: 'c', remote: 'https://github.com/AcmeCorp/web', provider: 'github', via: 'github-acme' },
  { path: 'd', remote: 'https://github.com/Mystery-Org/thing', provider: 'github' },
] as const;
const MIXED = {
  ...PROPOSAL,
  checks: [
    { alias: 'github-atomi', state: 'done', login: 'sam-at-work' },
    { alias: 'github-durian', state: 'done', login: 'sam-dev' },
    { alias: 'github-acme', state: 'done', login: 'adelphi-liong' },
    {
      alias: 'github.com',
      state: 'done',
      problem: { code: 'needs_passphrase', message: 'the key needs your passphrase' },
    },
  ],
  rows: [
    { owner: 'AtomiCloud', login: 'sam-at-work', accountId: 'github-202', repos: 1, via: 'github-atomi' },
    { owner: 'ProtoDurian', login: 'sam-dev', accountId: 'github-101', repos: 1, via: 'github-durian' },
    { owner: 'AcmeCorp', login: 'adelphi-liong', repos: 1, via: 'github-acme' },
    {
      owner: 'Mystery-Org',
      repos: 1,
      via: 'github.com',
      problem: { code: 'needs_passphrase', message: 'the key needs your passphrase' },
    },
  ],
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
      return { path, crumbs: crumbsFor(path), entries: TREE[path] ?? [], truncated: false } as Answer;
    }
    if (route === 'POST /v1/projects/:id/repos/scan') {
      const job = { id: '77777777-7777-4777-8777-777777777777', kind: 'scan', startedAt: at };
      // Still walking: the live counts, and the job never ends.
      if (stage === 'repos-scanning')
        return { ...job, phase: 'scanning', foldersChecked: 312, reposFound: 3 } as Answer;
      return { ...job, phase: 'done', repos: REPOS } as Answer;
    }
    if (route === 'GET /v1/projects/jobs/:id') return new Promise<Answer>(() => {});
    if (route === 'GET /v1/git-accounts') return ACCOUNTS as Answer;
    if (route === 'POST /v1/git-accounts/owner-map/proposals')
      return (stage === 'github-mixed' ? MIXED : stage === 'github-checking' ? RUNNING : PROPOSAL) as Answer;
    if (route === 'GET /v1/git-accounts/owner-map/proposals/:id') return RUNNING as Answer;
    if (route === 'GET /v1/config/file') return { exists: false, text: '', etag: 'absent' } as Answer;
    if (route === 'PUT /v1/config/file') return { outcome: 'applied' } as Answer;
    if (route === 'PUT /v1/projects/:id/accounts')
      return { ...project, accounts: (init?.body as { accounts: string[] } | undefined)?.accounts ?? [] } as Answer;
    if (route === 'POST /v1/git-accounts/:id/keys')
      return {
        fingerprint: 'SHA256:Zq1kF0x2VdRk8n5mJc3oYwB7sLpA4tHeU9iGvNyXr6E',
        registered: ['auth', 'signing'],
      } as Answer;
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
              name: 'nitroso',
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
  { kind: 'recent' as const, key: 'd1', name: 'globex', path: `${HOME}/work/clients/globex`, lastActivity: at },
];
function Hub({ projects, open }: { readonly projects: readonly (typeof project)[]; readonly open: boolean }) {
  const [status, setStatus] = useState<ProjectRegistrationStatus | null>(null);
  return (
    <div style={{ height: '100dvh' }} data-scene-ready="">
      <ProjectsHub
        slice={{ projects, status: 'ready', error: null }}
        suggestions={suggestedRows(null, DISCOVERY)}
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
    url: 'https://github.com/AtomiCloud/nitroso.zinc.git',
  };
  const request = { kind: 'clone' as const, url: draft.url, path: `${HOME}/work/nitroso.zinc` };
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
  const repos = stage === 'github-none' ? [{ path: 'x' }] : stage === 'github-mixed' ? MIXED_REPOS : REPOS.repos;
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
