import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@ferretry/app/testing/router';
import { ShellContext } from '@ferretry/app/testing/shell';
import { createElement } from 'react';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { createGhMissingAsk, GhMissing } from '../../../../../git-accounts/app/features/gh-missing/gh-missing.tsx';
import { GithubPanel } from '../../../../../projects/app/features/project-setup/github-panel.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
const style = params.get('style');
if (style !== null) {
  document.documentElement.dataset.style = style;
  document.documentElement.dataset.palette = theme.slice(0, theme.lastIndexOf('-'));
}
const elsewhere = params.get('elsewhere') === '1';
const D = 'fy_daemon_scene';
const ASK = {
  id: 'A60', ref: '^A60', type: 'task', kind: 'task', state: 'open', title: 'Install gh on Studio Mac?', urgency: 1, waiting: 'owner',
  about: { kind: 'machine' }, raisedBy: 'daemon', raiser: 'git-accounts', raiseKey: 'git-accounts.no-gh', at: new Date().toISOString(),
  why: elsewhere
    ? 'gh is there (/snap/bin), but Ferretry uses only one from Homebrew, Nix or the system’s own packages. Without it ferrets cannot open pull requests in your linked projects.'
    : 'gh is missing on this computer. Without it ferrets cannot open pull requests in your linked projects.',
  howToResolve: 'Settings, Computer tools installs it.', version: 1,
};
const PROJECT = {
  id: '00000000-0000-4000-8000-000000000001', name: 'garden', path: '/code/garden', source: 'existing-folder',
  createdAt: '2026-11-19T00:00:00.000Z', accounts: ['acc_1'], repos: [{ path: '.', remote: 'https://github.com/acme/garden', provider: 'github' }],
};
const answers: Record<string, unknown> = {
  'GET /v1/agenda/asks/:ask': ASK,
  'GET /v1/agenda/asks/:ask/:child': { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: new Date().toISOString() },
  'GET /v1/ferrets': [],
  'GET /v1/git-accounts/gh-program': { state: params.get('here') === '1' ? 'here' : 'missing', ...(elsewhere ? { elsewhere: '/snap/bin' } : {}) },
  'GET /v1/grants': { capabilities: [{ capability: 'fleet', use: true, configure: params.get('limited') !== '1', configureRefusal: params.get('limited') === '1' ? 'device-not-granted' : 'granted' }] },
  'GET /v1/git-accounts': [{ id: 'acc_1', login: 'octocat' }, { id: 'acc_2', login: 'hubot' }],
  'GET /v1/projects': [PROJECT],
  'GET /v1/projects/:id': PROJECT,
};
const client = {
  call: async (route: string) => {
    if (route in answers) return answers[route];
    throw Object.assign(new Error('refused'), { status: 404, code: 'refused' });
  },
  conditional: async (route: string) => ({ status: 200, etag: '"1"', body: answers[route] }),
  subscribe: () => () => undefined,
} as never;
const Card = createGhMissingAsk(client);
const shell = {
  runtime: {
    surfaces: [{ id: 'git-accounts', manifest: { ui: { renderers: [{ key: 'ask:git-accounts' }] } } }],
    uiHidden: () => false, appHook: () => undefined, subscribe: () => () => undefined, version: () => 0, titleOf: (p: string) => p,
    blockedLine: () => undefined, pluginOff: () => false, waiting: () => false, connection: () => ({ kind: 'connected' }), reach: () => ({}),
    place: () => null, half: () => ({ kind: 'ready', renderers: { 'ask:git-accounts': Card } }),
  },
  views: { screens: new Map() }, routes: { href: () => undefined }, plan: { panels: () => [] },
} as never;
const store = new AskStore();
const runtime = {
  client, store, names: new FerretNames(),
  answers: new AgendaAnswers(store, () => client, () => undefined, { backend: new MemoryAgendaOutboxBackend() }),
  connection: daemonConnection({ daemonId: D }), name: 'Studio Mac', clearPort: { clientFor: () => undefined }, refresh: () => undefined,
} as unknown as AgendaRuntime;
const connect = { panel: () => null, ghMissing: () => createElement(GhMissing, { client }) } as never;
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <ShellContext.Provider value={shell}>
      <RouterProvider>
        {params.get('place') === 'project' ? (
          <div className="fy-main" style={{ padding: 16, height: '100vh', overflow: 'auto' }}>
            <GithubPanel client={client} connectAccount={connect} project={PROJECT as never} onLinked={() => undefined} />
          </div>
        ) : (
          <div className="fy-main" style={{ height: '100vh' }}>
            <AskPage ask="A60" onBack={() => undefined} runtime={runtime} />
          </div>
        )}
      </RouterProvider>
    </ShellContext.Provider>,
  );
