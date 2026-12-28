/** Throwaway scene: the ferret's menu and the window that stops it, made-up words only. */
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@ferretry/app/testing/router';
import { noteClientDaemon } from '../../../../../../app/src/connect/daemon-of.ts';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { PageLines } from '../../../../../../app/src/ui/page-lines.tsx';
import { ActionsPanel } from '../../../../app/features/header/actions-panel.tsx';
import { FerretLifecycle } from '../../../../app/features/header/status-panel.tsx';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') ?? 'light';
const items = Number(params.get('items') ?? '3');
document.documentElement.dataset.theme = `watercolour-${mode}`;
document.documentElement.dataset.style = 'paint';
document.documentElement.dataset.palette = 'watercolour';
document.documentElement.dataset.mode = mode;
const D = 'fy_daemon_scene';
const ferret = {
  id: 'w1', name: 'willow', role: 'lead', harness: 'claude-code', runner: 'tmux', runtime: 'claude-main', folder: '/work/garden',
  state: 'working', createdAt: '2026-01-01T00:00:00.000Z', stateAt: '2026-01-01T00:00:00.000Z',
};
const client = { call: async () => ferret, subscribe: () => () => undefined };
noteClientDaemon(client, D);
const provided = { count: async () => items, closeAll: async () => items };
const shell = {
  runtime: {
    appHook: (_d: string, name: string) => (name === 'ferrets.open-items' ? provided : undefined),
    hooks: { of: () => [], available: () => false, select: () => undefined, subscribe: () => () => undefined, version: () => 0 },
    loading: { subscribe: () => () => undefined, version: () => 0, plugins: () => [], slotOpen: () => false },
    surfaces: [], subscribe: () => () => undefined, linkProvision: () => undefined,
  },
  plan: { panels: () => [] }, views: { screens: new Map() },
} as never;
window.history.replaceState(null, '', `/d/${D}`);
createRoot(document.getElementById('root') as HTMLElement).render(
  <ShellContext.Provider value={shell}>
    <RouterProvider>
      <div className="fy-main" style={{ minHeight: '100vh', padding: 16, display: 'grid', alignContent: 'start', gap: 16 }}>
        <FerretLifecycle client={client as never} ferret={ferret as never} reload={async () => undefined} />
        <div className="kt-panel" style={{ maxWidth: 320, padding: 8 }}>
          <ActionsPanel client={client as never} subject="w1" />
        </div>
      </div>
      <PageLines />
    </RouterProvider>
  </ShellContext.Provider>,
);
