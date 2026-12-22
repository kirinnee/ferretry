/**
 * The browser entry for "each style keeps room for what it paints beyond a box": the REAL ferret list (rows, header and the
 * "+ New ferret" footer) inside the REAL drawer slot classes (`fy-drawer` > `fy-drawer__list` with `fy-outer-room`), over fake data.
 *
 *   ?style=<pack>   the style (default studio)        ?mode=light|dark        ?rows=<n>   how many ferrets (default 40)
 *   ?width=<css>    the drawer's width (default 280px; 390 for a phone page)
 */
import { deviceControls } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { RowMenuContext } from '../../../../app/features/list/row-menu-context.ts';
import { FerretListBody } from '../../../../app/features/list/ferret-list.tsx';
import '../../../../app/features/list/ferret-list.css';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') ?? 'light';
const root = document.documentElement.dataset;
root.style = params.get('style') ?? 'studio';
root.palette = params.get('palette') ?? 'studio';
root.mode = mode;
root.theme = `${root.palette}-${mode}`;
deviceControls().setDeviceControls({ sessionsMode: 'all', groupNeedsYou: false });

const HOME = '/home/example/projects/demo';
const rows = Number(params.get('rows') ?? '40');
const FERRETS = Array.from({ length: rows }, (_, at) => ({
  id: `f-${at + 1}`,
  name: `f-${at + 1}`,
  title: `Fake ferret number ${at + 1}`,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: 'claude-main',
  login: 'low',
  folder: HOME,
  mode: 'interactive',
  state: 'working',
  createdAt: '2026-11-01T08:00:00.000Z',
  stateAt: '2026-11-14T09:30:00.000Z',
}));
const client = { call: (async () => FERRETS) as never };
const scope = {
  hook: {
    subscribe: () => () => undefined,
    watch: () => () => undefined,
    snapshot: () => scope.snapshot,
    enter: () => undefined,
    exit: () => undefined,
    recover: () => undefined,
  },
  snapshot: { scope: null, known: true, groupOf: () => null },
};
const screens = [{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }];
window.history.pushState(null, '', '/d/alpha/ferrets');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider screens={screens}>
    <WithSlotPanels slots={{}}>
      <div style={{ display: 'flex', height: '100vh' }}>
        <aside className="fy-drawer" data-drawer-box="" style={{ width: params.get('width') ?? '280px' }}>
          <div className="fy-drawer__list fy-outer-room" data-holds="ferret-list" data-slot="side">
            <RowMenuContext value={() => undefined}>
              <FerretListBody client={client} needing={new Map() as never} scope={scope as never} />
            </RowMenuContext>
          </div>
          {/* The dock under the list slot, as the real drawer has it (`fy-nav--dock`): the list is never the last thing before the window's edge. */}
          <nav
            aria-label="Places"
            className="fy-nav--dock fy-nav--dock-icons"
            style={{ boxSizing: 'border-box', height: 56 }}
          >
            <a href="#home" style={{ flex: 1, lineHeight: '24px' }}>
              Home
            </a>
            <a href="#inbox" style={{ flex: 1, lineHeight: '24px' }}>
              Inbox
            </a>
          </nav>
        </aside>
      </div>
    </WithSlotPanels>
  </RouterProvider>,
);
