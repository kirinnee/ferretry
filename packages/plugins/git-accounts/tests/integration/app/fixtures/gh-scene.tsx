import { createRoot } from 'react-dom/client';
import { createElement } from 'react';
import { RouterProvider } from '@ferretry/app/testing/router';
import { GhProgramLine } from '../../../../app/features/gh-program/gh-program.tsx';
import { GithubPanel } from '../../../../../projects/app/features/project-setup/github-panel.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
const style = params.get('style');
if (style !== null) {
  document.documentElement.dataset.style = style;
  document.documentElement.dataset.palette = theme.slice(0, theme.lastIndexOf('-'));
}
const PROJECT = {
  id: '00000000-0000-4000-8000-000000000001', name: 'garden', path: '/code/garden', source: 'existing-folder',
  createdAt: '2026-11-19T00:00:00.000Z', accounts: ['acc_1'], repos: [{ path: '.', remote: 'https://github.com/acme/garden', provider: 'github' }],
};
const STATES: Record<string, unknown> = {
  here: { state: 'here' },
  getting: { state: 'getting', receivedMb: 6, totalMb: 14 },
  failed: { state: 'failed', reason: 'gh could not be downloaded: its server was not reached. Check the connection and try again.' },
};
const answers: Record<string, unknown> = {
  'GET /v1/git-accounts/gh-program': STATES[params.get('gh') ?? 'here'],
  'GET /v1/git-accounts': [{ id: 'acc_1', login: 'octocat' }, { id: 'acc_2', login: 'hubot' }],
  'GET /v1/projects': [PROJECT],
};
const client = {
  call: async (route: string) => {
    if (route in answers) return answers[route];
    throw Object.assign(new Error('refused'), { status: 404, code: 'refused' });
  },
  conditional: async (route: string) => ({ status: 200, etag: '"1"', body: answers[route] }),
  subscribe: () => () => undefined,
} as never;
const connect = { panel: () => null, ghProgram: () => createElement(GhProgramLine, { client }) } as never;
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <RouterProvider>
      <div className="fy-main" style={{ padding: 16, height: '100vh', overflow: 'auto' }}>
        <GithubPanel client={client} connectAccount={connect} project={PROJECT as never} onLinked={() => undefined} />
      </div>
    </RouterProvider>,
  );
