/**
 * The browser entry for "the ferret list over Device Sync": the REAL `FerretListBody` over a scripted Device Sync, so the
 * states a person sees can be drawn and looked at. No daemon, no network. Everything on screen is fake data.
 *
 *   ?state=copy      the sealed copy this device holds, an hour old, the link still dialling
 *   ?state=live      the machine's own rows
 *   ?state=offline   the copy, the link lost and retrying
 *   ?state=empty     a machine with no ferrets
 *   ?state=locked    the copy, the machine locked
 *   ?state=more      the window left older stopped ferrets out ("Show all")
 *   ?state=locked-empty   the machine locked, nothing saved on this device
 *   ?state=partial   offline cold open: a saved window that cannot be completed
 *   ?theme=<family>-<mode>
 */

import { deviceControls } from '@ferretry/app';
import type { DeviceSync, ObjectView } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithAppHooks } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { FerretListBody } from '../../../../app/features/list/ferret-list.tsx';
import '../../../../app/features/list/ferret-list.css';

const params = new URLSearchParams(window.location.search);
const state = params.get('state') ?? 'live';
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
deviceControls().setDeviceControls({ sessionsMode: 'all', showStopped: state === 'more' });

const row = (folder: string, title: string, over: Record<string, unknown> = {}) => ({
  name: title.split(' ')[0]?.toLowerCase() ?? 'ferret',
  title,
  folder,
  state: 'working',
  stateAt: new Date(Date.now() - 90_000).toISOString(),
  ...over,
});
const ROWS: Record<string, unknown> = {
  'f-zoe': row('/work/ferretry', 'Zoe fixes the stuck sign-in'),
  'f-kai': row('/work/ferretry', 'Kai cuts the release train', {
    stateAt: new Date(Date.now() - 600_000).toISOString(),
  }),
  'f-hadi': row('/work/handbook', 'Hadi sweeps the docs', {
    state: 'idle',
    stateAt: new Date(Date.now() - 1_800_000).toISOString(),
  }),
  'f-piper': row('/work/ledger', 'Piper rewrites the ledger', {
    state: 'idle',
    stateAt: new Date(Date.now() - 3_600_000).toISOString(),
  }),
  'f-ora': row('/work/ledger', 'Ora retires the old migration', {
    state: 'stopped',
    stateAt: new Date(Date.now() - 86_400_000).toISOString(),
  }),
};

const listeners = new Set<() => void>();
const fleet: ObjectView = {
  id: 'fleet:rows',
  generation: 0,
  status:
    state === 'locked-empty' ? 'loading' : state === 'live' || state === 'empty' || state === 'more' ? 'live' : 'stale',
  value: (state === 'locked-empty'
    ? undefined
    : state === 'empty'
      ? {}
      : state === 'partial'
        ? Object.fromEntries(
            Object.entries(ROWS).filter(([, each]) => (each as { state?: string }).state !== 'stopped'),
          )
        : ROWS) as ObjectView['value'],
  version: undefined,
  asOf: Date.now() - 3_600_000,
  gaps: [],
  more: state === 'more' || state === 'partial',
};
const link =
  state === 'offline' || state === 'partial'
    ? 'waiting'
    : state === 'locked' || state === 'locked-empty'
      ? 'locked'
      : state === 'copy'
        ? 'connecting'
        : 'open';
const sync = {
  store: {
    get: (id: string) => (id === 'fleet:rows' ? fleet : undefined),
    link: () => link,
    follow: () => () => undefined,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
  register: () => undefined,
  mode: () => 'sync',
  subscribeMode: () => () => undefined,
  acquire: () => () => undefined,
  fallBack: () => undefined,
  retry: () => undefined,
  unlock: async () => true,
} as unknown as DeviceSync;

/** The "Show all" read, answered with one older stopped ferret more. */
const client = {
  call: (async () => {
    if (state === 'partial') throw new Error('Offline');
    return [];
  }) as never,
};

const screens = [{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }];
window.history.pushState(null, '', '/d/alpha/ferrets');

createRoot(document.getElementById('root') as HTMLElement).render(
  <WithAppHooks provided={{}} sync={() => sync}>
    <RouterProvider screens={screens}>
      <div style={{ boxSizing: 'border-box', margin: '0 auto', maxWidth: 420, padding: 8 }}>
        <FerretListBody client={client} needing={new Map()} />
      </div>
    </RouterProvider>
  </WithAppHooks>,
);
