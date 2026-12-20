/**
 * The browser entry for "a plugin's rows in a ferret's menu": the REAL `ActionsPanel` over fake data, under a stand-in shell
 * whose one plugin (`notes`) declares a menu row on `ferret` and another on `task`. Everything on screen is fake.
 *
 *   ?theme=<family>-<mode>
 */
import { RouterProvider, ShellContext } from '@ferretry/app/testing';
import { createRoot } from 'react-dom/client';
import { ActionsPanel } from '../../../../app/features/header/actions-panel.tsx';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import '../../../../app/features/header/ferret-actions.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
window.history.pushState(null, '', `/d/alpha/ferrets${window.location.search}`);

const ferret = {
  id: 'f-ora',
  name: 'ora',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: 'claude-main',
  folder: '/home/me/project',
  state: 'idle',
  createdAt: '2026-01-01T00:00:00.000Z',
  stateAt: '2026-01-01T00:00:00.000Z',
};
const client = { call: async () => ferret, subscribe: () => () => undefined } as unknown as LiveFerretsClient;

const decl = (id: string, on: string, label: string) => ({ id, on, label });
const plugin = {
  entry: { id: 'notes', state: 'running', version: '1', origin: 'built-in' },
  resolution: { kind: 'fetched', hash: 'h', code: 'x', from: 'daemon' },
  described: {
    title: 'notes',
    panels: [],
    hooks: {
      contextMenus: [
        decl('pin', 'ferret', 'Pin to my notes'),
        decl('share', 'ferret', 'Share a summary'),
        decl('t', 'task', 'Not for a ferret'),
      ],
    },
  },
};
const selected: unknown[] = [];
Object.assign(window, { fySelected: selected });
const shell = {
  runtime: {
    hooks: {
      available: () => true,
      select: (...args: unknown[]) => void selected.push(args),
      subscribe: () => () => undefined,
      version: () => 0,
    },
    loading: { subscribe: () => () => undefined, version: () => 0, plugins: () => [plugin], slotOpen: () => false },
    appHook: () => undefined,
    linkProvision: () => undefined,
    surfaces: [],
    subscribe: () => () => undefined,
    version: () => 0,
  },
  plan: { panels: () => [] },
  views: { screens: new Map() },
} as never;

createRoot(document.getElementById('root') as HTMLElement).render(
  <ShellContext.Provider value={shell}>
    <RouterProvider screens={[{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }]}>
      <div style={{ boxSizing: 'border-box', margin: '0 auto', maxWidth: 420, padding: 8 }} data-scene="">
        <ActionsPanel client={client} subject="f-ora" />
      </div>
    </RouterProvider>
  </ShellContext.Provider>,
);
