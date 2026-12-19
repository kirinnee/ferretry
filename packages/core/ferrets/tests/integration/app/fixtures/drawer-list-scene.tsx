/**
 * The browser entry for "the phone's drawer lists ferrets on a machine of agent-born ferrets": the REAL ferret list, drawn
 * inside a box shaped like the phone's overlay drawer, on a MACHINE page (`/d/alpha/agenda`), over fake data — six agent-born
 * ferrets in four projects, some active, some ended. No daemon, no network.
 *
 *   ?chosen=mine   this device CHOSE Mine (so it has none of its own): the empty state and its "Show all" button
 *   (default)      a device that never chose a kind
 *   ?theme=<family>-<mode>
 */
import { deviceControls } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import { FerretListBody } from '../../../../app/features/list/ferret-list.tsx';
import '../../../../app/features/list/ferret-list.css';
import { listDaemon, summary } from '../../../unit/app/list/support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
deviceControls().setDeviceControls({
  sessionsMode: params.get('chosen') === 'mine' ? 'interactive' : null,
  showStopped: false,
});

const recent = new Date(Date.now() - 60_000).toISOString();
const ended = new Date(Date.now() - 86_400_000).toISOString();
const agent = (id: string, name: string, title: string, folder: string, state: string, at: string) =>
  summary(id, { name, title, folder, state, stateAt: at, mode: 'auto', birth: 'agent' });
const FERRETS = [
  agent('zoe-1', 'zoe', 'Fix the stuck sign-in', '/work/ferretry', 'working', recent),
  agent('kai-1', 'kai', 'Release train', '/work/ferretry', 'idle', recent),
  agent('hadi-1', 'hadi', 'Docs sweep', '/work/notes', 'idle', recent),
  agent('piper-1', 'piper', 'Ledger rewrite', '/work/ledger', 'working', recent),
  agent('ora-1', 'ora', 'Old migration', '/work/ledger', 'stopped', ended),
  agent('juno-1', 'juno', 'Spike on search', '/work/search', 'stopped', ended),
];
const { client } = listDaemon(FERRETS);

window.history.pushState(null, '', '/d/alpha/agenda');
const screens = [
  { plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' },
  { plugin: 'agenda', id: 'agenda', path: 'agenda', label: 'Agenda' },
];

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider screens={screens}>
    <aside
      data-drawer-box=""
      style={{
        boxSizing: 'border-box',
        width: 'min(320px, 86vw)',
        height: '100vh',
        padding: 8,
        overflowY: 'auto',
        background: 'var(--surface)',
        borderRight: '1px solid var(--border)',
      }}
    >
      <FerretListBody client={client} needing={new Map()} />
    </aside>
  </RouterProvider>,
);
