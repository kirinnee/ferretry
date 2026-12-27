/** Throwaway scene: the setup flow's "Connect GitHub" page body with ONE account connected, over made-up data. */
import { createRoot } from 'react-dom/client';
import type { StepHost } from '@ferretry/kernel/contract';
import { GithubStep } from '../../../../../projects/app/views/github-step.tsx';

document.documentElement.dataset.theme = new URLSearchParams(window.location.search).get('theme') ?? 'studio-light';
const noop = () => undefined;
const host = {
  phase: 'client',
  appliesTo: [],
  segment: { connectedHere: true },
  remember: noop,
  ready: noop,
  skip: noop,
  notNeeded: noop,
  commit: noop,
  act: noop,
  done: noop,
  busy: noop,
  next: noop,
  back: noop,
  holdNext: noop,
} as unknown as StepHost;
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/git-accounts') return [{ id: 'github-1', login: 'anna', keys: {} }];
    throw new Error(`no route ${route}`);
  },
} as never;
const connect = {
  panel: ({ connected }: { connected: number }) => (
    <button type="button" className="kt-btn min-h-[44px] w-full">
      {connected === 0 ? 'Connect a GitHub account' : 'Connect another GitHub account'}
    </button>
  ),
};
createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="grid gap-md p-md">
    <h1 className="m-0 text-xl font-semibold">Connect GitHub</h1>
    <GithubStep step={host} client={client} connectAccount={connect as never} />
  </div>,
);
