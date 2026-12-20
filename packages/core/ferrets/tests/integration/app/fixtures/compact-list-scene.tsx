/**
 * The browser entry for "the ferret list is compact": the REAL `FerretListBody` in a box shaped like the drawer (4px side
 * padding, clipping like the drawer's own `overflow-y: auto`), over fake data — one project `nitroso` with a ferret in its own
 * folder, one in a worktree under it, one that waits on the owner, one at 72% quota and one at 0%, five of them outdated
 * (the ⋯ wears a "5"), and the `ferrets.list-row-mark` slot holding the real quota readout behind the Usage plugin's own rule.
 *
 *   ?theme=<family>-<mode>
 */
import { deviceControls } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { FerretListBody } from '../../../../app/features/list/ferret-list.tsx';
import '../../../../app/features/list/ferret-list.css';
import '../../../../app/features/restart-outdated/restart-outdated.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
deviceControls().setDeviceControls({ sessionsMode: 'all', groupNeedsYou: false });

const HOME = '/home/kirin/Workspace/atomi/nitroso';
const ferret = (id: string, title: string, folder: string, login: string) => ({
  id,
  name: id,
  title,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: 'claude-main',
  login,
  folder,
  mode: 'interactive',
  state: 'working',
  createdAt: '2026-11-01T08:00:00.000Z',
  stateAt: '2026-11-14T09:30:00.000Z',
  outdated: { sections: ['settings'] },
});
const FERRETS = [
  ferret('f-1', 'Fix the stuck sign-in', HOME, 'low'),
  ferret('f-2', 'Release train', HOME, 'low'),
  ferret('f-3', 'Queue tab two sections', `${HOME}/.worktrees/queue-tab`, 'high'),
  ferret('f-4', 'A very long task name that must give way to the marks at the end of its one line', HOME, 'high'),
  ferret('f-5', 'Docs sweep', HOME, 'low'),
];
const client = { call: (async () => FERRETS) as never };
const QUOTA: Record<string, { fiveHourPercent: number; weeklyPercent: number }> = {
  low: { fiveHourPercent: 0, weeklyPercent: 0 },
  high: { fiveHourPercent: 72, weeklyPercent: 31 },
};

// Core never imports a plugin: this stands in for Usage's `QuotaPanel` with the same rule (nothing below `minPercent`; its own
// unit suite owns the rule, `quota-reaches.test.ts`) and the same markup as its readout.
const reaches = (quota: { fiveHourPercent: number; weeklyPercent: number } | null, min: number): boolean =>
  quota !== null && Math.max(quota.fiveHourPercent, quota.weeklyPercent) >= min;
const slots = {
  'ferrets.list-row-mark': [
    {
      plugin: 'usage',
      id: 'quota',
      view: (props: Record<string, unknown>) => {
        const quota = QUOTA[String(props.login)] ?? null;
        const min = typeof props.minPercent === 'number' ? props.minPercent : 0;
        if (quota === null || (typeof props.minPercent === 'number' && !reaches(quota, props.minPercent))) return null;
        return (
          <span className="mono inline-flex shrink-0 items-center gap-1 text-meta" data-quota-mark="">
            {quota.fiveHourPercent >= min ? <span>5h {quota.fiveHourPercent}%</span> : null}
            {quota.weeklyPercent >= min ? <span>wk {quota.weeklyPercent}%</span> : null}
          </span>
        );
      },
    },
  ],
};

// The project provider (`ferrets.list-scope`): the worktree files under its project, as it does on a machine with one registered.
const scope = {
  hook: {
    subscribe: () => () => undefined,
    watch: () => () => undefined,
    snapshot: () => scope.snapshot,
    enter: () => undefined,
    exit: () => undefined,
    recover: () => undefined,
  },
  snapshot: {
    scope: null,
    known: true,
    groupOf: (folder: string) =>
      folder === HOME || folder.startsWith(`${HOME}/`) ? { key: HOME, name: 'nitroso' } : null,
  },
};
const needing = new Map([
  ['f-2', { count: 2, latestAt: '2026-11-14T09:30:00.000Z', ask: 'Which branch should this go on?' }],
]);
const screens = [{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }];
window.history.pushState(null, '', '/d/alpha/ferrets');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider screens={screens}>
    <WithSlotPanels slots={slots}>
      <aside
        data-drawer-box=""
        style={{
          boxSizing: 'border-box',
          width: params.get('width') ?? 'min(320px, 86vw)',
          height: '100vh',
          padding: '4px 4px',
          overflowY: 'auto',
          background: 'var(--surface)',
          borderRight: '1px solid var(--border)',
        }}
      >
        <FerretListBody client={client} needing={needing as never} scope={scope as never} />
      </aside>
    </WithSlotPanels>
  </RouterProvider>,
);
