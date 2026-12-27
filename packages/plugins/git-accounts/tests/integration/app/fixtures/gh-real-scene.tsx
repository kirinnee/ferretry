/** THROWAWAY (never in the PR): the REAL New project GitHub step and the REAL setup "Connect GitHub" page over made-up data. */
import { createRoot } from 'react-dom/client';
import { LivingBackground } from '@ferretry/app/ui';
import { ConnectPanel } from '../../../../app/features/connect/connect-panel.tsx';
import { GithubStep as NewProjectStep } from '../../../../../projects/app/features/create-project/github-step.tsx';
import { GithubStep as SetupStep } from '../../../../../projects/app/views/github-step.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const view = params.get('view') ?? 'setup';
const accounts = params.get('accounts') === '1' ? [{ id: 'github-1', login: 'anna', name: 'Anna Example' }] : [];
const repos = params.get('repos') === '1' ? [{ path: 'shop', provider: 'github' as const }] : [];

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/git-accounts') return accounts;
    return {};
  },
} as never;
const connectAccount = {
  panel: (props: { connected: number; onConnected: (id: string) => void }) => (
    <ConnectPanel client={{ call: async () => ({}) } as never} connected={props.connected} onConnected={props.onConnected} />
  ),
} as never;
const progress = {
  segments: ['Where', 'Name', 'Repos', 'GitHub', 'Defaults', 'Done'].map(label => ({ id: label, label })),
  current: 'GitHub',
  step: 4,
  of: 6,
};
const project = { id: 'p1', name: 'shop', path: '/home/anna/work/shop', source: 'existing-folder', createdAt: '2026-12-26T10:00:00.000Z' } as never;
const state = { accounts: params.get('accounts') === '1' ? accounts : params.get('accounts') === '0' ? [] : null, error: null, stepUp: false, reload: () => undefined, confirm: () => undefined } as never;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <div className="relative mx-auto max-w-2xl p-4">
      {view === 'setup' ? (
        <SetupStep step={undefined} client={client} connectAccount={connectAccount} />
      ) : (
        <div className="flex min-h-[640px] flex-col">
          <NewProjectStep
            client={client}
            connectAccount={connectAccount}
            project={project}
            repos={repos as never}
            progress={progress as never}
            accounts={state}
            onLinked={() => undefined}
            onNext={() => undefined}
          />
        </div>
      )}
      </div>
    </div>,
  );
