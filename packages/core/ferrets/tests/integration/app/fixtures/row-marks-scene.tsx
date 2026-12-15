/**
 * The browser entry for "a ferret row's mark line sits right under its directory": the REAL `FerretListBody` with the REAL
 * `ferrets.list-row-mark` slot, placed the way the layout places it — three panels, of which two (a "Moved to" mark and a
 * "Browser page" dot) draw nothing for these ferrets and one (the quota) draws "5h 1% · wk 0%". Everything on screen is fake data.
 *
 *   ?theme=<family>-<mode>
 */

import { deviceControls } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { FerretListBody } from '../../../../app/features/list/ferret-list.tsx';
import '../../../../app/features/list/ferret-list.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
deviceControls().setDeviceControls({ sessionsMode: 'all' });

const ferret = (id: string, name: string, title: string, folder: string) => ({
  id,
  name,
  title,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: 'claude-main',
  login: 'claude-main',
  folder,
  mode: 'interactive',
  state: 'working',
  createdAt: '2026-11-01T08:00:00.000Z',
  stateAt: '2026-11-14T09:30:00.000Z',
});
const FERRETS = [
  ferret('f-zoe', 'zoe', 'Fix the stuck sign-in', '/work/ferretry'),
  ferret('f-kai', 'kai', 'Release train', '/work/ferretry'),
];
const client = { call: (async () => FERRETS) as never };

const slots = {
  'ferrets.list-row-mark': [
    { plugin: 'relocate', id: 'moved', view: () => null },
    { plugin: 'browsers', id: 'page-opened', view: () => null },
    {
      plugin: 'usage',
      id: 'quota',
      view: () => (
        <span className="mono inline-flex shrink-0 items-center gap-1 text-meta" data-quota-mark="">
          <span>5h 1%</span>
          <span className="text-border">·</span>
          <span>wk 0%</span>
        </span>
      ),
    },
  ],
};

const screens = [{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }];
window.history.pushState(null, '', '/d/alpha/ferrets');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider screens={screens}>
    <WithSlotPanels slots={slots}>
      <div style={{ boxSizing: 'border-box', margin: '0 auto', maxWidth: 420, padding: 8 }}>
        <FerretListBody client={client} needing={new Map()} />
      </div>
    </WithSlotPanels>
  </RouterProvider>,
);
