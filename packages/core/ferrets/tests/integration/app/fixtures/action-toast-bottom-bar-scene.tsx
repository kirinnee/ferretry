/**
 * Core's ActionToast over the REAL shell with the phone's Bottom bar on: the real `App` (frame, `BottomNav`, stylesheet) over a fake
 * machine, a page that holds the real `ActionToast` and the Terminal tab's key bar. No daemon, no network.
 * `/d/ws/settings/toast-probe/probe` (the page is a stand-in only for WHERE the shell puts it).
 *
 * The key bar is the markup of `terminals/app/features/workspace/phone/terminal-key-bar.tsx`, class for class (a core test reaches
 * another plugin only through its contract), pinned flush above the bar the way the workspace column ends in it: the test checks that
 * its bottom edge IS the top of the real bar, so the stand-in cannot drift into a layout the real one does not have.
 */
import { renderSettingsShell } from '@ferretry/app/testing/settings-shell';
import { ActionToast } from '../../../../app/features/header/action-toast.tsx';
import '../../../../app/features/header/ferret-actions.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const manifest = {
  id: 'toast-probe',
  title: 'Toast probe',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { settings: [{ id: 'probe', icon: 'globe', group: 'advanced', label: 'Probe', order: 71, scope: 'machine' }] },
};

const KEY_CLASS =
  'flex min-h-control min-w-0 flex-1 items-center justify-center gap-xs rounded-control border px-0 font-mono text-ui transition-colors sm:min-w-[var(--control-h)] sm:flex-none sm:shrink-0 sm:px-control-x border-border-soft bg-surface-2 text-fg';
const KEYS = ['ctrl', 'esc', 'tab', 'Up arrow', 'Down arrow', 'Left arrow', 'Right arrow', 'keyboard'];

function Probe() {
  return (
    <div data-probe="">
      <div
        role="toolbar"
        aria-label="Terminal keys"
        data-safe-bottom=""
        data-tab-swipe-ignore=""
        className="flex items-center gap-0.5 overflow-x-auto border-t border-border-soft bg-surface px-1 pt-xs [--own-pad-bottom:var(--gap-xs)] [scrollbar-width:none] sm:gap-xs sm:px-panel [&::-webkit-scrollbar]:hidden"
        style={{ position: 'fixed', left: 0, right: 0, bottom: 'var(--bottom-nav-h, 0px)', zIndex: 10 }}
      >
        {KEYS.map(key => (
          <button key={key} type="button" data-terminal-key={key} aria-label={key} className={KEY_CLASS}>
            {key.length <= 4 ? key : '·'}
          </button>
        ))}
      </div>
      <ActionToast notice="Couldn’t open the fork form. Try again." onDismiss={() => undefined} dismissMs={3_600_000} />
    </div>
  );
}

renderSettingsShell({
  manifest,
  bodies: { probe: Probe },
  options: {
    deviceLayout: {
      nav: { items: ['daemons', 'settings'] },
      'composer.tools': [],
      panels: { 'ferret.side': [] },
      side: { holds: 'none' },
      phone: { nav: { side: 'bottom' } },
    },
  },
});
