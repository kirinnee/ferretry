/**
 * The browser entry for "the ferret list is compact": the REAL `FerretListBody` in a box shaped like the drawer (4px side
 * padding, clipping like the drawer's own `overflow-y: auto`), over fake data — one project `nitroso` with a ferret in its own
 * folder, one in a worktree under it, one that waits on the owner, one at 72% quota and one at 0%, five of them outdated
 * (the ⋯ wears a "5"), and the `ferrets.list-row-mark` slot holding the real quota readout behind the Usage plugin's own rule.
 *
 *   ?theme=<family>-<mode>
 *   ?worst=1   the worst row there is: a pinned parent with three open sub-ferrets, a Needs-you count and its question, the
 *              outdated mark and both quota windows high (and a long title); use it in a 320px phone's drawer
 *   ?width=<css width> the drawer's width
 *   ?style=<pack>  the style pack (accessible: big type, 44px targets, 2px edges)
 *   ?tight=1   three rows for the review's edge cases: a long title with a count of 12, its question, the outdated mark and an 88% chip;
 *              a worktree row with BOTH the browser-page mark and an 88% chip; a row whose ferret moved away (Relocate's mark)
 *   ?kids=<n>  with ?worst=1, <n> sub-ferrets under the parent (100 makes the chevron read "99+")
 *   ?extra=1   two more rows: a worktree with nothing else to say, and one in a LONG worktree name with a high usage chip
 */
import { deviceControls } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { RowMenuContext } from '../../../../app/features/list/row-menu-context.ts';
import { FerretListBody } from '../../../../app/features/list/ferret-list.tsx';
import '../../../../app/features/list/ferret-list.css';
import '../../../../app/features/restart-outdated/restart-outdated.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';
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
  outdated: { reasons: [{ kind: 'model', words: 'model changed to sonnet' }] },
});
const worst = params.get('worst') === '1';
// All pinned, so the parent and its sub-ferrets sit together in the Pinned group and nest (and every pin button is drawn).
const pinned = { pinnedAt: '2026-11-14T09:00:00.000Z' };
const kids = Number(params.get('kids') ?? '3');
const WORST = [
  { ...ferret('p', 'A parent ferret with a long task name', HOME, 'both'), ...pinned },
  ...Array.from({ length: kids }, (_, at) => ({
    ...ferret(`c${at + 1}`, `Sub-ferret ${at + 1}`, HOME, 'low'),
    ...pinned,
    parent: 'p',
  })),
];
const tight = params.get('tight') === '1';
const TIGHT = [
  ferret('t-1', 'A long task name that the tight row must clip', HOME, 'both'),
  ferret('t-2', 'Browser and usage', `${HOME}/.worktrees/queue-tab`, 'both'),
  ferret('t-3', 'Moved away', HOME, 'low'),
];
const extra = params.get('extra') === '1';
const EXTRA = [
  { ...ferret('f-6', 'Short task', `${HOME}/.worktrees/queue-tab`, 'low'), outdated: undefined },
  ferret('f-7', 'Long folder', `${HOME}/.worktrees/fix-the-stuck-sign-in-and-the-queue-tab-too`, 'both'),
];
const FERRETS = tight
  ? TIGHT
  : extra
    ? EXTRA
    : worst
      ? WORST
      : [
          ferret('f-1', 'Fix the stuck sign-in', HOME, 'low'),
          ferret('f-2', 'Release train', HOME, 'low'),
          ferret('f-3', 'Queue tab two sections', `${HOME}/.worktrees/queue-tab`, 'high'),
          ferret(
            'f-4',
            'A very long task name that must give way to the marks at the end of its one line',
            HOME,
            'high',
          ),
          ferret('f-5', 'Docs sweep', HOME, 'low'),
        ];
const client = { call: (async () => FERRETS) as never };
const QUOTA: Record<string, { fiveHourPercent: number; weeklyPercent: number }> = {
  low: { fiveHourPercent: 0, weeklyPercent: 0 },
  high: { fiveHourPercent: 72, weeklyPercent: 31 },
  both: { fiveHourPercent: 72, weeklyPercent: 88 },
};

// Core never imports a plugin: this stands in for Usage's `QuotaPanel` with the same rule (nothing below `minPercent`; its own
// unit suite owns the rule, `quota-reaches.test.ts`) and the same markup as its readout.
const reaches = (quota: { fiveHourPercent: number; weeklyPercent: number } | null, min: number): boolean =>
  quota !== null && Math.max(quota.fiveHourPercent, quota.weeklyPercent) >= min;
// Browsers' own mark (its markup and its tooltip): drawn for the extra short-task ferret only.
const BrowserMark = ({ ferret: id }: { ferret: string }) =>
  id !== 'f-6' && id !== 't-2' ? null : (
    <span
      aria-label="The agent opened a browser page"
      className="fy-browser-opened-mark"
      data-browser-opened-mark=""
      role="img"
      title="The agent opened a browser page"
    >
      <span
        aria-hidden="true"
        style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)', display: 'inline-block' }}
      />
      Browser page
    </span>
  );
const slots = {
  'ferrets.list-row-mark': [
    {
      plugin: 'browsers',
      id: 'page-opened',
      view: (props: Record<string, unknown>) => <BrowserMark ferret={String(props.ferret)} />,
    },
    {
      // Relocate's row mark: TEXT ONLY in a row (its link is the ⋯ menu's "Open on …").
      plugin: 'relocate',
      id: 'moved-mark',
      view: (props: Record<string, unknown>) =>
        props.ferret === 't-3' ? (
          <>
            <span
              aria-label="Moved to the other laptop. Open it from the ⋯ menu."
              className="inline-flex shrink-0 items-center text-muted"
              data-moved-to=""
              role="img"
              title="Moved to the other laptop. Open it from the ⋯ menu."
            >
              <svg aria-hidden="true" height="13" viewBox="0 0 13 13" width="13">
                <path d="M3 10 10 3M4 3h6v6" fill="none" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </span>
            <span aria-hidden="true" className="text-meta text-muted" data-moved-to-text="">
              Moved to the other laptop
            </span>
          </>
        ) : null,
    },
    {
      plugin: 'usage',
      id: 'quota',
      view: (props: Record<string, unknown>) => {
        const quota = QUOTA[String(props.login)] ?? null;
        if (quota === null || (typeof props.minPercent === 'number' && !reaches(quota, props.minPercent))) return null;
        return (
          <span className="mono inline-flex shrink-0 items-center gap-1 text-meta" data-quota-mark="">
            {quota.fiveHourPercent >= quota.weeklyPercent ? (
              <span>5h {quota.fiveHourPercent}%</span>
            ) : (
              <span>wk {quota.weeklyPercent}%</span>
            )}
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
const waits = (count: number, ask: string) => ({ count, latestAt: '2026-11-14T09:30:00.000Z', ask });
const needing = new Map(
  worst
    ? [
        ['p', waits(3, 'Which branch should this go on?')],
        ['c1', waits(1, '')],
      ]
    : tight
      ? [['t-1', waits(12, 'Which branch should this go on?')]]
      : [['f-2', waits(2, 'Which branch should this go on?')]],
);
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
        <RowMenuContext value={() => undefined}>
          <FerretListBody client={client} needing={needing as never} scope={scope as never} />
        </RowMenuContext>
      </aside>
    </WithSlotPanels>
  </RouterProvider>,
);
